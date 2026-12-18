import { tool, type ToolDefinition } from "@future-agi/omega-core";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { ShiftStatus } from "../ledger.ts";
import { FILE_TOOL_NAME, REPORT_TOOL_NAME } from "./workflow.ts";

export interface FakeEffect {
  tool: "file" | "report";
  slug?: string;
}

export function readEffects(effectsFile: string): FakeEffect[] {
  if (!existsSync(effectsFile)) {
    return [];
  }
  return readFileSync(effectsFile, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as FakeEffect);
}

export interface FakeFileToolOptions {
  effectsFile: string;
  /** Slug whose call never returns (the tool is waiting forever, as a hung Tirion would). */
  hangOn?: string;
}

/** Appends one line per call, before doing anything else. The file work is idempotent by design. */
export function createFakeFileTool(options: FakeFileToolOptions): ToolDefinition {
  return tool({
    name: FILE_TOOL_NAME,
    description: "Fake per-file work for tests and the demo.",
    inputSchema: {
      type: "object",
      properties: { slug: { type: "string" } },
      required: ["slug"],
      additionalProperties: false,
    },
    annotations: { idempotent: true },
    execute: async (input: { slug: string }) => {
      appendFileSync(options.effectsFile, `${JSON.stringify({ tool: "file", slug: input.slug })}\n`);
      if (options.hangOn === input.slug) {
        await new Promise<never>(() => setInterval(() => undefined, 1_000));
      }
      return { slug: input.slug, state: "accepted" };
    },
  });
}

export function createFakeReportTool(effectsFile: string, status: ShiftStatus = "done"): ToolDefinition {
  return tool({
    name: REPORT_TOOL_NAME,
    description: "Fake morning report step for tests and the demo.",
    inputSchema: {
      type: "object",
      properties: { night: { type: "string" } },
      additionalProperties: true,
    },
    annotations: { idempotent: true },
    execute: () => {
      appendFileSync(effectsFile, `${JSON.stringify({ tool: "report" })}\n`);
      return { status };
    },
  });
}
