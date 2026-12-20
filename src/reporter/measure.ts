import type { Exec } from "../exec.ts";
import type { Ledger } from "../ledger.ts";
import { readLedger } from "../ledger.ts";
import type { Plan } from "../plan.ts";
import { measureSource } from "../surveyor/baselines.ts";
import { buildFacts } from "./facts.ts";

export interface MeasureResult {
  measured: string[];
  failed: { file: string; error: string }[];
}

/**
 * End of the shift: for each accepted file, count `any` and suppression comments in the file as committed
 * (`git show <commit>:<path>` in the target) and write a `measured` event, so the report's numbers come from the record.
 * A file already measured at the same commit is left alone, so running it twice adds nothing.
 */
export async function measureAccepted(options: { exec: Exec; targetPath: string; plan: Plan; ledger: Ledger }): Promise<MeasureResult> {
  const events = readLedger(options.ledger.path).events;
  const facts = buildFacts({ plan: options.plan, events, audits: new Map() });
  const result: MeasureResult = { measured: [], failed: [] };
  for (const file of facts.files) {
    if (file.status !== "accepted" || file.commit === null) {
      continue;
    }
    const done = events.some((event) => event.type === "measured" && event.file === file.to && event.commit === file.commit);
    if (done) {
      continue;
    }
    const shown = await options.exec("git", ["show", `${file.commit}:${file.to}`], { cwd: options.targetPath });
    if (shown.exitCode !== 0) {
      result.failed.push({ file: file.to, error: shown.stderr.trim() });
      continue;
    }
    const stats = measureSource(file.to, shown.stdout);
    options.ledger.append({ type: "measured", file: file.to, commit: file.commit, anyCount: stats.anyCount, suppressions: stats.suppressions });
    result.measured.push(file.to);
  }
  return result;
}
