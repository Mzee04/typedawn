import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { NightMailbox } from "../src/handoff/mailbox.ts";
import { createHandoffFileTool } from "../src/shift/file-step.ts";
import { createFakeReportTool } from "../src/shift/fake-file-tool.ts";
import { Ledger } from "../src/ledger.ts";
import { runPaths } from "../src/paths.ts";
import type { Plan } from "../src/plan.ts";
import { runShift } from "../src/shift/run-shift.ts";

export function handoffSetup(dir: string, plan: Plan, hangOn?: string, now: () => Date = () => new Date()) {
  const paths = runPaths(dir, "runs", plan.night);
  const effectsFile = join(dir, "effects.jsonl");
  const ledger = new Ledger(paths.ledger, plan.night);
  const mailbox = new NightMailbox(paths, plan.night, { now });
  const fileTool = createHandoffFileTool({
    plan,
    ledger,
    mailbox,
    work: async ({ file }) => {
      appendFileSync(effectsFile, `${JSON.stringify({ tool: "file", slug: file.slug })}\n`);
      if (hangOn === file.slug) {
        await new Promise<never>(() => setInterval(() => undefined, 1_000));
      }
      return { summary: `typed ${file.path}` };
    },
    verify: async ({ file }) => {
      const event = ledger.append({ type: "proof", file: file.slug, check: "tsc", ok: true, detail: {} });
      return { ok: true, summary: "verified", evidenceSeqs: [event.seq] };
    },
  });
  return { plan, paths, ledger, mailbox, fileTool, reportTool: createFakeReportTool(effectsFile), effectsFile };
}

export { runShift };
