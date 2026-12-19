import { tool, type ToolDefinition } from "@future-agi/omega-core";
import type { Ledger } from "../ledger.ts";
import type { NightMailbox, Verdict } from "../handoff/mailbox.ts";
import type { Plan, PlanFile } from "../plan.ts";
import type { NightGuard } from "./night-guard.ts";
import { FILE_TOOL_NAME } from "./workflow.ts";

export interface FileContext {
  plan: Plan;
  file: PlanFile;
  ledger: Ledger;
}

/** The real Converter plugs in later; tests inject a fake. */
export type WorkFn = (context: FileContext) => Promise<{ summary: string }>;
/** The real Verifier plugs in later; it returns the ledger seqs that back its verdict. */
export type VerifyFn = (context: FileContext, work: { summary: string }) => Promise<Verdict>;

export interface HandoffFileToolOptions {
  plan: Plan;
  ledger: Ledger;
  mailbox: NightMailbox;
  work: WorkFn;
  verify: VerifyFn;
  /** Spend cap and provider outage checks before a file starts; without it every file runs. */
  guard?: Pick<NightGuard, "before">;
}

/**
 * The per-file step: delegate, claim, work, verify, ack. Re-running it after a crash finds the open
 * delegation (the original, or the copy recovery made) and claims it instead of sending another.
 */
export function createHandoffFileTool(options: HandoffFileToolOptions): ToolDefinition {
  const { plan, ledger, mailbox } = options;
  return tool({
    name: FILE_TOOL_NAME,
    description: "Types one planned file through the mailbox handoffs.",
    inputSchema: {
      type: "object",
      properties: { slug: { type: "string" } },
      required: ["slug"],
      additionalProperties: false,
    },
    annotations: { idempotent: true },
    execute: async (input: { slug: string }) => {
      const file = plan.files.find((candidate) => candidate.slug === input.slug);
      if (file === undefined) {
        throw new Error(`Slug "${input.slug}" is not in plan ${plan.planHash}`);
      }
      const context: FileContext = { plan, file, ledger };
      // A file already running is never cut off; this only decides whether the next one may start.
      if (options.guard !== undefined && (await options.guard.before(file)) === "stop") {
        return { slug: file.slug, state: "parked" };
      }
      await mailbox.open();
      await mailbox.delegate(file.path);
      await mailbox.claim(file.path);
      const work = await options.work(context);
      await mailbox.handoff(file.path, work.summary);
      const verdict = await options.verify(context, work);
      await mailbox.acknowledge(file.path, verdict);
      return { slug: file.slug, state: verdict.ok ? "accepted" : "parked" };
    },
  });
}
