import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FileAgentMailboxStore } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { NightMailbox } from "../src/handoff/mailbox.ts";
import { loadInteractiveSessions } from "../src/handoff/sessions.ts";
import { readLedger } from "../src/ledger.ts";
import { recover } from "../src/recover.ts";
import { exec } from "../src/exec.ts";
import { readEffects } from "../src/shift/fake-file-tool.ts";
import { handoffSetup, runShift } from "./handoff-helpers.ts";
import { makeTempDir } from "./helpers.ts";
import { makeShiftPlan } from "./shift-helpers.ts";

const CHILD = resolve(import.meta.dirname, "child-handoff.ts");
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function killOnFile3(dir: string): Promise<void> {
  const child = spawn(process.execPath, [CHILD, dir, "f3"], { stdio: "ignore" });
  const exited = new Promise((done) => child.once("exit", done));
  const started = Date.now();
  while (!readEffects(join(dir, "effects.jsonl")).some((e) => e.slug === "f3")) {
    if (child.exitCode !== null || Date.now() - started > 30_000) {
      throw new Error("child never reached file 3");
    }
    await sleep(25);
  }
  child.kill("SIGKILL");
  await exited;
}

const count = (dir: string, key: string) =>
  readEffects(join(dir, "effects.jsonl")).filter((e) => (e.slug ?? e.tool) === key).length;

describe("mailbox handoffs", () => {
  it("runs delegate, claim, work, verify, ack and writes both stores under runs/<night>", async () => {
    const dir = makeTempDir("hand-");
    const setup = handoffSetup(dir, makeShiftPlan(2));
    expect((await runShift(setup)).status).toBe("done");
    const store = new FileAgentMailboxStore(setup.paths.mailbox);
    const all = await store.listDeliveries({ sessionId: setup.mailbox.sessionId });
    for (const path of ["f1.js", "f2.js"]) {
      const thread = all.filter((d) => d.threadId === path);
      expect(thread.filter((d) => d.message.intent === "delegation")).toHaveLength(1);
      const handoff = thread.find((d) => d.message.intent === "handoff");
      expect(handoff?.message.to.id).toBe("agent:verifier");
      expect(handoff?.acknowledgement?.evidenceRefs[0]).toMatch(/^ledger:\d+$/);
      expect(thread.filter((d) => d.message.intent === "status" && d.message.to.id === "agent:surveyor").length).toBe(2);
      expect(thread.every((d) => d.status === "acknowledged")).toBe(true);
    }
    expect(setup.paths.mailbox.startsWith(setup.paths.nightDir)).toBe(true);
    expect(setup.paths.delegatedWork.startsWith(setup.paths.nightDir)).toBe(true);
    const sessions = await loadInteractiveSessions(setup.paths.delegatedWork);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.turns.length).toBe(all.length);
  });

  it("reuses an open delegation instead of sending a second", async () => {
    const dir = makeTempDir("reuse-");
    const { mailbox } = handoffSetup(dir, makeShiftPlan(1));
    await mailbox.open();
    const a = await mailbox.delegate("f1.js");
    const b = await mailbox.delegate("f1.js");
    expect(b.id).toBe(a.id);
    await expect(new NightMailbox(handoffSetup(dir, makeShiftPlan(1)).paths, "2026-12-19").claim("nope.js")).rejects.toThrow(/No open delegation/);
  });

  it("writes the write-ahead log next to the store after 32 deliveries", async () => {
    const dir = makeTempDir("wal-");
    const { mailbox, paths } = handoffSetup(dir, makeShiftPlan(1));
    await mailbox.open();
    expect(existsSync(paths.mailboxWal)).toBe(false);
    for (let i = 0; i < 33; i += 1) {
      await mailbox.store.appendDelivery({
        sessionId: mailbox.sessionId,
        message: { from: { id: "agent:surveyor" }, to: { id: "agent:converter" }, intent: "status", content: `n${i}` },
      });
    }
    expect(paths.mailboxWal).toBe(`${paths.mailbox}.wal.jsonl`);
    expect(existsSync(paths.mailboxWal)).toBe(true);
    expect(paths.mailboxWal.startsWith(paths.nightDir)).toBe(true);
  });
});

describe("crash recovery", () => {
  it("restarts the dead converter and re-delivers file 3 once, via the omega CLI", async () => {
    const dir = makeTempDir("crash-");
    await killOnFile3(dir);
    const plan = makeShiftPlan();
    const setup = handoffSetup(dir, plan);
    const killedAt = (await loadInteractiveSessions(setup.paths.delegatedWork))[0]?.capturedAt ?? "";
    expect(killedAt).not.toBe("");
    const now = new Date(Date.parse(killedAt) + 10 * 60_000);
    const options = { paths: setup.paths, ledger: setup.ledger, supervisorId: "typedawn-converter", staleAfterMs: 300_000, now, cli: { exec } };

    const first = await recover(options);
    expect(first.mode).toBe("cli");
    expect(first.plan.restart).toHaveLength(1);
    const original = (await setup.mailbox.deliveriesOf("f3.js")).find((d) => d.message.intent === "delegation");
    expect(first.plan.redeliver).toEqual([original?.id]);
    expect(first.execution.counts.redelivered).toBe(1);
    expect(JSON.parse(readFileSync(setup.paths.recoveryPlan, "utf8")).restart).toHaveLength(1);
    expect(existsSync(setup.paths.recoveryExecution)).toBe(true);

    const second = await recover({ ...options, ledger: setup.ledger });
    expect(second.execution.counts.redelivered).toBe(0);
    expect(second.execution.counts.alreadyRedelivered).toBe(1);

    const fresh = handoffSetup(dir, plan);
    expect((await runShift(fresh)).status).toBe("done");
    expect(["f1", "f2", "f3", "f4", "report"].map((k) => count(dir, k))).toEqual([1, 1, 2, 1, 1]);

    const thread = await fresh.mailbox.deliveriesOf("f3.js");
    const delegations = thread.filter((d) => d.message.intent === "delegation");
    expect(delegations).toHaveLength(2);
    const orig = delegations.find((d) => d.id === original?.id);
    const copy = delegations.find((d) => d.parentDeliveryId === original?.id);
    expect(orig?.status).toBe("acknowledged");
    expect(orig?.acknowledgement?.summary).toMatch(/superseded by/);
    expect(copy?.acknowledgement?.status).toBe("handled");
    expect(thread.filter((d) => d.status === "queued" || d.status === "claimed")).toEqual([]);

    const types = readLedger(setup.paths.ledger).events.map((e) => e.type);
    expect(types).not.toContain("killed");
    const tail = types.filter((t) => ["redelivered", "resumed", "shift_finished"].includes(t));
    expect(tail).toEqual(["redelivered", "resumed", "shift_finished"]);
  }, 120_000);

  it("only resumes at +1 minute, library path, nothing re-delivered", async () => {
    const dir = makeTempDir("quiet-");
    await killOnFile3(dir);
    const setup = handoffSetup(dir, makeShiftPlan());
    const captured = (await loadInteractiveSessions(setup.paths.delegatedWork))[0]?.capturedAt ?? "";
    const result = await recover({
      paths: setup.paths,
      ledger: setup.ledger,
      supervisorId: "typedawn-converter",
      staleAfterMs: 300_000,
      now: new Date(Date.parse(captured) + 60_000),
    });
    expect(result.mode).toBe("library");
    expect(result.plan.resume).toHaveLength(1);
    expect(result.plan.restart).toEqual([]);
    expect(result.plan.redeliver).toEqual([]);
    expect(result.execution.counts.redelivered).toBe(0);
  }, 60_000);
});
