import { existsSync, lstatSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { writeTextAtomic } from "../atomic.ts";
import { commandWords } from "../verifier/tsc.ts";
import type { ShiftConfig } from "../config.ts";
import type { Exec } from "../exec.ts";
import { Ledger, readLedger } from "../ledger.ts";
import type { RunPaths } from "../paths.ts";
import { loadPlan, type Plan } from "../plan.ts";
import { readFacts, type Facts, type FileFacts } from "./facts.ts";
import { planGroups, type PrGroup } from "./groups.ts";
import { percent, plural, proofSummary, usd } from "./text.ts";

const IDENTITY = ["-c", "user.name=TypeDawn", "-c", "user.email=typedawn@users.noreply.github.com"];

export interface PreparedPr {
  group: string;
  branch: string;
  files: string[];
  commits: string[];
  typecheck: "pass" | "fail" | "skipped";
  detail: string;
}

export interface PrepareResult {
  prepared: PreparedPr[];
  /** Groups left out, with the reason (a file not accepted, or a cherry-pick that failed). */
  skipped: { group: string; reason: string }[];
}

export interface PrepareOptions {
  exec: Exec;
  config: ShiftConfig;
  paths: RunPaths;
  night: string;
  now?: () => Date;
}

async function git(exec: Exec, cwd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  const result = await exec("git", args, { cwd });
  return { ok: result.exitCode === 0, out: `${result.stdout}${result.stderr}`.trim() };
}

/** The commits to pick for one file, in order: the pure rename, then the types (one commit for a rename-only file). */
export function fileCommits(file: FileFacts): string[] {
  const commits = [file.renameCommit, file.commit].filter((commit): commit is string => commit !== null);
  return [...new Set(commits)];
}

/** The group branch's PR title and body, from `facts` only. */
export function prBody(night: string, plan: Plan, group: PrGroup, facts: Facts, prepared: PreparedPr | null, auditDir: string): { title: string; body: string } {
  const files = group.files.map((file) => facts.files.find((f) => f.path === file.path) as FileFacts);
  const typed = files.filter((f) => !f.renameOnly).length;
  const added = files.reduce((n, f) => n + (f.measured?.anyCount ?? 0), 0);
  const suppressions = files.reduce((n, f) => n + (f.measured?.suppressions ?? 0), 0);
  const total = facts.types.before.jsFiles + facts.types.before.tsFiles;
  const before = facts.types.before.tsFiles / (total === 0 ? 1 : total);
  const after = (facts.types.before.tsFiles + files.length) / (total === 0 ? 1 : total);
  const title = `Add types to ${plural(files.length, "file")} in ${group.folder === "" ? "the repo root" : group.folder}`;
  const lines = [
    `Converts ${plural(files.length, "file")} from JavaScript to TypeScript (${typed} typed, ${files.length - typed} rename only). Prepared by TypeDawn on night ${night}.`,
    "",
    "## Files",
    "",
    ...files.map((f) => `- \`${f.path}\` -> \`${f.to}\`${f.renameOnly ? " (rename only)" : ""}${f.diffStat === null ? "" : `: ${f.diffStat}`}`),
    "",
    "## Numbers",
    "",
    `- Typed file share of the repo with these files: ${percent(before)} -> ${percent(after)}.`,
    `- \`any\` added in these files: ${added}. Suppression comments added: ${suppressions}.`,
    `- Baseline for the repo: ${facts.types.before.anyCount} \`any\`, ${facts.types.before.suppressions} suppressions.`,
    "",
    "## Proof per file",
    "",
  ];
  for (const f of files) {
    const stripper = f.proofs.find((p) => p.check === "types-only");
    const hashes = stripper === undefined ? "no types-only proof recorded" : Object.entries(stripper.detail).map(([k, v]) => `${k}=${v}`).join(", ");
    lines.push(
      `- \`${f.to}\`: ${proofSummary([f])}.`,
      `  - Stripper and hashes: ${hashes}.`,
      `  - Rename commit ${f.renameCommit ?? "none"}, types commit ${f.commit ?? "none"}.`,
      `  - Tirion session${f.sessions.length === 1 ? "" : "s"}: ${f.sessions.length === 0 ? "none (rename only)" : f.sessions.join(", ")}.`,
      `  - Ledger seq: ${f.seqs.join(", ")}.`,
    );
  }
  const tests = files.flatMap((f) => f.proofs.filter((p) => p.check === "tests").map((p) => `\`${f.to}\` ${p.ok ? "passed" : "failed"}`));
  const sonar = files.flatMap((f) => [
    ...f.proofs.filter((p) => p.check === "sonar").map((p) => `\`${f.to}\` ${p.ok ? "passed" : "failed"}`),
    ...f.skipped.filter((s) => s.check === "sonar").map((s) => `\`${f.to}\` skipped (${s.reason})`),
  ]);
  lines.push(
    "",
    "## Checks",
    "",
    `- Tests run: ${tests.length === 0 ? "none recorded" : tests.join("; ")}.`,
    `- Sonar check: ${sonar.length === 0 ? "not recorded" : sonar.join("; ")}.`,
    `- Group branch typecheck: ${prepared === null ? "not prepared" : `${prepared.typecheck} (${prepared.detail})`}.`,
    `- Tirion cost for these files: ${usd(files.reduce((n, f) => n + f.spend.estimatedUsd, 0))} estimated.`,
    "",
    "## Audit",
    "",
    `Audit files: \`${auditDir}\` (one \`<slug>.json\` per file: ${files.map((f) => `\`${f.slug}.json\``).join(", ")}). Ledger: \`runs/${night}/ledger.jsonl\`.`,
    "",
  );
  void plan;
  return { title, body: lines.join("\n") };
}

async function typecheck(options: PrepareOptions, worktree: string): Promise<{ result: "pass" | "fail" | "skipped"; detail: string }> {
  const commands = options.config.typecheckCommands;
  if (commands.length === 0) {
    return { result: "skipped", detail: "no typecheck command configured" };
  }
  const modules = join(options.config.targetPath, "node_modules");
  const link = join(worktree, "node_modules");
  if (existsSync(modules) && !existsSync(link)) {
    try {
      lstatSync(link);
    } catch {
      symlinkSync(modules, link);
    }
  }
  for (const command of commands) {
    const [program, ...args] = commandWords(command);
    if (program === undefined) {
      continue;
    }
    const run = await options.exec(program, args, { cwd: worktree, nodeBin: options.config.targetNodeBin });
    if (run.exitCode !== 0) {
      return { result: "fail", detail: `\`${command}\` exited ${run.exitCode ?? "without a code"}: ${`${run.stdout}${run.stderr}`.trim().split("\n").slice(-5).join(" ").slice(0, 400)}` };
    }
  }
  return { result: "pass", detail: commands.map((c) => `\`${c}\``).join(", ") };
}

/** Builds each complete group's branch from the plan's `headSha` and writes `prs/<group>.md`. Pushes nothing. */
export async function preparePrs(options: PrepareOptions): Promise<PrepareResult> {
  const { exec, config, paths, night } = options;
  const plan = loadPlan(paths.plan);
  const facts = readFacts(paths);
  const ledger = new Ledger(paths.ledger, night, options.now === undefined ? {} : { now: options.now });
  const result: PrepareResult = { prepared: [], skipped: [] };
  mkdirSync(paths.prsDir, { recursive: true });
  for (const group of planGroups(plan)) {
    const files = group.files.map((file) => facts.files.find((f) => f.path === file.path) as FileFacts);
    const open = files.filter((f) => f.status !== "accepted");
    if (open.length > 0) {
      result.skipped.push({ group: group.name, reason: `${plural(open.length, "file")} not accepted: ${open.map((f) => f.path).join(", ")}` });
      continue;
    }
    const worktree = join(config.workRoot, night, `pr-${group.name}`);
    mkdirSync(join(config.workRoot, night), { recursive: true });
    await git(exec, config.targetPath, ["worktree", "remove", "--force", worktree]);
    const added = await git(exec, config.targetPath, ["worktree", "add", "-B", group.branch, worktree, plan.target.headSha]);
    if (!added.ok) {
      result.skipped.push({ group: group.name, reason: `worktree failed: ${added.out}` });
      continue;
    }
    const commits: string[] = [];
    let failed: string | null = null;
    for (const file of files) {
      for (const commit of fileCommits(file)) {
        const pick = await git(exec, worktree, [...IDENTITY, "cherry-pick", "--allow-empty", commit]);
        if (!pick.ok) {
          await git(exec, worktree, ["cherry-pick", "--abort"]);
          failed = `cherry-pick ${commit} (${file.to}) failed: ${pick.out}`;
          break;
        }
        commits.push(commit);
      }
      if (failed !== null) {
        break;
      }
    }
    if (failed !== null) {
      await git(exec, config.targetPath, ["worktree", "remove", "--force", worktree]);
      result.skipped.push({ group: group.name, reason: failed });
      continue;
    }
    const check = await typecheck(options, worktree);
    await git(exec, config.targetPath, ["worktree", "remove", "--force", worktree]);
    const prepared: PreparedPr = {
      group: group.name,
      branch: group.branch,
      files: files.map((f) => f.to),
      commits,
      typecheck: check.result,
      detail: check.detail,
    };
    ledger.append({ type: "pr_prepared", ...prepared });
    const { title, body } = prBody(night, plan, group, facts, prepared, `runs/${night}/files`);
    writeTextAtomic(join(paths.prsDir, `${group.name}.md`), `# ${title}\n\n${body}`);
    result.prepared.push(prepared);
  }
  return result;
}

export interface OpenResult {
  opened: { group: string; url: string }[];
  skipped: { group: string; reason: string }[];
}

/** Pushes the prepared branches to the fork and opens PRs with `gh`, only on the configured fork. */
export async function openPrs(options: PrepareOptions): Promise<OpenResult> {
  const { exec, config, paths, night } = options;
  const remote = await git(exec, config.targetPath, ["remote", "get-url", "origin"]);
  const normalized = remote.out.replace(/\.git$/, "");
  if (!remote.ok || !(normalized.endsWith(`/${config.fork}`) || normalized.endsWith(`:${config.fork}`))) {
    throw new Error(`Refusing to open PRs: origin is "${remote.out}", not the configured fork ${config.fork}`);
  }
  const plan = loadPlan(paths.plan);
  const facts = readFacts(paths);
  const events = readLedger(paths.ledger).events;
  const ledger = new Ledger(paths.ledger, night, options.now === undefined ? {} : { now: options.now });
  const out: OpenResult = { opened: [], skipped: [] };
  for (const group of planGroups(plan)) {
    const prepared = [...events].reverse().find((e) => e.type === "pr_prepared" && e.group === group.name);
    if (prepared === undefined || prepared.type !== "pr_prepared") {
      out.skipped.push({ group: group.name, reason: "no prepared branch; run `typedawn prs` first" });
      continue;
    }
    if (events.some((e) => e.type === "pr_opened" && e.folder === group.name)) {
      out.skipped.push({ group: group.name, reason: "already opened" });
      continue;
    }
    const push = await git(exec, config.targetPath, ["push", "origin", `${group.branch}:${group.branch}`]);
    if (!push.ok) {
      out.skipped.push({ group: group.name, reason: `push failed: ${push.out}` });
      continue;
    }
    const { title } = prBody(night, plan, group, facts, prepared, `runs/${night}/files`);
    const bodyFile = join(paths.prsDir, `${group.name}.md`);
    const created = await exec(
      "gh",
      ["pr", "create", "--repo", config.fork, "--base", config.baseBranch, "--head", group.branch, "--title", title, "--body-file", bodyFile],
      { cwd: config.targetPath },
    );
    const url = created.stdout.trim().split("\n").pop() ?? "";
    if (created.exitCode !== 0 || !url.startsWith("http")) {
      out.skipped.push({ group: group.name, reason: `gh failed: ${`${created.stdout}${created.stderr}`.trim()}` });
      continue;
    }
    ledger.append({ type: "pr_opened", folder: group.name, url, files: prepared.files });
    out.opened.push({ group: group.name, url });
  }
  return out;
}
