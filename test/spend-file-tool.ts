import { tool, type ToolDefinition } from "@future-agi/omega-core";
import type { Ledger } from "../src/ledger.ts";
import { FILE_TOOL_NAME } from "../src/shift/workflow.ts";

export const SPEND_USD = 0.75;

/**
 * A file tool that, like a real Tirion attempt, logs one `spend` event per file (same `(sessionId, attempt)` on a
 * redo, as a resumed run would). With `hang`, the call for f2 never returns after its spend line is written.
 */
export function spendFileTool(ledger: Ledger, hang: boolean): ToolDefinition {
  return tool({
    name: FILE_TOOL_NAME,
    description: "Fake per-file work that logs spend.",
    inputSchema: {
      type: "object",
      properties: { slug: { type: "string" } },
      required: ["slug"],
      additionalProperties: false,
    },
    annotations: { idempotent: true },
    execute: async (input: { slug: string }) => {
      ledger.append({
        type: "spend",
        file: `${input.slug}.ts`,
        sessionId: `sess_${input.slug}`,
        attempt: 1,
        usd: SPEND_USD,
        coveredUsd: SPEND_USD,
        inputTokens: 1,
        outputTokens: 1,
        nightTotalUsd: 0,
        capUsd: 40,
      });
      if (hang && input.slug === "f2") {
        await new Promise<never>(() => setInterval(() => undefined, 1_000));
      }
      return { slug: input.slug, state: "accepted" };
    },
  });
}
