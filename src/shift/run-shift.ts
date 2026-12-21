import type { AgentWorkflowRunOutput, AgentWorkflowStreamEvent, ToolDefinition } from "@future-agi/omega-core";
import type { Ledger, ShiftStatus } from "../ledger.ts";
import type { RunPaths } from "../paths.ts";
import type { Plan } from "../plan.ts";
import { endOfNight, readLedger } from "../ledger.ts";
import {
  buildShiftWorkflow,
  createCheckpointSaver,
  createShiftRunner,
  createShiftRuntime,
  readSavedCheckpoint,
  shiftMaxSupersteps,
} from "./workflow.ts";

export interface RunShiftOptions {
  plan: Plan;
  paths: RunPaths;
  ledger: Ledger;
  fileTool: ToolDefinition;
  reportTool: ToolDefinition;
  /** Replaces the checkpoint saver (tests use a throwing one). */
  saver?: (event: AgentWorkflowStreamEvent) => void;
  /** True once this run met an expired provider sign-in. */
  signedOut?: () => boolean;
  /** Override Omega's superstep cap (default: scales with plan size via `shiftMaxSupersteps`). */
  maxSupersteps?: number;
}

export interface RunShiftResult {
  mode: "started" | "resumed" | "already-finished";
  status: ShiftStatus | null;
  detail?: string;
}

const STATUSES: readonly string[] = ["done", "capped", "failed", "provider-down", "signed-out"];

function reportedStatus(output: unknown): ShiftStatus {
  const status = typeof output === "object" && output !== null ? (output as Record<string, unknown>)["status"] : undefined;
  return typeof status === "string" && STATUSES.includes(status) ? (status as ShiftStatus) : "failed";
}

/** Extracts a concise, real failure reason from a non-succeeded Omega workflow output. */
export function failureDetail(output: AgentWorkflowRunOutput): string {
  if (output.stopReason?.message) {
    return output.stopReason.message;
  }
  const failedStep = [...output.steps].reverse().find((step) => step.status === "failed" && step.error !== undefined);
  if (failedStep?.error !== undefined) {
    return `step ${failedStep.nodeId}: ${failedStep.error}`;
  }
  if (output.statusReason !== undefined && output.statusReason !== "") {
    return output.statusReason;
  }
  if (typeof output.output === "string" && output.output.trim() !== "") {
    return output.output.trim().slice(0, 300);
  }
  if (typeof output.output === "object" && output.output !== null && !Array.isArray(output.output)) {
    const err = (output.output as Record<string, unknown>)["error"];
    if (typeof err === "string" && err.trim() !== "") {
      return err.trim().slice(0, 300);
    }
  }
  return `workflow ended with status ${output.status}`;
}

const FILE_PREFIX = "file:";

function slugs(nodeIds: readonly string[]): string[] {
  return nodeIds.filter((id) => id.startsWith(FILE_PREFIX)).map((id) => id.slice(FILE_PREFIX.length));
}

export async function runShift(options: RunShiftOptions): Promise<RunShiftResult> {
  const { plan, paths, ledger } = options;
  const finished = endOfNight(readLedger(paths.ledger).events);
  const saved = readSavedCheckpoint(paths);
  // The file step may write `shift_finished` (capped, provider-down) before the report runs; a kill in between
  // must still resume into the report, so only a finished checkpoint (or none) means the night is over.
  if (finished !== undefined && finished.type === "shift_finished" && (saved === undefined || saved.checkpoint.phase === "finished")) {
    return { mode: "already-finished", status: finished.status };
  }
  if (saved !== undefined && saved.planHash !== plan.planHash) {
    throw new Error(
      `Checkpoint ${paths.checkpoint} belongs to plan ${saved.planHash}, not ${plan.planHash}; refusing to resume`,
    );
  }
  const runtime = createShiftRuntime({ fileTool: options.fileTool, reportTool: options.reportTool });
  const onEvent = options.saver ?? createCheckpointSaver(paths, plan.planHash);
  const maxSupersteps = options.maxSupersteps ?? shiftMaxSupersteps(plan.files.length);
  const runner = createShiftRunner(runtime, onEvent, paths, plan.night, { maxSupersteps });
  const workflow = buildShiftWorkflow(plan);
  let output;
  if (saved === undefined) {
    output = await runner.run(workflow, { input: { night: plan.night } });
  } else {
    const checkpoint = saved.checkpoint;
    const redo = slugs(checkpoint.nextNodeIds)[0] ?? null;
    ledger.append({
      type: "resumed",
      ...(redo === null ? {} : { file: redo }),
      fromCheckpoint: checkpoint.superstep,
      completed: slugs(checkpoint.completedNodeIds),
      redo,
    });
    output = await runner.resume(
      workflow,
      { input: checkpoint.state.input as never },
      { checkpoint },
    );
  }
  // A status the file step already wrote (capped, provider-down) stands; the report step still ran.
  const early = endOfNight(readLedger(paths.ledger).events);
  if (early !== undefined) {
    return { mode: saved === undefined ? "started" : "resumed", status: early.status };
  }
  // The provider sign-in expired during this run: `signed-out` is already in the ledger and the file stays not done.
  if (output.status !== "succeeded" && options.signedOut?.() === true) {
    return { mode: saved === undefined ? "started" : "resumed", status: "signed-out" };
  }
  const status = output.status === "succeeded" ? reportedStatus(output.output) : "failed";
  const detail = status === "failed" ? failureDetail(output) : undefined;
  ledger.append({ type: "shift_finished", status, ...(detail === undefined ? {} : { detail }) });
  return { mode: saved === undefined ? "started" : "resumed", status, ...(detail === undefined ? {} : { detail }) };
}
