import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Ledger, readLedger, type NewLedgerEvent } from "../src/ledger.ts";
import { makeTempDir } from "./helpers.ts";

const fixed = () => new Date("2026-12-19T01:00:00.000Z");
const started: NewLedgerEvent = { type: "started", file: "a", attempt: 1, worktree: "w", branch: "b" };
const retry: NewLedgerEvent = { type: "provider_retry", attempt: 1, retry: 2, exitCode: 75, waitMs: 60000 };

function newPath(): string {
  return join(makeTempDir(), "n", "ledger.jsonl");
}

describe("ledger", () => {
  it("adds ts, night and seq, one line per event", () => {
    const path = newPath();
    const ledger = new Ledger(path, "2026-12-19", { now: fixed });
    expect(ledger.append(started)).toMatchObject({ ts: "2026-12-19T01:00:00.000Z", night: "2026-12-19", seq: 1 });
    ledger.append(retry);
    const read = readLedger(path);
    expect(read.tornTail).toBe(false);
    expect(read.events.map((e) => [e.type, e.seq])).toEqual([["started", 1], ["provider_retry", 2]]);
    expect(readFileSync(path, "utf8").split("\n")).toHaveLength(3);
  });

  it("uses the real clock by default", () => {
    const event = new Ledger(newPath(), "2026-12-19").append(started);
    expect(Number.isNaN(Date.parse(event.ts))).toBe(false);
  });

  it("continues seq after a restart", () => {
    const path = newPath();
    new Ledger(path, "n", { now: fixed }).append(started);
    const again = new Ledger(path, "n", { now: fixed });
    expect(again.repairedTornTail).toBe(false);
    expect(again.append(retry).seq).toBe(2);
  });

  it("reads a missing file as empty", () => {
    expect(readLedger(join(makeTempDir(), "none.jsonl"))).toEqual({ events: [], tornTail: false, lines: [] });
  });

  it("drops a torn final line, reports it, and appends cleanly", () => {
    const path = newPath();
    new Ledger(path, "n", { now: fixed }).append(started);
    appendFileSync(path, '{"ts":"x","night":"n","se');
    const read = readLedger(path);
    expect(read.tornTail).toBe(true);
    expect(read.events).toHaveLength(1);
    const ledger = new Ledger(path, "n", { now: fixed });
    expect(ledger.repairedTornTail).toBe(true);
    ledger.append(retry);
    const after = readLedger(path);
    expect(after.tornTail).toBe(false);
    expect(after.events.map((e) => e.seq)).toEqual([1, 2]);
  });

  it("treats a torn only line as an empty ledger", () => {
    const path = newPath();
    new Ledger(path, "n");
    writeFileSync(path, "{bad");
    const ledger = new Ledger(path, "n", { now: fixed });
    expect(ledger.repairedTornTail).toBe(true);
    expect(ledger.append(started).seq).toBe(1);
    expect(readLedger(path).events).toHaveLength(1);
  });

  it("throws on a bad line in the middle", () => {
    const path = newPath();
    const ledger = new Ledger(path, "n", { now: fixed });
    ledger.append(started);
    appendFileSync(path, "garbage\n");
    ledger.append(retry);
    expect(() => readLedger(path)).toThrow("bad line 2");
    expect(() => new Ledger(path, "n")).toThrow("bad line 2");
  });

  it.each([
    ["a non-object", "42"],
    ["an unknown type", '{"ts":"t","night":"n","seq":1,"type":"nope"}'],
    ["a missing seq", '{"ts":"t","night":"n","type":"started"}'],
    ["null", "null"],
  ])("rejects %s as a bad middle line", (_label, line) => {
    const path = newPath();
    new Ledger(path, "n");
    writeFileSync(path, `${line}\n${line}\n`);
    expect(() => readLedger(path)).toThrow("bad line 1");
  });
});
