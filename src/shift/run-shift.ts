import type { AgentWorkflowStreamEvent, ToolDefinition } from "@future-agi/omega-core";
import type { Ledger, ShiftStatus } from "../ledger.ts";
import type { RunPaths } from "../paths.ts";
import type { Plan } from "../plan.ts";
import { readLedger } from "../ledger.ts";
import {
  buildShiftWorkflow,
  createCheckpointSaver,
  createShiftRunner,
  createShiftRuntime,
  readSavedCheckpoint,
} from "./workflow.ts";

export interface RunShiftOptions {
  plan: Plan;
  paths: RunPaths;
  ledger: Ledger;
  fileTool: ToolDefinition;
  reportTool: ToolDefinition;
  /** Replaces the checkpoint saver (tests use a throwing one). */
  saver?: (event: AgentWorkflowStreamEvent) => void;
}

export interface RunShiftResult {
  mode: "started" | "resumed" | "already-finished";
  status: ShiftStatus | null;
}

const STATUSES: readonly string[] = ["done", "capped", "failed", "provider-down"];

function reportedStatus(output: unknown): ShiftStatus {
  const status = typeof output === "object" && output !== null ? (output as Record<string, unknown>)["status"] : undefined;
  return typeof status === "string" && STATUSES.includes(status) ? (status as ShiftStatus) : "failed";
}

const FILE_PREFIX = "file:";

function slugs(nodeIds: readonly string[]): string[] {
  return nodeIds.filter((id) => id.startsWith(FILE_PREFIX)).map((id) => id.slice(FILE_PREFIX.length));
}

export async function runShift(options: RunShiftOptions): Promise<RunShiftResult> {
  const { plan, paths, ledger } = options;
  const finished = readLedger(paths.ledger).events.find((event) => event.type === "shift_finished");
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
  const runner = createShiftRunner(runtime, onEvent, paths, plan.night);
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
  const early = readLedger(paths.ledger).events.find((event) => event.type === "shift_finished");
  if (early !== undefined && early.type === "shift_finished") {
    return { mode: saved === undefined ? "started" : "resumed", status: early.status };
  }
  const status = output.status === "succeeded" ? reportedStatus(output.output) : "failed";
  ledger.append({ type: "shift_finished", status });
  return { mode: saved === undefined ? "started" : "resumed", status };
}
