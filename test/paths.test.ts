import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertDevNightId,
  assertNightId,
  devRunPaths,
  assertSafeWorkRoot,
  auditFilePath,
  fileSlug,
  nightId,
  runPaths,
  workPaths,
} from "../src/paths.ts";

describe("dev nights", () => {
  it("accepts dev ids and writes only under test/.tmp/dev-runs", () => {
    expect(assertDevNightId("dev-2026-12-18-b")).toBe("dev-2026-12-18-b");
    const p = devRunPaths("/r", "dev-2026-12-18-b");
    expect(p.ledger).toBe("/r/test/.tmp/dev-runs/dev-2026-12-18-b/ledger.jsonl");
    expect(workPaths("/home/u/work", "dev-2026-12-18-b", "a").worktree).toBe("/home/u/work/dev-2026-12-18-b/a");
  });

  it.each(["2026-12-19", "dev-", "dev-2026-02-30", "dev-x", "Dev-2026-12-18", ""])("refuses %j as a dev id", (night) => {
    expect(() => assertDevNightId(night)).toThrow("Invalid dev night id");
  });

  it("refuses a dev id in runs/ and a real id passes through", () => {
    expect(() => runPaths("/r", "runs", "dev-2026-12-18")).toThrow("dev-runs");
    expect(() => devRunPaths("/r", "2026-12-19")).toThrow("Invalid dev night id");
    expect(() => workPaths("/home/u/work", "dev-bad", "a")).toThrow("Invalid night id");
  });
});

describe("paths", () => {
  it("formats night ids", () => {
    expect(nightId(new Date(2026, 0, 5))).toBe("2026-01-05");
    expect(assertNightId("2026-12-19")).toBe("2026-12-19");
  });

  it.each(["2026-1-1", "2026-02-30", "2026-13-01", "abc", ""])("rejects night %j", (night) => {
    expect(() => assertNightId(night)).toThrow("Invalid night id");
  });

  it("makes slugs", () => {
    expect(fileSlug("client/a/b.jsx")).toBe("client__a__b");
    expect(fileSlug("server/x.js")).toBe("server__x");
    expect(fileSlug("noext")).toBe("noext");
  });

  it("builds run paths", () => {
    const p = runPaths("/r", "runs", "2026-12-19");
    expect(p.plan).toBe("/r/runs/2026-12-19/plan.json");
    expect(p.omegaStore).toBe("/r/runs/omega/runs.sqlite");
    expect(p.mailboxWal).toBe("/r/runs/2026-12-19/mailbox.json.wal.jsonl");
    expect(p.checkpointTemp).toBe("/r/runs/2026-12-19/checkpoint.json.tmp");
    expect(p.recoveryExecution).toBe("/r/runs/2026-12-19/recovery/execution.json");
    expect(auditFilePath(p, "a__b")).toBe("/r/runs/2026-12-19/files/a__b.json");
    expect(() => runPaths("/r", "runs", "bad")).toThrow();
  });

  it("builds work paths and refuses temp roots", () => {
    expect(workPaths("/home/u/work", "2026-12-19", "a")).toEqual({
      nightDir: "/home/u/work/2026-12-19",
      worktree: "/home/u/work/2026-12-19/a",
      branch: "typedawn/2026-12-19/a",
    });
    for (const root of ["/tmp", "/tmp/x", "/private/tmp/x", "/var/folders/ab/c", join(tmpdir(), "z")]) {
      expect(() => assertSafeWorkRoot(root)).toThrow("temp folder");
    }
    expect(() => assertSafeWorkRoot("/home/u/w", "/home/u")).toThrow("temp folder");
    expect(assertSafeWorkRoot("/home/u/w", "/other")).toBe("/home/u/w");
    expect(assertSafeWorkRoot("/tmpfoo", "")).toBe("/tmpfoo");
    expect(() => workPaths("/tmp/w", "2026-12-19", "a")).toThrow();
  });
});
