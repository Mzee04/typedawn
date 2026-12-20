import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Ledger, readLedger, type LedgerEvent, type NewLedgerEvent } from "../src/ledger.ts";
import { runPaths } from "../src/paths.ts";
import { freezePlan, makePlan, type PlanFile } from "../src/plan.ts";
import { buildFacts, readFacts } from "../src/reporter/facts.ts";
import { planGroups } from "../src/reporter/groups.ts";
import { measureAccepted } from "../src/reporter/measure.ts";
import { openPrs, preparePrs } from "../src/reporter/prs.ts";
import { errorLine, formatMorningReport, localTime, nextStep, reportLocations, writeMorningReport } from "../src/reporter/report.ts";
import { duration, proofSummary } from "../src/reporter/text.ts";
import { exec as realExec, type Exec } from "../src/exec.ts";
import { runNight } from "../src/shift/shift-command.ts";
import { makeTempDir } from "./helpers.ts";
import { makeNightTarget, nightConfig, nightOptions } from "./night-helpers.ts";

const NIGHT = "2026-12-19";

function pf(index: number, path: string): PlanFile {
  const folder = path.split("/").slice(0, -1).join("/");
  return { index, path, slug: path.replace(/\.jsx?$/, "").split("/").join("__"), folder, ext: "js", imports: [], order: index };
}

function plan(files: PlanFile[]) {
  return makePlan({
    version: 1,
    night: NIGHT,
    target: { path: "/t", fork: "a/b", baseBranch: "develop", headSha: "abc" },
    createdAt: "2026-12-19T00:00:00.000Z",
    caps: { maxFiles: null, spendUsd: 10, retryCap: 2, fileTimeoutMs: 1000 },
    baselines: {
      jsFiles: 10, tsFiles: 10, anyCount: 5, suppressions: 2, typedFileShare: 0.5,
      tests: { passed: 1, failed: 0 }, typecheck: { errors: 0 }, sonar: null, toolchain: { compiler: "none" },
    },
    skipped: [],
    files,
  });
}

function fixture() {
  const files = [pf(0, "client/a.js"), pf(1, "client/b.js"), pf(2, "client/c.js"), pf(3, "client/d.js"), pf(4, "client/e.js")];
  const p = plan(files);
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 19, 22, 0, 0) + tick++ * 60_000);
  const dir = makeTempDir("rep-");
  const paths = runPaths(dir, "runs", NIGHT);
  const ledger = new Ledger(paths.ledger, NIGHT, { now });
  const add = (event: NewLedgerEvent) => ledger.append(event);
  add({ type: "queued", planHash: p.planHash, files: 5, runId: "r" });
  add({ type: "shift_started", pid: 1, runId: "r", resumed: false, fakeConverter: false, caffeinate: "off" });
  const session = (file: string, id: string, attempt: number) =>
    add({ type: "tirion_session", file, sessionId: id, attempt, resumed: false, subagentSessionId: id, exitStatus: 0 });
  const spend = (file: string, id: string, attempt: number, usd: number) =>
    add({ type: "spend", file, sessionId: id, attempt, usd, coveredUsd: usd / 2, inputTokens: 100, outputTokens: 10, nightTotalUsd: usd, capUsd: 10 });
  // a: typed, with a sonar reject first
  add({ type: "started", file: "client/a.js", attempt: 1, worktree: "/w", branch: "b" });
  add({ type: "renamed", file: "client/a.js", from: "client/a.js", to: "client/a.ts", commit: "r1" });
  session("client/a.ts", "s1", 1);
  spend("client/a.ts", "s1", 1, 0.2);
  add({ type: "sonar_finding", file: "client/a.ts", rule: "S1", line: 1, severity: "major", message: "m" });
  add({ type: "rejected", file: "client/a.ts", attempt: 1, check: "sonar", errors: ["bad"] });
  add({ type: "retry", file: "client/a.ts", attempt: 2, resumeSession: "s1" });
  session("client/a.ts", "s1", 2);
  add({ type: "proof", file: "client/a.ts", check: "types-only", ok: true, detail: { hash: "h" } });
  add({ type: "check_skipped", file: "client/a.ts", check: "lint", reason: "no-lint" });
  add({ type: "accepted", file: "client/a.ts", commit: "c1", proofs: [], diffStat: "1 file" });
  // kill and resume on b
  add({ type: "started", file: "client/b.js", attempt: 1, worktree: "/w", branch: "b" });
  add({ type: "killed", signal: "SIGTERM", phase: "shift", file: "client/b.ts" });
  add({ type: "resumed", fromCheckpoint: 1, completed: ["client/a.js"], redo: "client/b.js" });
  add({ type: "quota_wait", file: "client/b.ts", attempt: 1, until: "later", waitMs: 120_000 });
  add({ type: "renamed", file: "client/b.js", from: "client/b.js", to: "client/b.ts", commit: "r2" });
  session("client/b.ts", "s2", 1);
  spend("client/b.ts", "s2", 1, 0.1);
  add({ type: "accepted", file: "client/b.ts", commit: "r2", proofs: [], diffStat: "rename", renameOnly: true });
  // c: parked on a declare error
  add({ type: "started", file: "client/c.js", attempt: 1, worktree: "/w", branch: "b" });
  add({ type: "parked", file: "client/c.ts", reason: "retry-cap", detail: "Babel: declare fields need allowDeclareFields" });
  add({ type: "check_skipped", file: "client/c.ts", check: "sonar", reason: "no-sonar-token" });
  // d, e: not reached
  return { p, paths, ledger, files, dir };
}

describe("facts", () => {
  it("counts every number from the ledger and carries seqs", () => {
    const { p, paths } = fixture();
    const events = readLedger(paths.ledger).events;
    const facts = buildFacts({ plan: p, events, audits: new Map() });
    expect(facts.counts.planned.value).toBe(5);
    expect(facts.counts.accepted.value).toBe(2);
    expect(facts.counts.typed.value).toBe(1);
    expect(facts.counts.renameOnly.value).toBe(1);
    expect(facts.counts.parked.value).toBe(1);
    expect(facts.counts.notReached.value).toBe(2);
    expect(facts.counts.rejects.value).toBe(1);
    expect(facts.counts.retries.value).toBe(1);
    expect(facts.counts.parkedByReason["retry-cap"]?.value).toBe(1);
    expect(facts.counts.accepted.seqs).toHaveLength(2);
    expect(facts.time.kills.value).toBe(1);
    expect(facts.time.resumes.value).toBe(1);
    expect(facts.time.redone).toEqual(["client/b.js"]);
    expect(facts.time.quotaWaitMs).toBe(120_000);
    expect(facts.sonar.rejects.value).toBe(1);
    expect(facts.sonar.fixedFiles.value).toEqual(["client/a.ts"]);
    expect(facts.sonar.skipped.value).toBe(1);
    expect(facts.sonar.happened).toBe(true);
    expect(facts.spend.total.estimatedUsd).toBeCloseTo(0.3);
    expect(facts.spend.total.paidUsd).toBeCloseTo(0.15);
    expect(facts.shift.status).toBe("unfinished");
    expect(facts.types.after.tsFiles).toBe(12);
  });

  it("reports the text numbers from the facts", () => {
    const { p, paths } = fixture();
    const facts = buildFacts({ plan: p, events: readLedger(paths.ledger).events, audits: new Map(), status: "done" });
    const text = formatMorningReport(NIGHT, facts, planGroups(p));
    expect(text).toContain(`Typed ${facts.counts.typed.value} of 5 planned files; ${facts.counts.renameOnly.value} accepted as a rename only.`);
    expect(text).toContain(`3. Needs a person: ${facts.counts.parked.value} parked, ${facts.counts.notReached.value} not reached.`);
    expect(text).toContain(`$${facts.spend.total.estimatedUsd.toFixed(4)} estimated`);
    expect(text).toContain("did not run clean (1 kill, 1 resume, 2m 0s waiting)");
    expect(text).toContain("| rejected attempts | 1 |");
    expect(text).toContain("| TS files | 10 | 12 |");
    expect(text).toContain("- retry-cap: 1");
    expect(text).toContain("- Next step: this target's Babel cannot compile `declare` fields");
    expect(text).toContain("Sonar loop: 1 findings, 1 rejects caused by Sonar, 1 files fixed afterwards, 0 files parked");
    expect(text).toContain("Check `lint` skipped 1 times: no-lint.");
    expect(text).toContain("Redone after a kill: `client/b.js`");
    expect(text).toContain("not every file accepted");
    expect(text).toContain("2 files not reached");
  });

  it("builds check paths from the run's real paths and shows local times", () => {
    const { p, paths } = fixture();
    const facts = buildFacts({ plan: p, events: readLedger(paths.ledger).events, audits: new Map(), status: "done" });
    const dev = runPaths("/repo/test/.tmp", "dev-runs", "dev-2026-12-20-a");
    const text = formatMorningReport(NIGHT, facts, planGroups(p), { locations: reportLocations(dev, "/repo"), timeZone: "Africa/Lagos" });
    expect(text).toContain("`less test/.tmp/dev-runs/dev-2026-12-20-a/ledger.jsonl`");
    expect(text).toContain("`test/.tmp/dev-runs/dev-2026-12-20-a/files/<slug>.json`");
    expect(text).not.toContain(`runs/${NIGHT}/ledger.jsonl`);
    expect(text).toMatch(/- Start: 23:00 (WAT|GMT\+1) \(22:00 UTC\)\./);
    expect(localTime("2026-12-20T16:04:00.000Z", "Africa/Lagos")).toMatch(/^17:04 (WAT|GMT\+1) \(16:04 UTC\)$/);
    expect(localTime("2026-12-20T23:30:00.000Z", "Africa/Lagos", "2026-12-20T16:00:00.000Z")).toMatch(/^2026-12-21 00:30 /);
    expect(JSON.stringify(facts)).toContain("2026-12-19T22:00:00.000Z");
  });

  it("explains a permission-refused park in plain words, with the one line that names the problem", () => {
    const p = plan([pf(0, "client/h.js")]);
    const long = `permission: shell, grep -m1 version node_modules/history/package.json reads outside this workspace\n${"filler ".repeat(200)}`;
    const events: LedgerEvent[] = [
      { type: "parked", file: "client/h.ts", reason: "permission-refused", detail: long, ts: "2026-12-19T22:00:00.000Z", night: NIGHT, seq: 1 },
    ];
    const text = formatMorningReport(NIGHT, buildFacts({ plan: p, events, audits: new Map() }), [], { timeZone: "UTC" });
    expect(text).toContain("Tirion kept trying a shell command the night rules don't allow (`shell, grep -m1 version node_modules/history/package.json reads outside this workspace`)");
    expect(text).toContain("Last error: `permission: shell, grep -m1 version node_modules/history/package.json reads outside this workspace`");
    expect(text).toContain("add a named deny for that command in the night rules");
    expect(errorLine(`x`.repeat(400)).length).toBeLessThanOrEqual(303);
  });

  it("shows no Sonar loop when none happened", () => {
    const p = plan([pf(0, "x/a.js")]);
    const facts = buildFacts({ plan: p, events: [], audits: new Map() });
    expect(facts.sonar.happened).toBe(false);
    expect(formatMorningReport(NIGHT, facts)).toContain("there was no Sonar loop");
    expect(formatMorningReport(NIGHT, facts)).toContain("Nothing was accepted.");
  });

  it("writes report.json and the markdown, and measures accepted files", async () => {
    const { p, paths, ledger } = fixture();
    freezePlan(paths.plan, p);
    const run: Exec = async (_c, args) => ({ exitCode: 0, stdout: args[1]?.startsWith("c1:") ? "let a: any = 1; // @ts-ignore\n" : "let b = 1;\n", stderr: "", timedOut: false });
    const first = await measureAccepted({ exec: run, targetPath: "/t", plan: p, ledger });
    expect(first.measured).toHaveLength(2);
    expect((await measureAccepted({ exec: run, targetPath: "/t", plan: p, ledger })).measured).toHaveLength(0);
    const failing: Exec = async () => ({ exitCode: 1, stdout: "", stderr: "nope", timedOut: false });
    const ledger2 = new Ledger(paths.ledger, NIGHT);
    ledger2.append({ type: "accepted", file: "client/d.ts", commit: "c4", proofs: [], diffStat: "x" });
    expect((await measureAccepted({ exec: failing, targetPath: "/t", plan: p, ledger: ledger2 })).failed).toHaveLength(1);
    const text = writeMorningReport(NIGHT, paths, "done");
    expect(readFileSync(paths.report, "utf8")).toBe(text);
    const json = JSON.parse(readFileSync(paths.reportJson, "utf8"));
    expect(json.counts.accepted.value).toBe(3);
    expect(text).toContain("| `any` | 5 | 6 |");
    expect(text).toContain("| suppressions | 2 | 3 |");
    expect(text).toContain("1 accepted file not measured; its");
    expect(readFacts(paths).files[0]?.measured?.anyCount).toBe(1);
    expect(() => readFacts(runPaths(makeTempDir("none-"), "runs", NIGHT))).toThrow("No plan");
  });
});

describe("helpers", () => {
  it("groups by folder, merges tiny folders, splits big ones", () => {
    const files: PlanFile[] = [];
    const add = (folder: string, n: number) => {
      for (let i = 0; i < n; i += 1) files.push(pf(files.length, `${folder}/f${i}.js`));
    };
    add("big", 20);
    add("p/x", 2);
    add("p/y", 2);
    add("p/z", 6);
    add("lone", 1);
    files.push(pf(files.length, "root.js"));
    const groups = planGroups(plan(files));
    expect(groups.reduce((n, g) => n + g.files.length, 0)).toBe(files.length);
    const big = groups.filter((g) => g.folder === "big");
    expect(big).toHaveLength(2);
    expect(big.every((g) => g.files.length <= 15)).toBe(true);
    expect(big[0]?.name).toBe("dir-big-1");
    const root = groups.find((g) => g.folder === "");
    expect(root?.files).toHaveLength(6);
    expect(root?.files.some((f) => f.path.startsWith("p/x/"))).toBe(true);
    expect(groups.find((g) => g.folder === "p/z")?.branch).toBe(`typedawn/${NIGHT}/dir-p__z`);
  });

  it("formats durations, proofs and next steps", () => {
    expect(duration(5000)).toBe("5s");
    expect(duration(3_700_000)).toBe("1h 1m");
    expect(proofSummary([])).toBe("no check recorded a pass");
    const { p, paths } = fixture();
    const facts = buildFacts({ plan: p, events: readLedger(paths.ledger).events, audits: new Map() });
    const c = facts.files[2];
    if (c === undefined) throw new Error("missing");
    for (const reason of ["runtime-change", "retry-cap", "tirion-timeout", "tirion-failed", "provider-unavailable", "spend-cap", "needs-human", "permission-refused", null] as const) {
      expect(nextStep({ ...c, parkReason: reason, parkDetail: "x" }).length).toBeGreaterThan(10);
    }
    expect(proofSummary([facts.files[0] as never])).toContain("types-only passed on every file");
    expect(proofSummary([facts.files[0] as never])).toContain("lint skipped (no-lint)");
  });
});

describe("prs", () => {
  it("prepares a branch per complete group, then opens only on the configured fork", async () => {
    const dir = makeTempDir("prs-");
    const target = makeNightTarget();
    const work = makeTempDir("pwork-");
    const result = await runNight({ ...nightOptions(dir, target, work, NIGHT), maxFiles: 3 });
    expect(result.status).toBe("done");
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
    const config = nightConfig(target, work);
    const options = { exec: realExec, config, paths: result.paths, night: NIGHT };
    const prepared = await preparePrs(options);
    expect(prepared.prepared.length).toBeGreaterThan(0);
    const first = prepared.prepared[0];
    if (first === undefined) throw new Error("none");
    expect(git(target, "branch", "--list", first.branch)).toContain(first.branch);
    expect(first.typecheck).toBe("skipped");
    const body = readFileSync(join(result.paths.prsDir, `${first.group}.md`), "utf8");
    expect(body).toContain("## Proof per file");
    expect(body).toContain(`runs/${NIGHT}/files`);
    const events = readLedger(result.paths.ledger).events;
    expect(events.some((e) => e.type === "pr_prepared")).toBe(true);
    // Idempotent: a second run rebuilds the same branch.
    expect((await preparePrs(options)).prepared).toHaveLength(prepared.prepared.length);

    // origin is not the fork: refuse.
    git(target, "remote", "add", "origin", "https://github.com/someone/else.git");
    await expect(openPrs(options)).rejects.toThrow("Refusing");
    git(target, "remote", "remove", "origin");
    const bare = join(makeTempDir("bare-"), "me", "fork");
    mkdirSync(bare, { recursive: true });
    git(bare, "init", "-q", "--bare");
    git(target, "remote", "add", "origin", bare);
    const gh: string[][] = [];
    const stub: Exec = async (command, args, opts) => {
      if (command === "gh") {
        gh.push([...args]);
        return { exitCode: 0, stdout: "https://github.com/me/fork/pull/1\n", stderr: "", timedOut: false };
      }
      return realExec(command, args, opts);
    };
    const opened = await openPrs({ ...options, exec: stub });
    expect(opened.opened).toHaveLength(prepared.prepared.length);
    expect(gh[0]).toContain("me/fork");
    expect(gh[0]).toContain("develop");
    expect(readLedger(result.paths.ledger).events.some((e) => e.type === "pr_opened")).toBe(true);
    expect((await openPrs({ ...options, exec: stub })).skipped[0]?.reason).toBe("already opened");
    expect(existsSync(join(bare, "HEAD"))).toBe(true);
  }, 120_000);

  it("skips groups with a file that was not accepted, and reports gh and push failures", async () => {
    const { p, paths } = fixture();
    freezePlan(paths.plan, p);
    const config = nightConfig("/nonexistent", makeTempDir("w-"));
    const options = { exec: realExec, config, paths, night: NIGHT };
    const out = await preparePrs(options);
    expect(out.prepared).toHaveLength(0);
    expect(out.skipped[0]?.reason).toContain("not accepted");
    writeFileSync(join(paths.nightDir, "x"), "");
    const noRemote: Exec = async (command) => (command === "git" ? { exitCode: 1, stdout: "", stderr: "no remote", timedOut: false } : { exitCode: 0, stdout: "", stderr: "", timedOut: false });
    await expect(openPrs({ ...options, exec: noRemote })).rejects.toThrow("Refusing");
  });
});
