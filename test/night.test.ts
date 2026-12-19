import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { exec } from "../src/exec.ts";
import { readLedger } from "../src/ledger.ts";
import { acquireLock } from "../src/lock.ts";
import { runPaths, nightPaths, runsPaths } from "../src/paths.ts";
import { countLedger, writeMorningReport } from "../src/reporter/report.ts";
import { parseShiftConfig } from "../src/config.ts";
import { tick } from "../src/tick.ts";
import { buildPlist } from "../scripts/install-schedule.ts";
import { converterCalls, makeNightTarget, nightConfig, nightExec, nightOptions, runNight } from "./night-helpers.ts";
import { makeTempDir } from "./helpers.ts";

const CHILD = resolve(import.meta.dirname, "child-night.ts");
const NIGHT = "2026-12-19";
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function types(dir: string, night = NIGHT) {
  return readLedger(runPaths(dir, "runs", night).ledger).events.map((event) => event.type);
}

async function startChild(dir: string, target: string, work: string, hangOn: string) {
  const child = spawn(process.execPath, [CHILD, dir, target, work, NIGHT, hangOn], { stdio: "ignore" });
  const exited = new Promise((done) => child.once("exit", done));
  const started = Date.now();
  while (!converterCalls(dir).includes(hangOn)) {
    if (child.exitCode !== null || Date.now() - started > 60_000) {
      throw new Error("child never reached the hanging file");
    }
    await sleep(50);
  }
  return { child, exited };
}

function setup() {
  const dir = makeTempDir("night-");
  return { dir, target: makeNightTarget(), work: makeTempDir("nwork-") };
}

describe("shift --fake-converter", () => {
  it("freezes the plan, sends every file through the mailbox, commits, finishes and reports", async () => {
    const { dir, target, work } = setup();
    const result = await runNight({ ...nightOptions(dir, target, work, NIGHT), maxFiles: 3 });
    expect(result.status).toBe("done");
    expect(result.surveyed).toBe(true);
    expect(result.plan.files).toHaveLength(3);
    const events = readLedger(result.paths.ledger).events;
    expect(events.filter((e) => e.type === "accepted")).toHaveLength(3);
    expect(events.filter((e) => e.type === "shift_finished")).toHaveLength(1);
    const started = events.find((e) => e.type === "shift_started");
    expect(started?.type === "shift_started" && started.caffeinate).toBe("off");
    expect(existsSync(result.paths.plan)).toBe(true);
    expect(existsSync(result.paths.mailbox)).toBe(true);
    const report = readFileSync(result.paths.report, "utf8");
    expect(report).toContain("| accepted | 3 |");
    expect(report).toContain("Shift status: done");
    for (const file of result.plan.files) {
      const branch = `typedawn/${NIGHT}/${file.slug}`;
      const log = await exec("git", ["log", "--oneline", branch], { cwd: target });
      expect(log.stdout).toContain("TypeDawn: add types to");
    }
    // A second shift finds the night finished and does no more work.
    const again = await runNight(nightOptions(dir, target, work, NIGHT));
    expect(again.mode).toBe("already-finished");
    expect(converterCalls(dir)).toHaveLength(3);
  }, 120_000);

  it("holds the machine awake with caffeinate on macOS and says so", async () => {
    const { dir, target, work } = setup();
    const result = await runNight({ ...nightOptions(dir, target, work, NIGHT), maxFiles: 1, caffeinate: process.platform === "darwin" });
    const started = readLedger(result.paths.ledger).events.find((e) => e.type === "shift_started");
    expect(started?.type === "shift_started" && started.caffeinate).toBe(process.platform === "darwin" ? "held" : "off");
  }, 60_000);

  it("rejects a night that another shift holds", async () => {
    const { dir, target, work } = setup();
    const paths = runPaths(dir, "runs", NIGHT);
    const held = acquireLock(join(paths.nightDir, "shift.lock"));
    await expect(runNight(nightOptions(dir, target, work, NIGHT))).rejects.toThrow("already being worked");
    held?.release();
  });

  it("writes dev nights under test/.tmp/dev-runs", () => {
    expect(nightPaths("/r", "runs", "dev-2026-12-19").nightDir).toBe("/r/test/.tmp/dev-runs/dev-2026-12-19");
    expect(nightPaths("/r", "runs", NIGHT).nightDir).toBe(`/r/runs/${NIGHT}`);
  });
});

async function planOnly(dir: string, target: string, work: string): Promise<string[]> {
  const { survey } = await import("../src/surveyor/survey.ts");
  const options = nightOptions(dir, target, work, NIGHT);
  const result = await survey({ config: options.config, night: NIGHT, exec: nightExec, paths: nightPaths(dir, "runs", NIGHT) });
  return result.plan.files.map((file) => file.slug);
}

describe("kill and resume", () => {
  it("SIGKILL mid-file: recovery runs, the in-flight file is redone once, finished files are not", async () => {
    const { dir, target, work } = setup();
    const slugs = await planOnly(dir, target, work);
    expect(slugs.length).toBeGreaterThanOrEqual(3);
    const hang = slugs[2] as string;
    const { child, exited } = await startChild(dir, target, work, hang);
    child.kill("SIGKILL");
    await exited;
    expect(types(dir)).not.toContain("shift_finished");

    const result = await runNight(nightOptions(dir, target, work, NIGHT));
    expect(result.status).toBe("done");
    expect(result.mode).toBe("resumed");
    expect(result.recovery).not.toBeNull();
    const calls = converterCalls(dir);
    for (const slug of slugs) {
      expect(calls.filter((call) => call === slug)).toHaveLength(slug === hang ? 2 : 1);
    }
    const events = readLedger(result.paths.ledger).events;
    expect(events.filter((e) => e.type === "redelivered")).toHaveLength(1);
    expect(events.filter((e) => e.type === "accepted")).toHaveLength(slugs.length);
    expect(readFileSync(result.paths.report, "utf8")).toContain(`| accepted | ${slugs.length} |`);
  }, 180_000);

  it("SIGTERM writes killed and exits non-zero; a second shift resumes", async () => {
    const { dir, target, work } = setup();
    const slugs = await planOnly(dir, target, work);
    const hang = slugs[1] as string;
    const { child, exited } = await startChild(dir, target, work, hang);
    child.kill("SIGTERM");
    expect(await exited).toBe(143);
    const killed = readLedger(runPaths(dir, "runs", NIGHT).ledger).events.find((e) => e.type === "killed");
    expect(killed?.type === "killed" && killed.signal).toBe("SIGTERM");
    expect(killed?.type === "killed" && killed.phase).toBe("shift");
    expect(killed?.file).toMatch(/\.tsx?$/);

    const result = await runNight(nightOptions(dir, target, work, NIGHT));
    expect(result.status).toBe("done");
    expect(result.mode).toBe("resumed");
    expect(converterCalls(dir).filter((call) => call === slugs[0])).toHaveLength(1);
  }, 180_000);
});

describe("tick", () => {
  const config = () => nightConfig("/t", "/w");
  const noop = async () => ({ status: "done" as const });

  it("two ticks for the same night queue one run; the schedule moves forward", async () => {
    const root = makeTempDir("tick-");
    const now = new Date(2026, 11, 20, 23, 0, 0); // 23:00 local, after startAt
    writeFileSync(join(root, "marker"), "");
    const runs: string[] = [];
    mkdirSync(runsPaths(root, "runs").runs, { recursive: true });
    writeFileSync(runsPaths(root, "runs").schedule, JSON.stringify({ scheduleId: "typedawn-shift", taskId: "typedawn-shift", cadence: "daily", lastRunAt: new Date(2026, 11, 19, 22, 30).toISOString() }));
    const first = await tick({ config: config(), root, now, runNight: async (night) => (runs.push(night), { status: "done" }) });
    const second = await tick({ config: config(), root, now: new Date(now.getTime() + 15 * 60_000), runNight: async (night) => (runs.push(night), { status: "done" }) });
    expect(first).toEqual(expect.objectContaining({ kind: "ran" }));
    expect(second.kind).toBe("idle");
    expect(runs).toEqual(["2026-12-20"]);
    const schedule = JSON.parse(readFileSync(runsPaths(root, "runs").schedule, "utf8"));
    expect(new Date(schedule.lastRunAt).getTime()).toBe(new Date(2026, 11, 20, 22, 30).getTime());
    expect(readFileSync(runsPaths(root, "runs").tickLog, "utf8")).toContain("running the shift for 2026-12-20");
  });

  it("creates the first schedule at the latest past start time and is idle before the next one", async () => {
    const root = makeTempDir("tick-");
    const outcome = await tick({ config: config(), root, now: new Date(2026, 11, 20, 10, 0), runNight: noop });
    expect(outcome).toEqual({ kind: "idle", queued: 0 });
  });

  it("a tick while another holds the lock exits quietly", async () => {
    const root = makeTempDir("tick-");
    const held = acquireLock(runsPaths(root, "runs").tickLock);
    let ran = false;
    const outcome = await tick({ config: config(), root, now: new Date(), runNight: async () => ((ran = true), { status: "done" as const }) });
    held?.release();
    expect(outcome.kind).toBe("locked");
    expect(ran).toBe(false);
  });

  it("takes over a stale lock whose pid is dead", async () => {
    const root = makeTempDir("tick-");
    const lock = runsPaths(root, "runs").tickLock;
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "pid"), "999999\n");
    const outcome = await tick({ config: config(), root, now: new Date(2026, 11, 20, 10, 0), runNight: noop, lock: { isAlive: () => false } });
    expect(outcome.kind).toBe("idle");
    expect(readFileSync(runsPaths(root, "runs").tickLog, "utf8")).toContain("took over a stale lock");
    expect(existsSync(lock)).toBe(false);
  });

  it("a failed shift is not requeued", async () => {
    const root = makeTempDir("tick-");
    mkdirSync(runsPaths(root, "runs").runs, { recursive: true });
    writeFileSync(runsPaths(root, "runs").schedule, JSON.stringify({ scheduleId: "typedawn-shift", taskId: "typedawn-shift", cadence: "daily", lastRunAt: new Date(2026, 11, 19, 22, 30).toISOString() }));
    const now = new Date(2026, 11, 20, 23, 0);
    let calls = 0;
    const failing = async () => {
      calls += 1;
      throw new Error("boom");
    };
    const first = await tick({ config: config(), root, now, runNight: failing });
    expect(first).toMatchObject({ kind: "failed", error: "boom" });
    const later = await tick({ config: config(), root, now: new Date(now.getTime() + 15 * 60_000), runNight: failing });
    expect(later.kind).toBe("idle");
    expect(calls).toBe(1);
    const failedStatus = await tick({ config: config(), root, now: new Date(2026, 11, 21, 23, 0), runNight: async () => ({ status: "failed" as const }) });
    expect(failedStatus.kind).toBe("failed");
  });
});

describe("report and schedule", () => {
  it("regenerates the report from the ledger", async () => {
    const { dir, target, work } = setup();
    const result = await runNight({ ...nightOptions(dir, target, work, NIGHT), maxFiles: 2 });
    const before = readFileSync(result.paths.report, "utf8");
    writeFileSync(result.paths.report, "stale");
    expect(writeMorningReport(NIGHT, result.paths)).toBe(before);
    expect(countLedger(readLedger(result.paths.ledger).events)).toMatchObject({ planned: 2, accepted: 2, status: "done" });
  }, 60_000);

  it("rejects a bad startAt", () => {
    const base = { targetPath: "/t", fork: "a/b", upstream: "c/d", baseBranch: "d", targetNodeBin: "/n", tirionBin: "/x", workRoot: "/w", runsDir: "runs", supervisorId: "s", retryCap: 2, fileTimeoutMs: 1, nightlySpendCapUsd: 1, maxFiles: null, include: [], exclude: [], typecheckCommands: [] };
    expect(parseShiftConfig({ shift: base }).startAt).toBe("22:30");
    expect(parseShiftConfig({ shift: { ...base, startAt: "01:05" } }).startAt).toBe("01:05");
    expect(() => parseShiftConfig({ shift: { ...base, startAt: "25:00" } })).toThrow("HH:MM");
  });

  it.runIf(process.platform === "darwin")("install-schedule prints a plist plutil accepts", async () => {
    const dir = makeTempDir("plist-");
    const file = join(dir, "t.plist");
    writeFileSync(file, buildPlist({ root: "/Users/x/typedawn & co" }));
    const lint = await exec("plutil", ["-lint", file]);
    expect(lint.exitCode).toBe(0);
    expect(readFileSync(file, "utf8")).toContain("<integer>900</integer>");
  });
});
