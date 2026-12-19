import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readLedger } from "../src/ledger.ts";
import { nightSpend } from "../src/spend.ts";
import { SPEND_USD, spendFileTool } from "./spend-file-tool.ts";
import { readEffects } from "../src/shift/fake-file-tool.ts";
import { readSavedCheckpoint } from "../src/shift/workflow.ts";
import { makeTempDir } from "./helpers.ts";
import { makeShiftPlan, runShift, shiftSetup } from "./shift-helpers.ts";

const CHILD = resolve(import.meta.dirname, "child-shift.ts");
const CHILD_SPEND = resolve(import.meta.dirname, "child-spend-shift.ts");

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function killChildOnFile3(dir: string): Promise<{ signal: NodeJS.Signals | null; code: number | null }> {
  const effectsFile = join(dir, "effects.jsonl");
  const child = spawn(process.execPath, [CHILD, dir, "f3"], { stdio: "ignore" });
  const exited = new Promise<{ signal: NodeJS.Signals | null; code: number | null }>((done) =>
    child.once("exit", (code, signal) => done({ code, signal })),
  );
  const started = Date.now();
  while (!readEffects(effectsFile).some((effect) => effect.slug === "f3")) {
    if (child.exitCode !== null || Date.now() - started > 30_000) {
      throw new Error("the shift child never reached file 3");
    }
    await sleep(25);
  }
  child.kill("SIGKILL");
  return exited;
}

function count(effectsFile: string, key: string): number {
  return readEffects(effectsFile).filter((effect) => (effect.slug ?? effect.tool) === key).length;
}

describe("shift kill and resume", () => {
  it("resumes after SIGKILL, re-running only the in-flight file", async () => {
    const dir = makeTempDir("kill-");
    const plan = makeShiftPlan();
    const crash = await killChildOnFile3(dir);
    expect(crash.signal).toBe("SIGKILL");

    const setup = shiftSetup(dir, plan);
    const saved = readSavedCheckpoint(setup.paths);
    expect(saved?.checkpoint.completedNodeIds).toEqual(["input", "file:f1", "file:f2"]);
    expect(saved?.checkpoint.nextNodeIds).toEqual(["file:f3"]);
    const lines = readFileSync(setup.paths.checkpointLog, "utf8").trim().split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(3);

    const result = await runShift(setup);
    expect(result).toEqual({ mode: "resumed", status: "done" });
    expect(["f1", "f2", "f3", "f4", "report"].map((key) => count(setup.effectsFile, key))).toEqual([1, 1, 2, 1, 1]);

    const events = readLedger(setup.paths.ledger).events;
    expect(events.map((event) => event.type)).toEqual(["resumed", "shift_finished"]);
    expect(events[0]).toMatchObject({ type: "resumed", redo: "f3", completed: ["f1", "f2"], fromCheckpoint: 2 });

    const again = await runShift(shiftSetup(dir, plan));
    expect(again.mode).toBe("already-finished");
    expect(count(setup.effectsFile, "report")).toBe(1);
    expect(readLedger(setup.paths.ledger).events).toHaveLength(2);
  }, 60_000);

  it("counts a spend written before a SIGKILL once after the resume", async () => {
    const dir = makeTempDir("kill-spend-");
    const plan = makeShiftPlan(3);
    const setup = shiftSetup(dir, plan);
    const child = spawn(process.execPath, [CHILD_SPEND, dir, "hang"], { stdio: "ignore" });
    const exited = new Promise<NodeJS.Signals | null>((done) => child.once("exit", (_code, signal) => done(signal)));
    const started = Date.now();
    const spendOf = (file: string) => readLedger(setup.paths.ledger).events.filter((e) => e.type === "spend" && e.file === file);
    while (spendOf("f2.ts").length === 0) {
      if (child.exitCode !== null || Date.now() - started > 30_000) {
        throw new Error("the shift child never wrote a spend event for f2");
      }
      await sleep(25);
    }
    child.kill("SIGKILL");
    expect(await exited).toBe("SIGKILL");
    expect(nightSpend(readLedger(setup.paths.ledger).events).estimatedUsd).toBeCloseTo(2 * SPEND_USD);

    // The resumed shift redoes f2 and logs the same (sessionId, attempt) again: the night counts it once.
    const result = await runShift({ ...setup, fileTool: spendFileTool(setup.ledger, false) });
    expect(result).toEqual({ mode: "resumed", status: "done" });
    const events = readLedger(setup.paths.ledger).events;
    expect(spendOf("f2.ts").length).toBe(2);
    expect(nightSpend(events).estimatedUsd).toBeCloseTo(3 * SPEND_USD);
  }, 60_000);

  it("refuses a plan whose hash differs from the checkpoint", async () => {
    const dir = makeTempDir("hash-");
    await killChildOnFile3(dir);
    const other = makeShiftPlan(5);
    await expect(runShift(shiftSetup(dir, other))).rejects.toThrow(/refusing to resume/);
    expect(readLedger(shiftSetup(dir, other).paths.ledger).events).toEqual([]);
  }, 60_000);

  it("ignores a torn checkpoint.json.tmp", async () => {
    const dir = makeTempDir("torn-");
    await killChildOnFile3(dir);
    const setup = shiftSetup(dir, makeShiftPlan());
    writeFileSync(setup.paths.checkpointTemp, '{"planHash": "torn');
    const result = await runShift(setup);
    expect(result.status).toBe("done");
    expect(count(setup.effectsFile, "f1")).toBe(1);
  }, 60_000);
});

describe("shift in one process", () => {
  it("runs a whole shift and writes a checkpoint per file", async () => {
    const dir = makeTempDir("full-");
    const setup = shiftSetup(dir, makeShiftPlan(2));
    expect(await runShift(setup)).toEqual({ mode: "started", status: "done" });
    expect(readSavedCheckpoint(setup.paths)?.checkpoint.phase).toBe("finished");
    expect(existsSync(setup.paths.checkpointTemp)).toBe(false);
    expect(readLedger(setup.paths.ledger).events.map((event) => event.type)).toEqual(["shift_finished"]);
  });

  it("stops the shift where a saver throws", async () => {
    const dir = makeTempDir("saver-");
    const setup = shiftSetup(dir, makeShiftPlan(3));
    let calls = 0;
    const saver = (event: { kind: string }): void => {
      if (event.kind === "workflow.checkpointed" && ++calls === 2) {
        throw new Error("disk full");
      }
    };
    // Omega turns a throwing onEvent into a failed run rather than a rejection.
    expect((await runShift({ ...setup, saver })).status).toBe("failed");
    expect(count(setup.effectsFile, "f1")).toBe(1);
    expect(count(setup.effectsFile, "f3")).toBe(0);
    expect(count(setup.effectsFile, "report")).toBe(0);
    expect(readLedger(setup.paths.ledger).events.map((event) => event.type)).toEqual(["shift_finished"]);
  });

  it("reports failed when a file tool fails", async () => {
    const dir = makeTempDir("fail-");
    const setup = shiftSetup(dir, makeShiftPlan(1));
    const { tool } = await import("@future-agi/omega-core");
    const fileTool = tool({
      name: "typedawn_file",
      description: "always fails",
      inputSchema: { type: "object", properties: { slug: { type: "string" } } },
      annotations: { idempotent: true },
      execute: () => {
        throw new Error("boom");
      },
    });
    expect((await runShift({ ...setup, fileTool })).status).toBe("failed");
  });
});
