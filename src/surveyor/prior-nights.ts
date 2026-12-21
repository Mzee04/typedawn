import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readLedger } from "../ledger.ts";
import { isDevNight } from "../paths.ts";

function planFork(planPath: string): string | null {
  if (!existsSync(planPath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(planPath, "utf8")) as { target?: { fork?: unknown } };
    return typeof parsed.target?.fork === "string" ? parsed.target.fork : null;
  } catch {
    return null;
  }
}

/**
 * Returns a map from typed path (`client/a.ts`) to the earlier night id that already accepted it,
 * scanning sibling night folders in `runsRoot` for the same target fork.
 */
export function listPriorAcceptedFiles(runsRoot: string, currentNight: string, targetFork: string): Map<string, string> {
  const accepted = new Map<string, string>();
  if (!existsSync(runsRoot)) {
    return accepted;
  }
  const currentIsDev = isDevNight(currentNight);
  const entries = readdirSync(runsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const night of entries) {
    if (night === currentNight) {
      continue;
    }
    // Real nights never inherit from dev scratch runs.
    if (!currentIsDev && isDevNight(night)) {
      continue;
    }
    const nightDir = join(runsRoot, night);
    const ledgerPath = join(nightDir, "ledger.jsonl");
    if (!existsSync(ledgerPath)) {
      continue;
    }
    const fork = planFork(join(nightDir, "plan.json"));
    if (fork !== null && targetFork !== "" && fork !== targetFork) {
      continue;
    }
    for (const event of readLedger(ledgerPath).events) {
      if (event.type === "accepted" && event.file !== undefined && !accepted.has(event.file)) {
        accepted.set(event.file, night);
      }
    }
  }
  return accepted;
}
