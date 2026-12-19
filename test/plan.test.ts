import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computePlanHash,
  freezePlan,
  loadPlan,
  makePlan,
  validatePlan,
  type Plan,
  type PlanDraft,
  type PlanFile,
} from "../src/plan.ts";
import { makeTempDir } from "./helpers.ts";

function file(index: number, path: string): PlanFile {
  const slug = path.replace(/\.jsx?$/, "").split("/").join("__");
  return { index, path, slug, folder: "client", ext: "js", imports: [], order: index };
}

function draft(files: PlanFile[] = [file(0, "client/a.js"), file(1, "client/b.js")]): PlanDraft {
  return {
    version: 1,
    night: "2026-12-19",
    target: { path: "/t", fork: "a/b", baseBranch: "develop", headSha: "abc" },
    createdAt: "2026-12-19T00:00:00.000Z",
    caps: { maxFiles: null, spendUsd: 40, retryCap: 2, fileTimeoutMs: 900000 },
    baselines: {
      jsFiles: 2,
      tsFiles: 0,
      anyCount: 0,
      suppressions: 0,
      typedFileShare: 0,
      tests: { passed: 1, failed: 0 },
      typecheck: { errors: 0 },
      sonar: null,
      toolchain: { compiler: "none" },
    },
    skipped: [{ path: "client/c.js", reason: "open-pr", pr: "u" }],
    files,
  };
}

function roundTrip(plan: Plan): unknown {
  return JSON.parse(JSON.stringify(plan));
}

describe("plan", () => {
  it("hashes the files array", () => {
    const plan = makePlan(draft());
    expect(plan.planHash).toBe(computePlanHash(plan.files));
    expect(plan.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(makePlan(draft([file(0, "client/z.js")])).planHash).not.toBe(plan.planHash);
  });

  it("validates a good plan, with sonar numbers too", () => {
    const plan = makePlan(draft());
    expect(validatePlan(roundTrip(plan))).toEqual(plan);
    const withSonar = makePlan({ ...draft(), baselines: { ...draft().baselines, sonar: { issues: 4 } } });
    expect(validatePlan(roundTrip(withSonar)).baselines.sonar).toEqual({ issues: 4 });
  });

  it("rejects bad plans", () => {
    const good = roundTrip(makePlan(draft())) as Record<string, unknown>;
    const files = good["files"] as PlanFile[];
    const rehash = (list: PlanFile[]) => ({ ...good, files: list, planHash: computePlanHash(list) });
    const cases: [string, unknown, string][] = [
      ["non-object", 5, "JSON object"],
      ["version", { ...good, version: 2 }, "version"],
      ["night", { ...good, night: "x" }, "Invalid night"],
      ["hash", { ...good, planHash: "0" }, "planHash"],
      ["ext", rehash([{ ...file(0, "a.js"), ext: "ts" as "js" }]), "files[0].ext"],
      ["index", rehash([file(1, "a.js")]), "files[0].index"],
      ["slug", rehash([{ ...file(0, "a.js"), slug: "q" }]), "files[0].slug"],
      ["dup", rehash([file(0, "a.js"), { ...file(1, "a.js"), order: 1 }]), "duplicate"],
      ["order", rehash([file(0, "a.js"), { ...file(1, "b.js"), order: 0 }]), "increasing"],
      ["skipped", { ...good, skipped: [{ path: "x", reason: "other", pr: "" }] }, "skipped[0].reason"],
      ["caps", { ...good, caps: { ...(good["caps"] as object), retryCap: "x" } }, "caps.retryCap"],
      ["baselines", { ...good, baselines: {} }, "baselines.tests"],
      ["target", { ...good, target: {} }, "target.path"],
    ];
    for (const [label, input, message] of cases) {
      expect(() => validatePlan(input), label).toThrow(message);
    }
    expect(files).toHaveLength(2);
  });

  it("freezes once, read-only, and accepts the same hash again", () => {
    const path = join(makeTempDir(), "n", "plan.json");
    const plan = makePlan(draft());
    expect(freezePlan(path, plan)).toBe("written");
    expect(statSync(path).mode & 0o222).toBe(0);
    expect(loadPlan(path)).toEqual(plan);
    const same = { ...plan, createdAt: "2027-01-01T00:00:00.000Z" };
    expect(freezePlan(path, same)).toBe("unchanged");
    expect(readFileSync(path, "utf8")).toContain("2026-12-19T00:00:00.000Z");
  });

  it("refuses a different hash and an invalid plan", () => {
    const path = join(makeTempDir(), "plan.json");
    freezePlan(path, makePlan(draft()));
    const other = makePlan(draft([file(0, "client/z.js")]));
    expect(() => freezePlan(path, other)).toThrow("refusing to replace");
    expect(() => freezePlan(join(makeTempDir(), "p.json"), { ...other, planHash: "0" })).toThrow("planHash");
  });

  it("reads a plan file that was made writable again", () => {
    const path = join(makeTempDir(), "plan.json");
    writeFileSync(path, JSON.stringify(makePlan(draft())));
    chmodSync(path, 0o644);
    expect(loadPlan(path).files).toHaveLength(2);
  });
});
