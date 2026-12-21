import { dirname, join, posix } from "node:path";
import { typedPath } from "../converter/worktree.ts";
import type { ShiftConfig } from "../config.ts";
import type { Exec } from "../exec.ts";
import { Ledger } from "../ledger.ts";
import { assertRunNightId, devRunPaths, fileSlug, isDevNight, runPaths, type RunPaths } from "../paths.ts";
import { freezePlan, makePlan, type FreezeResult, type Plan, type PlanFile } from "../plan.ts";
import { leavesFirstOrder } from "./order.ts";
import { collectBaselines } from "./baselines.ts";
import { listSourceFiles } from "./files.ts";
import { scanImports, type ImportWarning } from "./imports.ts";
import { listOpenPrFiles } from "./open-prs.ts";
import { listPriorAcceptedFiles } from "./prior-nights.ts";

export interface SurveyOptions {
  config: ShiftConfig;
  night: string;
  exec: Exec;
  /** Folder that holds `<night>/plan.json`; default is the config's `runsDir` under the current folder. */
  runsDir?: string;
  maxFiles?: number | null;
  now?: () => Date;
  /** Where the night's files go; a `dev-` night needs it (the caller picked the dev folder). */
  paths?: RunPaths;
}

export interface SurveyResult {
  plan: Plan;
  planPath: string;
  freeze: FreezeResult;
  candidates: number;
  cycles: string[][];
  warnings: ImportWarning[];
}

async function headSha(exec: Exec, targetPath: string): Promise<string> {
  const result = await exec("git", ["rev-parse", "HEAD"], { cwd: targetPath, timeoutMs: 30_000 });
  const sha = result.stdout.trim();
  if (result.exitCode !== 0 || sha === "") {
    throw new Error(`git rev-parse HEAD failed in ${targetPath}: ${result.stderr.trim()}`);
  }
  return sha;
}

function planFile(path: string, index: number, imports: readonly string[]): PlanFile {
  return {
    index,
    path,
    slug: fileSlug(path),
    folder: posix.dirname(path) === "." ? "" : posix.dirname(path),
    ext: path.endsWith(".jsx") ? "jsx" : "js",
    imports: [...imports],
    order: index,
  };
}

export async function survey(options: SurveyOptions): Promise<SurveyResult> {
  const { config, exec } = options;
  const night = assertRunNightId(options.night);
  const now = options.now ?? (() => new Date());
  const maxFiles = options.maxFiles === undefined ? config.maxFiles : options.maxFiles;
  const paths =
    options.paths ??
    (isDevNight(night) ? devRunPaths(process.cwd(), night) : runPaths(process.cwd(), options.runsDir ?? config.runsDir, night));

  const sha = await headSha(exec, config.targetPath);
  const files = await listSourceFiles(exec, config.targetPath, config);
  const openPrs = await listOpenPrFiles(exec, [config.fork, config.upstream], config.targetPath);
  const priorAccepted = listPriorAcceptedFiles(dirname(paths.nightDir), night, config.fork);

  const skipped: Plan["skipped"] = [];
  const planned: string[] = [];
  for (const path of files.candidates) {
    const pr = openPrs.get(path);
    if (pr !== undefined) {
      skipped.push({ path, reason: "open-pr", pr });
      continue;
    }
    const priorNight = priorAccepted.get(typedPath(path));
    if (priorNight !== undefined) {
      skipped.push({ path, reason: "already-typed", night: priorNight });
      continue;
    }
    planned.push(path);
  }

  const scan = scanImports(config.targetPath, planned, files.tracked);
  const { order, cycles } = leavesFirstOrder(scan.graph);
  const chosen = maxFiles === null ? order : order.slice(0, maxFiles);
  const planFiles = chosen.map((path, index) => planFile(path, index, scan.graph.get(path) ?? []));

  const baselines = await collectBaselines({
    exec,
    targetPath: config.targetPath,
    nodeBin: config.targetNodeBin,
    scratchDir: join(config.workRoot, night, "survey"),
    jsFiles: files.candidates.length,
    probeFolder: planFiles[0]?.folder || "client",
    typedFiles: files.typed,
  });

  const plan = makePlan({
    version: 1,
    night,
    target: { path: config.targetPath, fork: config.fork, baseBranch: config.baseBranch, headSha: sha },
    createdAt: now().toISOString(),
    caps: {
      maxFiles,
      spendUsd: config.nightlySpendCapUsd,
      retryCap: config.retryCap,
      fileTimeoutMs: config.fileTimeoutMs,
    },
    baselines,
    skipped,
    files: planFiles,
  });
  const freeze = freezePlan(paths.plan, plan);
  new Ledger(paths.ledger, night, { now }).append({
    type: "surveyed",
    candidates: files.candidates.length,
    skipped: skipped.length,
    planned: planFiles.length,
    cycles: cycles.length,
    warnings: scan.warnings.length,
  });
  return { plan, planPath: paths.plan, freeze, candidates: files.candidates.length, cycles, warnings: scan.warnings };
}
