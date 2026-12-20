import { mkdirSync, readFileSync, writeFileSync, existsSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ShiftConfig } from "../src/config.ts";
import { exec } from "../src/exec.ts";
import { Ledger, readLedger } from "../src/ledger.ts";
import { runPaths } from "../src/paths.ts";
import { nightSettingsToml } from "../src/converter/night-rules.ts";
import { buildTaskText } from "../src/converter/prompt.ts";
import { errorDetail, parseResetDelay, permissionRefusal, runTirion } from "../src/converter/tirion.ts";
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
    retryCap: 2, fileTimeoutMs: 30000, nightlySpendCapUsd: 40, perFileCapUsd: 2.5, maxFiles: null, include: [], exclude: [],
    typecheckCommands: TYPECHECK, startAt: "22:30",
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
  // A fake wall clock: each step sleep advances it, plus any simulated host sleep queued in `jumps`.
  const clock = { t: Date.parse("2026-12-19T00:00:00.000Z"), jumps: [] as number[] };
  const run = (extra: Record<string, unknown> = {}) =>
    runTirion({
      config: cfg, paths, ledger, file: wt.to, worktree: wt.worktree, attempt: 1,
      taskText: buildTaskText({ file: wt.to, typecheckCommands: TYPECHECK }), env, confineShell: "off", graceMs: 500,
      sleep: async (ms) => void (sleeps.push(ms), (clock.t += ms + (clock.jumps.shift() ?? 0))),
      now: () => new Date(clock.t), ...extra,
    });
  const events = () => readLedger(paths.ledger).events;
  const calls = () => readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("["));
  return { dir, repo, sha, cfg, wt, run, events, calls, sleeps, clock, env };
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

  it("states the class-field rule from the plan's toolchain", () => {
    const breaks = buildTaskText({ file: "client/completionPreview.ts", typecheckCommands: TYPECHECK, toolchain: { compiler: "babel", declareFields: "breaks-build", typeOnlyFields: "emitted" } });
    expect(breaks).toContain("Write no class field declarations at all, neither plain nor `declare`");
    expect(breaks).toContain("interface completionPreview { text: string }");
    expect(breaks).toContain("// eslint-disable-next-line");
    expect(breaks).not.toContain("Declare class fields with `declare`");
    for (const toolchain of [undefined, { compiler: "none" } as const, { compiler: "babel", declareFields: "ok", typeOnlyFields: "erased" } as const]) {
      const text = buildTaskText({ file: "client/a.ts", typecheckCommands: TYPECHECK, ...(toolchain === undefined ? {} : { toolchain }) });
      expect(text).toContain("Declare class fields with `declare`");
    }
    expect(breaks).toContain("start your final answer with `NEEDS-HUMAN:`");
  });

  it("allows reads only under the worktree and the real node_modules, not a bare wildcard", () => {
    const toml = nightSettingsToml("client/a.ts", TYPECHECK, ["/wt", "/base/node_modules"]);
    expect(toml).not.toContain('"Read(**)"');
    expect(toml).toContain('"Read(/wt/**)"');
  });

  it("keeps the error lines of a failed run and drops warning blocks", () => {
    const stderr = [
      "warning: Read(**) is a bare wildcard; it allows every path",
      "  and so on for a long time",
      "  more of the warning",
      "",
      "error: provider rejected the request",
      "next: run `tirion login`",
      "context line 1",
      "context line 2",
      "context line 3",
      "context line 4",
      "context line 5",
    ].join("\n");
    const detail = errorDetail(stderr);
    expect(detail).not.toContain("bare wildcard");
    expect(detail).not.toContain("more of the warning");
    expect(detail).toContain("error: provider rejected the request");
    expect(detail).toContain("next: run `tirion login`");
    expect(detail).toContain("context line 5");
    expect(detail).not.toContain("context line 1");
    expect(errorDetail("x".repeat(5000))).toHaveLength(1500);
  });

  it("parses reset delays", () => {
    expect(parseResetDelay("quota exhausted; resets in 1h 30m")).toBe(5_400_000);
    expect(parseResetDelay("quota exhausted; resets in 45s")).toBe(45_000);
    expect(parseResetDelay("nothing")).toBeNull();
  });
});

describe("spend cap in a Tirion session", () => {
  it("writes [limits] that shrink as the night's spend grows", async () => {
    const s = await setup(["success"]);
    await s.run();
    const first = readFileSync(join(s.wt.worktree, "tirion-settings.toml"), "utf8");
    expect(first).toContain("[limits]");
    expect(first).toContain("session_cost_cap_usd = 2.5");
    expect(first).toContain("max_model_requests_per_turn = ");
    expect(first).toContain("max_tool_calls_per_turn = ");
    const t = await setup(["success"]);
    const ledger = new Ledger(runPaths(t.dir, "runs", NIGHT).ledger, NIGHT);
    ledger.append({ type: "spend", file: "x.ts", sessionId: "sess_other", attempt: 1, usd: 39, coveredUsd: 0, inputTokens: 1, outputTokens: 1, nightTotalUsd: 39, capUsd: 40 });
    await t.run();
    expect(readFileSync(join(t.wt.worktree, "tirion-settings.toml"), "utf8")).toContain("session_cost_cap_usd = 1\n");
  });

  it("parks only the file whose run stops at its cap, with spend-cap", async () => {
    const s = await setup(["budget-cap"]);
    const r = await s.run();
    expect(r).toMatchObject({ ok: false, reason: "spend-cap" });
    expect(s.calls()).toHaveLength(1);
    expect(s.events().filter((e) => e.type === "spend")).toHaveLength(1);
  });

  it("does not launch a resumed session that has used up its cap", async () => {
    const s = await setup(["success"]);
    const ledger = new Ledger(runPaths(s.dir, "runs", NIGHT).ledger, NIGHT);
    ledger.append({ type: "spend", file: s.wt.to, sessionId: "sess_full", attempt: 1, usd: 2.5, coveredUsd: 0, inputTokens: 1, outputTokens: 1, nightTotalUsd: 2.5, capUsd: 40 });
    const r = await s.run({ sessionId: "sess_full", attempt: 2 });
    expect(r).toMatchObject({ ok: false, reason: "spend-cap" });
    expect(existsSync(join(s.dir, "state"))).toBe(false);
  });
});

describe("per-file cap enforced by TypeDawn", () => {
  it("does not start a run for a file whose earlier sessions reached the cap", async () => {
    const s = await setup(["success"]);
    const ledger = new Ledger(runPaths(s.dir, "runs", NIGHT).ledger, NIGHT);
    ledger.append({ type: "spend", file: s.wt.to, sessionId: "sess_old", attempt: 1, usd: 2.5, coveredUsd: 2.5, inputTokens: 1, outputTokens: 1, nightTotalUsd: 2.5, capUsd: 40 });
    const r = await s.run({ attempt: 2 });
    expect(r).toMatchObject({ ok: false, reason: "spend-cap" });
    expect(existsSync(join(s.dir, "state"))).toBe(false);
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
    expect(args).toEqual(expect.arrayContaining(["--access", "manual", "--prompt-permission-mode", "fail-on-ask", "--format", "result-json", "--timeout", "30"]));
    expect(args).not.toContain("--resume");
  });

  it("resumes the same session after provider drops, with growing waits", async () => {
    const s = await setup(["success", "success"]);
    const s2 = await setup(["drop", "drop", "success"]);
    expect(s).toBeDefined();
    const r = await s2.run({ sessionId: "sess_prev01" });
    expect(r.ok).toBe(true);
    expect(s2.sleeps).toEqual(Array(6).fill(15_000));
    expect(s2.events().filter((e) => e.type === "provider_retry").map((e) => (e.type === "provider_retry" ? e.waitMs : 0))).toEqual([30_000, 60_000]);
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

  it("logs spend for a failed attempt that printed usage", async () => {
    const s = await setup(["fail-usage"]);
    const r = await s.run();
    expect(r).toMatchObject({ ok: false, reason: "tirion-failed" });
    expect(s.events().at(-1)).toMatchObject({ type: "spend", usd: 0.035696, coveredUsd: 0.035696, inputTokens: 19411, outputTokens: 50 });
  });

  it("logs only the session difference for a resumed failed attempt", async () => {
    const s = await setup(["fail-usage", "fail-usage"]);
    await s.run();
    await s.run({ attempt: 2, sessionId: "sess_abc123" });
    const spends = s.events().filter((e) => e.type === "spend");
    expect(spends).toHaveLength(2);
    expect(spends[1]).toMatchObject({ attempt: 2, usd: 0.035696, coveredUsd: 0.035696, inputTokens: 19411, outputTokens: 50 });
  });

  it("logs the turn figure for a success after a failure in the same session", async () => {
    const s = await setup(["fail-usage", "success"]);
    await s.run();
    const r = await s.run({ attempt: 2, sessionId: "sess_abc123" });
    expect(r).toMatchObject({ ok: true, costUsd: 0.165305 });
    const spends = s.events().filter((e) => e.type === "spend");
    expect(spends.map((e) => (e.type === "spend" ? e.usd : 0))).toEqual([0.035696, 0.165305]);
  });

  it("states the shell rule and denies shell reads", () => {
    expect(buildTaskText({ file: "a.ts", typecheckCommands: TYPECHECK })).toContain("other shell commands are refused, and some end your attempt");
    const toml = nightSettingsToml("a.ts", TYPECHECK);
    for (const name of ["sed", "grep", "cat", "rg", "find", "ls", "awk", "wc"]) expect(toml).toContain(`"Bash(${name} *)"`);
    expect(toml).not.toContain('"Bash(head *)"');
    expect(toml).not.toContain('"Bash(tail *)"');
  });

  it("recognises a refused permission, ledgers it and returns permission-refused", async () => {
    const s = await setup(["refused"]);
    const r = await s.run();
    expect(r).toMatchObject({ ok: false, reason: "permission-refused" });
    const refused = s.events().find((e) => e.type === "permission_refused");
    expect(refused).toMatchObject({ attempt: 1, tool: "shell" });
    expect(refused?.type === "permission_refused" && refused.target).toContain("node_modules/history/package.json");
    expect(refused?.type === "permission_refused" && refused.target.length).toBeLessThanOrEqual(300);
  });

  it("never ledgers a refused target that mentions .env", () => {
    expect(permissionRefusal(null, "error: non-interactive prompt requested permission: Read(/x/.env)")).toMatchObject({ target: "[redacted: mentions .env]" });
    expect(permissionRefusal(null, "boom")).toBeNull();
  });

  it("states the no-shell-reads rule in the task text", () => {
    const text = buildTaskText({ file: "a.ts", typecheckCommands: TYPECHECK, nodeModulesPath: "/base/node_modules" });
    expect(text).toContain("Do not run shell commands to read or search files");
    expect(text).toContain("/base/node_modules");
  });

  it("parks provider-unavailable after 5 retries", async () => {
    const s = await setup(["drop"]);
    const r = await s.run();
    expect(r).toMatchObject({ ok: false, reason: "provider-unavailable" });
    expect(s.sleeps.reduce((a, b) => a + b, 0)).toBe(930_000);
    expect(Math.max(...s.sleeps)).toBe(15_000);
    expect(s.calls()).toHaveLength(6);
  });

  it("waits out a quota stop and resumes", async () => {
    const s = await setup(["quota", "success"]);
    const r = await s.run({ sessionId: "sess_q1" });
    expect(r.ok).toBe(true);
    expect(Math.max(...s.sleeps)).toBe(15_000);
    expect(s.sleeps.reduce((a, b) => a + b, 0)).toBe(5_520_000);
    const wait = s.events().find((e) => e.type === "quota_wait");
    expect(wait).toMatchObject({ waitMs: 5_520_000, until: "2026-12-19T01:32:00.000Z" });
    expect(s.events().find((e) => e.type === "quota_wait_end")).toMatchObject({ plannedMs: 5_520_000, waitMs: 5_520_000 });
    expect(s.events().some((e) => e.type === "host_slept")).toBe(false);
    expect(s.calls()[1]).toContain("--resume");
  });

  it("a Mac that sleeps through a quota wait ends it late, measured, with a host_slept event", async () => {
    const s = await setup(["quota", "success"]);
    // The Mac sleeps 10 minutes inside the 5th step; the wait then ends as soon as the wall clock passes the deadline.
    s.clock.jumps.push(0, 0, 0, 0, 600_000);
    const r = await s.run({ sessionId: "sess_q1" });
    expect(r.ok).toBe(true);
    const slept = s.events().filter((e) => e.type === "host_slept");
    expect(slept).toHaveLength(1);
    expect(slept[0]).toMatchObject({ gapMs: 600_000, during: "quota_wait" });
    expect(s.events().find((e) => e.type === "quota_wait_end")).toMatchObject({ plannedMs: 5_520_000, waitMs: 5_520_000 });
    expect(s.sleeps.length).toBeLessThan(5_520_000 / 15_000);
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
