import {
  AgentWorkflowRunner,
  OmegaRuntime,
  FileOmegaDurableTaskJournalStore,
  ProviderRegistry,
  ToolRegistry,
  defineWorkflow,
  echoModel,
  inputStep,
  outputStep,
  toolStep,
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowStreamEvent,
  type ToolDefinition,
} from "@future-agi/omega-core";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { writeJsonAtomic } from "../atomic.ts";
import type { Plan } from "../plan.ts";
import type { RunPaths } from "../paths.ts";

export const FILE_TOOL_NAME = "typedawn_file";
export const DEFAULT_MAX_SUPERSTEPS = 64;
const SUPERSTEP_HEADROOM = 16;

/** Scales Omega's superstep cap with plan size so large nights never hit the 64-step default. */
export function shiftMaxSupersteps(fileCount: number): number {
  return Math.max(DEFAULT_MAX_SUPERSTEPS, fileCount + SUPERSTEP_HEADROOM);
}
export const REPORT_TOOL_NAME = "typedawn_report";

export interface ShiftTools {
  fileTool: ToolDefinition;
  reportTool: ToolDefinition;
}

export function fileStepId(slug: string): string {
  return `file:${slug}`;
}

/** Same plan in, same graph out: the resume refuses a changed graph. */
export function buildShiftWorkflow(plan: Plan): AgentWorkflow {
  return defineWorkflow({
    id: `typedawn-shift:${plan.night}`,
    name: `TypeDawn shift ${plan.night}`,
    steps: [
      inputStep(),
      ...plan.files.map((file) =>
        toolStep(fileStepId(file.slug), FILE_TOOL_NAME, { arguments: { slug: file.slug } }),
      ),
      toolStep("report", REPORT_TOOL_NAME, { arguments: { night: plan.night } }),
      outputStep("final", { inputFrom: "nodes.report.content" }),
    ],
  }).workflow;
}

/** The shift never asks a model anything; the registry only needs a provider to exist. */
export function createShiftRuntime(tools: ShiftTools): OmegaRuntime {
  const registry = new ToolRegistry();
  registry.register(tools.fileTool);
  registry.register(tools.reportTool);
  return new OmegaRuntime({ tools: registry, providers: new ProviderRegistry().register(echoModel()) });
}

export interface SavedCheckpoint {
  planHash: string;
  workflowRunId: string;
  savedAt: string;
  checkpoint: AgentWorkflowCheckpoint;
}

export function isSavedCheckpoint(value: unknown): value is SavedCheckpoint {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  const checkpoint = record["checkpoint"];
  return (
    typeof record["planHash"] === "string" &&
    typeof record["workflowRunId"] === "string" &&
    typeof record["savedAt"] === "string" &&
    typeof checkpoint === "object" &&
    checkpoint !== null &&
    Array.isArray((checkpoint as Record<string, unknown>)["completedNodeIds"])
  );
}

/** The last renamed checkpoint, or undefined. A torn `checkpoint.json.tmp` is never read. */
export function readSavedCheckpoint(paths: RunPaths): SavedCheckpoint | undefined {
  if (!existsSync(paths.checkpoint)) {
    return undefined;
  }
  const value: unknown = JSON.parse(readFileSync(paths.checkpoint, "utf8"));
  if (!isSavedCheckpoint(value)) {
    throw new Error(`File ${paths.checkpoint} is not a saved checkpoint`);
  }
  return value;
}

function appendLineSynced(path: string, line: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, "a");
  try {
    writeSync(fd, `${line}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export interface CheckpointSaverOptions {
  now?: () => Date;
}

/**
 * The runner awaits `onEvent`, so the checkpoint is on disk (temp file, fsync, rename) before the next
 * file starts. A throw here stops the shift.
 */
export function createCheckpointSaver(
  paths: RunPaths,
  planHash: string,
  options: CheckpointSaverOptions = {},
): (event: AgentWorkflowStreamEvent) => void {
  const now = options.now ?? (() => new Date());
  return (event) => {
    if (event.kind !== "workflow.checkpointed" || event.checkpoint === undefined) {
      return;
    }
    const checkpoint = event.checkpoint;
    const saved: SavedCheckpoint = {
      planHash,
      workflowRunId: event.workflowRunId,
      savedAt: now().toISOString(),
      checkpoint,
    };
    mkdirSync(paths.nightDir, { recursive: true });
    writeJsonAtomic(paths.checkpoint, saved);
    appendLineSynced(
      paths.checkpointLog,
      JSON.stringify({
        savedAt: saved.savedAt,
        phase: checkpoint.phase,
        superstep: checkpoint.superstep,
        completed: checkpoint.completedNodeIds,
        next: checkpoint.nextNodeIds,
      }),
    );
  };
}

/**
 * A file tool journal makes a started-but-unfinished tool step re-run on resume when the tool is
 * annotated idempotent (no OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT warning). Without `idempotent: true`
 * Omega 1.5.0 refuses the resume ("external effect is indeterminate"). Without a journal it re-runs
 * but warns.
 */
export interface ShiftRunnerOptions {
  maxSupersteps?: number;
}

export function createShiftRunner(
  runtime: OmegaRuntime,
  onEvent: (event: AgentWorkflowStreamEvent) => void,
  paths: RunPaths,
  night: string,
  options: ShiftRunnerOptions = {},
): AgentWorkflowRunner {
  const journal = { store: new FileOmegaDurableTaskJournalStore(paths.toolJournal), runId: `typedawn-shift:${night}` };
  return new AgentWorkflowRunner({
    runtime,
    onEvent,
    journal,
    ...(options.maxSupersteps === undefined ? {} : { maxSupersteps: options.maxSupersteps }),
  });
}
