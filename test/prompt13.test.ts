import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { tool } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { parseShiftConfig, type ShiftConfig } from "../src/config.ts";
import { buildTaskText } from "../src/converter/prompt.ts";
import { runTirion } from "../src/converter/tirion.ts";
import { prepareWorktree } from "../src/converter/worktree.ts";
import { exec as realExec, type Exec, type ExecResult } from "../src/exec.ts";
import { endOfNight, Ledger, readLedger } from "../src/ledger.ts";
import { devRunPaths, runPaths } from "../src/paths.ts";
import { loadPlan, makePlan } from "../src/plan.ts";
import { buildFacts, readFacts } from "../src/reporter/facts.ts";
import { formatMorningReport } from "../src/reporter/report.ts";
import { readEffects } from "../src/shift/fake-file-tool.ts";
import { FILE_TOOL_NAME, shiftMaxSupersteps } from "../src/shift/workflow.ts";
import { listPriorAcceptedFiles } from "../src/surveyor/prior-nights.ts";
import { survey } from "../src/surveyor/survey.ts";
import { watchHostSleep } from "../src/wall-clock.ts";
import { makeTempDir } from "./helpers.ts";
import { makeShiftPlan, runShift, shiftSetup } from "./shift-helpers.ts";

const FAKE_TIRION = resolve(import.meta.dirname, "fake-tirion.mjs");
const FIXTURE = resolve(import.meta.dirname, "fixtures/target-mini");

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "ignore" });
}

describe("prompt 13 fix 1: scaled step limit, real failure reason, and resuming failed nights", () => {
  it("scales Omega's superstep limit with plan size and completes a 70-file shift", async () => {
    expect(shiftMaxSupersteps(10)).toBe(64);
    expect(shiftMaxSupersteps(80)).toBe(96);

    const dir = makeTempDir("p13-big-");
    const plan = makeShiftPlan(70, "2026-12-21");
    const setup = shiftSetup(dir, plan);
    const result = await runShift(setup);
    expect(result).toEqual({ mode: "started", status: "done" });
    const effects = readEffects(setup.effectsFile);
    expect(effects.filter((e) => e.tool === "file")).toHaveLength(70);
    expect(effects.filter((e) => e.tool === "report")).toHaveLength(1);
  });

  it("records the real failure reason when hitting the step limit and resumes cleanly to done", async () => {
    const dir = makeTempDir("p13-resume-limit-");
    const plan = makeShiftPlan(5, "2026-12-21");
    const setup = shiftSetup(dir, plan);

    // Force a step-limit failure on the first run (just like 80 files hitting the old 64-step cap).
    const failed = await runShift({ ...setup, maxSupersteps: 3 });
    expect(failed.status).toBe("failed");
    expect(failed.detail).toMatch(/step limit/i);

    const afterFail = readLedger(setup.paths.ledger).events;
    const failEvent = afterFail.find((e) => e.type === "shift_finished");
    expect(failEvent).toMatchObject({ type: "shift_finished", status: "failed" });
    expect(failEvent?.type === "shift_finished" ? failEvent.detail : "").toMatch(/step limit/i);
    // Failed nights do not end the night, so they can be resumed cleanly.
    expect(endOfNight(afterFail)).toBeUndefined();

    // Report surfaces the failure reason before resume.
    const failFacts = buildFacts({ plan, events: afterFail, audits: new Map() });
    expect(failFacts.shift.status).toBe("failed");
    expect(failFacts.shift.detail).toMatch(/step limit/i);
    const failReport = formatMorningReport(plan.night, failFacts);
    expect(failReport).toContain(`Shift status: failed (${failFacts.shift.detail})`);

    // Resume with the normal scaled limit: completes remaining files without redoing completed ones.
    const resumed = await runShift({ ...setup, ledger: new Ledger(setup.paths.ledger, plan.night) });
    expect(resumed).toEqual({ mode: "resumed", status: "done" });

    const effects = readEffects(setup.effectsFile);
    const fileSlugs = effects.filter((e) => e.tool === "file").map((e) => e.slug);
    expect(fileSlugs).toEqual(["f1", "f2", "f3", "f4", "f5"]);
    expect(endOfNight(readLedger(setup.paths.ledger).events)?.status).toBe("done");
  });

  it("records a step error in shift_finished.detail and resumes cleanly once fixed", async () => {
    const dir = makeTempDir("p13-resume-err-");
    const plan = makeShiftPlan(3, "2026-12-21");
    const setup = shiftSetup(dir, plan);
    const failingTool = tool({
      name: FILE_TOOL_NAME,
      description: "fails on f2",
      inputSchema: { type: "object", properties: { slug: { type: "string" } }, required: ["slug"] },
      annotations: { idempotent: true },
      execute: async (input: { slug: string }) => {
        if (input.slug === "f2") {
          throw new Error("disk full on worktree");
        }
        return { slug: input.slug, state: "accepted" };
      },
    });

    const first = await runShift({ ...setup, fileTool: failingTool });
    expect(first.status).toBe("failed");
    expect(first.detail).toContain("disk full on worktree");

    const resumed = await runShift({ ...setup, ledger: new Ledger(setup.paths.ledger, plan.night) });
    expect(resumed).toEqual({ mode: "resumed", status: "done" });
  });
});

describe("prompt 13 fix 2: host sleep detection and exclusion from active work time", () => {
  it("watchHostSleep catches a wall-clock suspend gap on stop() and ignores normal elapsed time", () => {
    let t = Date.parse("2026-12-21T23:00:00.000Z");
    const normal = watchHostSleep({ now: () => new Date(t), stepMs: 15_000 });
    t += 30_000;
    expect(normal.stop()).toEqual([]);

    const slept = watchHostSleep({ now: () => new Date(t), stepMs: 15_000 });
    // Simulate 5 hours of lid-closed Mac sleep.
    t += 5 * 3_600_000 + 15_000;
    const gaps = slept.stop();
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.overMs).toBe(5 * 3_600_000);
  });

  it("excludes host_slept during tirion from active workMs and reports sleepMs separately", () => {
    const dir = makeTempDir("p13-sleep-report-");
    const plan = makeShiftPlan(1, "2026-12-21");
    const paths = runPaths(dir, "runs", plan.night);
    mkdirSync(paths.nightDir, { recursive: true });
    writeFileSync(paths.plan, JSON.stringify(plan));

    let t = Date.parse("2026-12-20T22:00:00.000Z");
    const ledger = new Ledger(paths.ledger, plan.night, { now: () => new Date(t) });
    ledger.append({ type: "queued", planHash: plan.planHash, files: 1, runId: "manual" });
    ledger.append({ type: "started", file: "f1.ts", attempt: 1, worktree: "/w", branch: "b" });
    // 5h of lid sleep during Tirion + 30m of actual work = 5h 30m wall time.
    const sleepFrom = new Date(t + 10 * 60_000).toISOString();
    const sleepTo = new Date(t + 10 * 60_000 + 5 * 3_600_000).toISOString();
    t += 10 * 60_000 + 5 * 3_600_000;
    ledger.append({ type: "host_slept", file: "f1.ts", from: sleepFrom, to: sleepTo, gapMs: 5 * 3_600_000, during: "tirion" });
    t += 20 * 60_000;
    ledger.append({ type: "accepted", file: "f1.ts", commit: "abc123", proofs: ["tsc:pass"], diffStat: "+5 -1" });
    ledger.append({ type: "shift_finished", status: "done" });

    const facts = readFacts(paths);
    expect(facts.time.wallMs).toBe(5 * 3_600_000 + 30 * 60_000);
    expect(facts.time.sleepMs).toBe(5 * 3_600_000);
    expect(facts.time.workMs).toBe(30 * 60_000);
    expect(facts.files[0]?.workMs).toBe(30 * 60_000);

    const report = formatMorningReport(plan.night, facts, [], { timeZone: "Africa/Lagos" });
    expect(report).toContain("working 30m 0s");
    expect(report).toContain("sleeping 5h 0m");
    expect(report).toContain("the host slept from");
    expect(report).toContain("during tirion");
  });
});

describe("prompt 13 fix 3: retry files that timed out due to sleep once before parking", () => {
  async function setupTirion(planSteps: string[], clockJumps: number[]) {
    const dir = makeTempDir("p13-tirion-");
    const repo = join(dir, "target");
    mkdirSync(join(repo, "client"), { recursive: true });
    writeFileSync(join(repo, "client", "a.js"), "export const a = 1;\n");
    writeFileSync(join(repo, ".gitignore"), "node_modules\n");
    mkdirSync(join(repo, "node_modules"));
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "init");
    const sha = (await realExec("git", ["rev-parse", "HEAD"], { cwd: repo })).stdout.trim();

    const cfg: ShiftConfig = {
      targetPath: repo, fork: "f", upstream: "u", baseBranch: "main", targetNodeBin: "/nonexistent-bin",
      tirionBin: FAKE_TIRION, workRoot: join(dir, "work"), runsDir: "runs", supervisorId: "typedawn-converter",
      staleAfterMs: 300000, retryCap: 2, fileTimeoutMs: 30000, nightlySpendCapUsd: 40, perFileCapUsd: 2.5,
      maxFiles: null, include: [], exclude: [], typecheckCommands: [], startAt: "22:30",
    };
    const paths = runPaths(dir, "runs", "2026-12-21");
    let t = Date.parse("2026-12-21T00:00:00.000Z");
    const ledger = new Ledger(paths.ledger, "2026-12-21", { now: () => new Date(t) });
    const wt = await prepareWorktree({ exec: realExec, targetPath: repo, workRoot: cfg.workRoot, night: "2026-12-21", slug: "client__a", file: "client/a.js", headSha: sha, ledger });
    const log = join(dir, "log.txt");
    const env = { FAKE_PLAN: JSON.stringify(planSteps), FAKE_STATE: join(dir, "state"), FAKE_LOG: log };

    // Each call to now() pops the next jump (watchHostSleep calls now() at start and stop).
    const now = () => {
      const jump = clockJumps.shift() ?? 0;
      t += jump;
      return new Date(t);
    };
    const result = await runTirion({
      config: cfg, paths, ledger, file: wt.to, worktree: wt.worktree, attempt: 1,
      taskText: buildTaskText({ file: wt.to, typecheckCommands: [] }), env, confineShell: "off", graceMs: 500, now,
    });
    const events = readLedger(paths.ledger).events;
    const calls = readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("["));
    return { result, events, calls };
  }

  it("retries once when a timeout coincides with host sleep and succeeds on the retry", async () => {
    // now() call 1 (watch start): +0; now() call 2 (watch stop after timeout): +10 min simulated sleep.
    const { result, events, calls } = await setupTirion(["timeout", "success"], [0, 600_000]);
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(events.filter((e) => e.type === "host_slept")).toMatchObject([{ during: "tirion" }]);
    expect(events.filter((e) => e.type === "retry")).toHaveLength(1);
  });

  it("parks tirion-timeout if the single sleep-timeout retry also times out", async () => {
    // Both runs experience sleep and time out: only 1 retry is allowed (2 calls total), then park.
    const { result, calls } = await setupTirion(["timeout", "timeout", "success"], [0, 600_000, 0, 600_000]);
    expect(result).toMatchObject({ ok: false, reason: "tirion-timeout" });
    expect(calls).toHaveLength(2);
  });

  it("does not retry a timeout when no host sleep occurred", async () => {
    const { result, events, calls } = await setupTirion(["timeout", "success"], [0, 5_000]);
    expect(result).toMatchObject({ ok: false, reason: "tirion-timeout" });
    expect(calls).toHaveLength(1);
    expect(events.filter((e) => e.type === "host_slept")).toHaveLength(0);
  });
});

describe("prompt 13 fix 4: skip files already typed by an earlier night", () => {
  function makeTarget(): string {
    const target = join(makeTempDir("p13-target-"), "mini");
    cpSync(FIXTURE, target, { recursive: true });
    git(target, "init", "-q");
    git(target, "add", ".");
    git(target, "commit", "-q", "-m", "fixture");
    return target;
  }

  function stubExec(): Exec {
    const ok = (stdout = ""): ExecResult => ({ exitCode: 0, stdout, stderr: "", timedOut: false });
    return async (command, args, opts) => {
      if (command === "git") return realExec(command, args, opts);
      if (command === "gh") return ok("[]");
      if (command === "npm") return ok("");
      if (command === "npx") {
        writeFileSync(args[args.indexOf("--outputFile") + 1] ?? "", JSON.stringify({ numPassedTests: 5, numFailedTests: 0 }));
        return ok("");
      }
      if (command === "node") return ok(JSON.stringify({ status: "no-babel" }));
      throw new Error(`unexpected command ${command}`);
    };
  }

  function makeConfig(target: string, fork = "me/fork"): ShiftConfig {
    return parseShiftConfig({
      shift: {
        targetPath: target, fork, upstream: "up/stream", baseBranch: "develop",
        targetNodeBin: "/node18/bin", tirionBin: "/t", workRoot: makeTempDir("p13-work-"), runsDir: "runs",
        supervisorId: "s", staleAfterMs: 300000, retryCap: 2, fileTimeoutMs: 1000, nightlySpendCapUsd: 40,
        perFileCapUsd: 2.5, maxFiles: null,
        include: ["client/**", "server/**"],
        exclude: ["**/*.test.*", "**/*.spec.*", "**/__tests__/**", "**/__mocks__/**", "**/*.stories.*", "server/migrations/**", "server/scripts/**"],
        typecheckCommands: [],
      },
    });
  }

  it("skips files accepted in an earlier night for the same fork, keeps parked ones, and ignores other forks / dev nights", async () => {
    const root = makeTempDir("p13-runs-");
    const target = makeTarget();
    const cfg = makeConfig(target, "me/fork");

    // Earlier night 2026-12-20 on the same fork accepted client/a.ts and client/components/Button.tsx, parked client/b.ts.
    const prev = runPaths(root, "runs", "2026-12-20");
    const prevPlan = makePlan({
      version: 1, night: "2026-12-20",
      target: { path: target, fork: "me/fork", baseBranch: "develop", headSha: "abc" },
      createdAt: "2026-12-20T00:00:00.000Z",
      caps: { maxFiles: null, spendUsd: 40, retryCap: 2, fileTimeoutMs: 1000 },
      baselines: { jsFiles: 1, tsFiles: 0, anyCount: 0, suppressions: 0, typedFileShare: 0, tests: { passed: 0, failed: 0 }, typecheck: { errors: 0 }, sonar: null, toolchain: { compiler: "none" } },
      skipped: [], files: [],
    });
    mkdirSync(prev.nightDir, { recursive: true });
    writeFileSync(prev.plan, JSON.stringify(prevPlan));
    const prevLedger = new Ledger(prev.ledger, "2026-12-20");
    prevLedger.append({ type: "accepted", file: "client/a.ts", commit: "c1", proofs: ["tsc:pass"], diffStat: "+1 -1" });
    prevLedger.append({ type: "accepted", file: "client/components/Button.tsx", commit: "c2", proofs: ["tsc:pass"], diffStat: "+1 -1" });
    prevLedger.append({ type: "parked", file: "client/b.ts", reason: "tirion-timeout", detail: "timed out" });

    // Another earlier night on a DIFFERENT fork accepted client/util.ts -> must NOT be skipped.
    const other = runPaths(root, "runs", "2026-12-19");
    mkdirSync(other.nightDir, { recursive: true });
    writeFileSync(other.plan, JSON.stringify({ ...prevPlan, night: "2026-12-19", target: { ...prevPlan.target, fork: "other/repo" } }));
    new Ledger(other.ledger, "2026-12-19").append({ type: "accepted", file: "client/util.ts", commit: "c3", proofs: ["tsc:pass"], diffStat: "+1 -1" });

    // A dev night under the same parent should never be inherited by a real night.
    expect(listPriorAcceptedFiles(join(root, "runs"), "2026-12-21", "me/fork").has("client/util.ts")).toBe(false);

    const nextPaths = runPaths(root, "runs", "2026-12-21");
    const result = await survey({ config: cfg, night: "2026-12-21", exec: stubExec(), paths: nextPaths });
    const plannedPaths = result.plan.files.map((f) => f.path);
    expect(plannedPaths).not.toContain("client/a.js");
    expect(plannedPaths).not.toContain("client/components/Button.jsx");
    expect(plannedPaths).toContain("client/b.js");
    expect(plannedPaths).toContain("client/util.js");
    expect(result.plan.skipped).toEqual(
      expect.arrayContaining([
        { path: "client/a.js", reason: "already-typed", night: "2026-12-20" },
        { path: "client/components/Button.jsx", reason: "already-typed", night: "2026-12-20" },
      ]),
    );

    // Round-trip validation of the frozen plan with already-typed skipped entries.
    const reloaded = loadPlan(result.planPath);
    expect(reloaded.skipped).toEqual(result.plan.skipped);

    // Sanity check devRunPaths still isolates dev nights.
    expect(devRunPaths(root, "dev-2026-12-21").nightDir).toContain("dev-runs");
  });
});
