import { mkdirSync, readFileSync, writeFileSync, existsSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ShiftConfig } from "../src/config.ts";
import { exec } from "../src/exec.ts";
import { Ledger, readLedger } from "../src/ledger.ts";
import { runPaths } from "../src/paths.ts";
import { nightSettingsToml } from "../src/converter/night-rules.ts";
import { buildTaskText } from "../src/converter/prompt.ts";
import { parseResetDelay, runTirion } from "../src/converter/tirion.ts";
import { prepareWorktree, typedPath } from "../src/converter/worktree.ts";
import { makeTempDir } from "./helpers.ts";

const NIGHT = "2026-12-19";
const TYPECHECK = [
  "npx tsc --noEmit --preserveSymlinks -p ./client/tsconfig.json",
  "npx tsc --noEmit --preserveSymlinks -p ./server/tsconfig.json",
];
const FAKE = resolve(import.meta.dirname, "fake-tirion.mjs");

async function makeRepo(dir: string): Promise<{ repo: string; sha: string }> {
  const repo = join(dir, "target");
  mkdirSync(join(repo, "client"), { recursive: true });
  writeFileSync(join(repo, "client", "a.js"), "export const a = 1;\n");
  writeFileSync(join(repo, ".gitignore"), "node_modules\n");
  mkdirSync(join(repo, "node_modules"));
  const run = (args: string[]) => exec("git", args, { cwd: repo });
  await run(["init", "-q", "-b", "main"]);
  await run(["add", "-A"]);
  await run(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"]);
  const sha = (await run(["rev-parse", "HEAD"])).stdout.trim();
  return { repo, sha };
}

function config(dir: string, repo: string): ShiftConfig {
  return {
    targetPath: repo, fork: "f", upstream: "u", baseBranch: "main", targetNodeBin: "/nonexistent-bin",
    tirionBin: FAKE, workRoot: join(dir, "work"), runsDir: "runs", supervisorId: "typedawn-converter", staleAfterMs: 300000,
    retryCap: 2, fileTimeoutMs: 5000, nightlySpendCapUsd: 40, maxFiles: null, include: [], exclude: [],
    typecheckCommands: TYPECHECK,
  };
}

async function setup(plan: string[]) {
  const dir = makeTempDir("conv-");
  const { repo, sha } = await makeRepo(dir);
  const cfg = config(dir, repo);
  const paths = runPaths(dir, "runs", NIGHT);
  const ledger = new Ledger(paths.ledger, NIGHT);
  const wt = await prepareWorktree({ exec, targetPath: repo, workRoot: cfg.workRoot, night: NIGHT, slug: "client__a", file: "client/a.js", headSha: sha, ledger });
  const log = join(dir, "log.txt");
  const env = { FAKE_PLAN: JSON.stringify(plan), FAKE_STATE: join(dir, "state"), FAKE_LOG: log };
  const sleeps: number[] = [];
  const run = (extra: Record<string, unknown> = {}) =>
    runTirion({
      config: cfg, paths, ledger, file: wt.to, worktree: wt.worktree, attempt: 1,
      taskText: buildTaskText({ file: wt.to, typecheckCommands: TYPECHECK }), env, confineShell: "off", graceMs: 500,
      sleep: async (ms) => void sleeps.push(ms), ...extra,
    });
  const events = () => readLedger(paths.ledger).events;
  const calls = () => readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("["));
  return { dir, repo, sha, cfg, wt, run, events, calls, sleeps, env };
}

describe("worktree", () => {
  it("maps extensions", () => {
    expect(typedPath("a/b.js")).toBe("a/b.ts");
    expect(typedPath("a/b.jsx")).toBe("a/b.tsx");
    expect(() => typedPath("a.css")).toThrow();
  });

  it("makes a pure R100 rename, links node_modules, leaves the base alone, and redoes", async () => {
    const s = await setup(["success"]);
    expect(s.wt.redo).toBe(false);
    const status = await exec("git", ["diff", "-M100%", "--name-status", "HEAD~1", "HEAD"], { cwd: s.wt.worktree });
    expect(status.stdout.trim()).toBe("R100\tclient/a.js\tclient/a.ts");
    expect(lstatSync(join(s.wt.worktree, "node_modules")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(s.repo, "client", "a.js"))).toBe(true);
    const author = await exec("git", ["log", "-1", "--format=%an <%ae>"], { cwd: s.wt.worktree });
    expect(author.stdout.trim()).toBe("TypeDawn <typedawn@users.noreply.github.com>");
    // redo after a crash: junk is removed, rename is redone
    writeFileSync(join(s.wt.worktree, "junk.txt"), "x");
    writeFileSync(join(s.wt.worktree, "client", "a.ts"), "export const a: number = 2;\n");
    const again = await prepareWorktree({ exec, targetPath: s.repo, workRoot: s.cfg.workRoot, night: NIGHT, slug: "client__a", file: "client/a.js", headSha: s.sha });
    expect(again.redo).toBe(true);
    expect(existsSync(join(again.worktree, "junk.txt"))).toBe(false);
    expect(readFileSync(join(again.worktree, "client", "a.ts"), "utf8")).toBe("export const a = 1;\n");
    expect(s.events().map((e) => e.type)).toEqual(["started", "renamed"]);
  });

  it("refuses a rename that is not R100", async () => {
    const dir = makeTempDir("conv-");
    const { repo, sha } = await makeRepo(dir);
    // an executable bit change would still be R100; use a hook that edits the file instead
    mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
    const hook = join(repo, ".git", "hooks", "pre-commit");
    writeFileSync(hook, "#!/bin/sh\necho changed >> client/a.ts\ngit add client/a.ts\n", { mode: 0o755 });
    // worktrees share hooks with the main repo
    await expect(
      prepareWorktree({ exec, targetPath: repo, workRoot: join(dir, "work"), night: NIGHT, slug: "client__a", file: "client/a.js", headSha: sha }),
    ).rejects.toThrow(/not a pure R100/);
  });
});

describe("task text and rules", () => {
  it("includes the rules and the rejection", () => {
    const text = buildTaskText({ file: "client/a.ts", typecheckCommands: TYPECHECK, rejection: "TS2322 here" });
    expect(text).toContain("Edit only client/a.ts");
    expect(text).toContain(`\`${TYPECHECK[0]}\``);
    expect(text).toContain("Do not run `npm run typecheck`");
    expect(text).toContain("TS2322 here");
    expect(buildTaskText({ file: "x.ts", typecheckCommands: TYPECHECK })).not.toContain("rejected");
  });

  it("writes manual access with allow and deny rules", () => {
    const toml = nightSettingsToml("client/a.ts", TYPECHECK);
    expect(toml).toContain('access = "manual"');
    expect(toml).toContain('"Edit(client/a.ts)"');
    expect(toml).toContain(`"Bash(${TYPECHECK[1]}*)"`);
    expect(toml).not.toContain('"Read(node_modules/**)"');
    expect(nightSettingsToml("client/a.ts", TYPECHECK, ["/base/node_modules"])).toContain('"Read(/base/node_modules/**)"');
    expect(toml).toContain('deny = ["Bash(npm run typecheck*)"');
    expect(toml).not.toContain('"Bash(npm run typecheck)"');
    expect(toml).toContain('"Net(*)"');
  });

  it("parses reset delays", () => {
    expect(parseResetDelay("quota exhausted; resets in 1h 30m")).toBe(5_400_000);
    expect(parseResetDelay("quota exhausted; resets in 45s")).toBe(45_000);
    expect(parseResetDelay("nothing")).toBeNull();
  });
});

describe("runTirion", () => {
  it("succeeds and logs tirion_session then spend", async () => {
    const s = await setup(["success"]);
    const r = await s.run();
    expect(r).toMatchObject({ ok: true, sessionId: "sess_abc123", costUsd: 0.165305, coveredUsd: 0.15, status: "completed" });
    const types = s.events().map((e) => e.type);
    expect(types.slice(-2)).toEqual(["tirion_session", "spend"]);
    expect(s.events().at(-1)).toMatchObject({ usd: 0.165305, coveredUsd: 0.15, inputTokens: 141793, outputTokens: 930 });
    const session = s.events().find((e) => e.type === "tirion_session");
    expect(r.ok && session).toMatchObject({ subagentSessionId: r.ok ? r.subagentSessionId : "" });
    const args = JSON.parse(s.calls()[0] ?? "[]") as string[];
    expect(args).toEqual(expect.arrayContaining(["--access", "manual", "--prompt-permission-mode", "fail-on-ask", "--format", "result-json", "--timeout", "5"]));
    expect(args).not.toContain("--resume");
  });

  it("resumes the same session after provider drops, with growing waits", async () => {
    const s = await setup(["success", "success"]);
    const s2 = await setup(["drop", "drop", "success"]);
    expect(s).toBeDefined();
    const r = await s2.run({ sessionId: "sess_prev01" });
    expect(r.ok).toBe(true);
    expect(s2.sleeps).toEqual([30_000, 60_000]);
    expect(s2.events().filter((e) => e.type === "provider_retry")).toHaveLength(2);
    const second = JSON.parse(s2.calls()[1] ?? "[]") as string[];
    expect(second.slice(second.indexOf("--resume"))).toEqual(["--resume", "sess_prev01"]);
  });

  it("hands on an incomplete stop when the file changed, parks when it did not", async () => {
    const changed = await setup(["incomplete-changed"]);
    const kept = await changed.run();
    expect(kept).toMatchObject({ ok: true, status: "incomplete", coveredUsd: 0.15 });
    const same = await (await setup(["incomplete"])).run();
    expect(same).toMatchObject({ ok: false, reason: "tirion-failed", status: "incomplete" });
    expect(same.ok ? "" : same.detail).toContain("did not change");
  });

  it("logs the subagent session for a failed run too", async () => {
    const s = await setup(["crash"]);
    const r = await s.run();
    const session = s.events().find((e) => e.type === "tirion_session");
    expect(session).toMatchObject({ exitStatus: 2 });
    expect(!r.ok && r.subagentSessionId).toBeTruthy();
    expect(session).toMatchObject({ subagentSessionId: !r.ok ? r.subagentSessionId : "" });
  });

  it("parks provider-unavailable after 5 retries", async () => {
    const s = await setup(["drop"]);
    const r = await s.run();
    expect(r).toMatchObject({ ok: false, reason: "provider-unavailable" });
    expect(s.sleeps).toEqual([30_000, 60_000, 120_000, 240_000, 480_000]);
    expect(s.calls()).toHaveLength(6);
  });

  it("waits out a quota stop and resumes", async () => {
    const s = await setup(["quota", "success"]);
    const r = await s.run({ now: () => new Date("2026-12-19T00:00:00.000Z"), sessionId: "sess_q1" });
    expect(r.ok).toBe(true);
    expect(s.sleeps).toEqual([5_400_000 + 120_000]);
    const wait = s.events().find((e) => e.type === "quota_wait");
    expect(wait).toMatchObject({ waitMs: 5_520_000, until: "2026-12-19T01:32:00.000Z" });
    expect(s.calls()[1]).toContain("--resume");
  });

  it("parks on exit 143, on a crash, and on a hung run", async () => {
    expect(await (await setup(["timeout"])).run()).toMatchObject({ ok: false, reason: "tirion-timeout" });
    const crash = await (await setup(["crash"])).run();
    expect(crash).toMatchObject({ ok: false, reason: "tirion-failed" });
    expect(crash.ok ? "" : crash.detail).toContain("boom");
    const s = await setup(["hang"]);
    const hung = await s.run({ config: { ...s.cfg, fileTimeoutMs: 300 }, graceMs: 200 });
    expect(hung).toMatchObject({ ok: false, reason: "tirion-timeout" });
  });
});
