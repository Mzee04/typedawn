import { join } from "node:path";
import { Ledger } from "../src/ledger.ts";
import { runPaths } from "../src/paths.ts";
import { makePlan, type Plan } from "../src/plan.ts";
import { createFakeFileTool, createFakeReportTool } from "../src/shift/fake-file-tool.ts";
import { runShift, type RunShiftOptions } from "../src/shift/run-shift.ts";

export const NIGHT = "2026-12-19";

export function makeShiftPlan(count = 4, night = NIGHT): Plan {
  const files = Array.from({ length: count }, (_, i) => ({
    index: i,
    path: `f${i + 1}.js`,
    slug: `f${i + 1}`,
    folder: "",
    ext: "js" as const,
    imports: [],
    order: i,
  }));
  return makePlan({
    version: 1,
    night,
    target: { path: "t", fork: "f", baseBranch: "main", headSha: "abc" },
    createdAt: "2026-12-19T00:00:00.000Z",
    caps: { maxFiles: null, spendUsd: 1, retryCap: 2, fileTimeoutMs: 1000 },
    baselines: {
      jsFiles: count,
      tsFiles: 0,
      anyCount: 0,
      suppressions: 0,
      typedFileShare: 0,
      tests: { passed: 0, failed: 0 },
      typecheck: { errors: 0 },
      sonar: null,
      toolchain: { compiler: "none" },
    },
    skipped: [],
    files,
  });
}

export function shiftSetup(dir: string, plan: Plan, hangOn?: string): RunShiftOptions & { effectsFile: string } {
  const paths = runPaths(dir, "runs", plan.night);
  const effectsFile = join(dir, "effects.jsonl");
  return {
    plan,
    paths,
    ledger: new Ledger(paths.ledger, plan.night),
    fileTool: createFakeFileTool({ effectsFile, ...(hangOn === undefined ? {} : { hangOn }) }),
    reportTool: createFakeReportTool(effectsFile),
    effectsFile,
  };
}

export { runShift };
