import {
  DurableRunController,
  DurableRunDueTaskScheduler,
  OmegaRuntime,
  ProviderRegistry,
  SqliteDurableRunStore,
  echoModel,
  runDueOmegaDurableTaskSchedules,
  type AgentSpec,
  type OmegaDurableTaskDueRunReceipt,
  type OmegaDurableTaskSchedule,
} from "@future-agi/omega-core";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeJsonAtomic } from "./atomic.ts";
import type { ShiftConfig } from "./config.ts";
import type { ShiftStatus } from "./ledger.ts";
import { acquireLock, type LockOptions } from "./lock.ts";
import { nightId, runsPaths } from "./paths.ts";
import { isObject } from "./validate.ts";

export const SCHEDULE_ID = "typedawn-shift";
/** Above the longest shift (10 h by the plan, plus room): a run `running` for this long belongs to a dead tick. */
export const RUN_STALE_AFTER_MS = 12 * 3_600_000;
const DAY_MS = 86_400_000;

/** The run is a marker: the echo model never answers anything; the shift is TypeDawn's own code. */
const SHIFT_AGENT: AgentSpec = {
  id: SCHEDULE_ID,
  name: "TypeDawn shift",
  instructions: "Marker run for the nightly shift. The shift never asks a model to decide anything.",
  model: echoModel().id,
};

function atLocal(date: Date, startAt: string): Date {
  const [hours, minutes] = startAt.split(":").map(Number);
  const result = new Date(date);
  result.setHours(hours ?? 0, minutes ?? 0, 0, 0);
  return result;
}

function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

/** The latest local `startAt` at or before `now`. */
export function latestStart(now: Date, startAt: string): Date {
  const today = atLocal(now, startAt);
  return today.getTime() <= now.getTime() ? today : atLocal(addDays(now, -1), startAt);
}

/** The local `startAt` closest to a due time, so a daylight-saving change does not drag the schedule along. */
export function nearestStart(at: Date, startAt: string): Date {
  const candidates = [-1, 0, 1].map((offset) => atLocal(addDays(at, offset), startAt));
  return candidates.reduce(
    (best, candidate) => (Math.abs(candidate.getTime() - at.getTime()) < Math.abs(best.getTime() - at.getTime()) ? candidate : best),
    candidates[0]!,
  );
}

function isSchedule(value: unknown): value is OmegaDurableTaskSchedule {
  return isObject(value) && typeof value["scheduleId"] === "string" && typeof value["taskId"] === "string" && typeof value["cadence"] === "string";
}

/**
 * Reads `schedule.json`, writing the first one when it is missing: daily, with `lastRunAt` at the latest start
 * time already past, so the first shift is the next `startAt`, not an immediate catch-up.
 */
export function loadSchedule(path: string, config: Pick<ShiftConfig, "startAt">, now: Date): OmegaDurableTaskSchedule {
  if (!existsSync(path)) {
    const created: OmegaDurableTaskSchedule = {
      scheduleId: SCHEDULE_ID,
      taskId: SCHEDULE_ID,
      cadence: "daily",
      lastRunAt: latestStart(now, config.startAt).toISOString(),
    };
    mkdirSync(dirname(path), { recursive: true });
    writeJsonAtomic(path, created);
    return created;
  }
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isSchedule(value)) {
    throw new Error(`File ${path} is not a schedule (needs scheduleId, taskId and cadence)`);
  }
  return value;
}

/** Queues tonight's run if the schedule is due. The epoch key makes a second call in the same night queue nothing. */
export async function queueTonight(
  controller: DurableRunController,
  schedule: OmegaDurableTaskSchedule,
  now: Date,
): Promise<OmegaDurableTaskDueRunReceipt> {
  const queue = new DurableRunDueTaskScheduler({
    controller,
    maxAttempts: 1,
    resolveRun: (plan) => ({
      agent: SHIFT_AGENT,
      input: { input: `Run the TypeDawn shift for ${nightId(new Date(plan.dueState.nextRunAt ?? now))}.` },
    }),
  });
  return runDueOmegaDurableTaskSchedules({ schedules: [schedule], queue, now: now.toISOString() });
}

export type TickOutcome =
  | { kind: "locked" }
  | { kind: "idle"; queued: number }
  | { kind: "ran"; night: string; runId: string; status: ShiftStatus }
  | { kind: "failed"; night: string; runId: string; error: string };

export interface TickOptions {
  config: ShiftConfig;
  root: string;
  now: Date;
  /** Runs the shift for one night; `runNight` in production. */
  runNight: (night: string, runId: string) => Promise<{ status: ShiftStatus }>;
  log?: (line: string) => void;
  lock?: LockOptions;
}

/** One cron firing: queue tonight's shift if due, claim a queued run, run it, record the outcome. */
export async function tick(options: TickOptions): Promise<TickOutcome> {
  const { config, now } = options;
  const paths = runsPaths(options.root, config.runsDir);
  const log = (line: string) => {
    mkdirSync(paths.runs, { recursive: true });
    appendFileSync(paths.tickLog, `${new Date().toISOString()} ${line}\n`);
    options.log?.(line);
  };
  const lock = acquireLock(paths.tickLock, options.lock);
  if (lock === null) {
    log("tick: another tick holds the lock; exiting");
    return { kind: "locked" };
  }
  try {
    if (lock.takenOver) {
      log("tick: took over a stale lock (its holder was dead)");
    }
    const schedule = loadSchedule(paths.schedule, config, now);
    mkdirSync(dirname(paths.omegaStore), { recursive: true });
    const store = await SqliteDurableRunStore.open(paths.omegaStore);
    try {
      const runtime = new OmegaRuntime({ providers: new ProviderRegistry().register(echoModel()) });
      const controller = new DurableRunController({ runtime, store });
      const receipt = await queueTonight(controller, schedule, now);
      if (receipt.counts.queued > 0) {
        log(`tick: queued ${receipt.counts.queued} run(s) (${receipt.records.map((record) => record.nextEpochId).join(", ")})`);
      }
      const record = await controller.claimNext({ recoverStaleAfterMs: RUN_STALE_AFTER_MS });
      if (record === undefined) {
        return { kind: "idle", queued: receipt.counts.queued };
      }
      const dueState = record.metadata?.["durableTaskScheduleDueState"];
      const dueAt = isObject(dueState) && typeof dueState["nextRunAt"] === "string" ? dueState["nextRunAt"] : undefined;
      const night = nightId(new Date(dueAt ?? now));
      log(`tick: running the shift for ${night} (run ${record.id})`);
      let outcome: TickOutcome;
      try {
        const result = await options.runNight(night, record.id);
        if (result.status === "failed") {
          await controller.fail(record.id, "the shift finished with status failed");
          outcome = { kind: "failed", night, runId: record.id, error: "the shift finished with status failed" };
        } else {
          // The shift is TypeDawn's own code, so the run's output is only a marker the store can hold.
          const output = {
            id: record.id,
            agentId: SCHEDULE_ID,
            sessionId: record.sessionId,
            traceId: record.traceId,
            content: `shift ${night} ${result.status}`,
            messages: [],
            toolResults: [],
            learningItems: [],
            memoriesWritten: [],
          };
          await controller.complete(record.id, output as unknown as Parameters<DurableRunController["complete"]>[1]);
          outcome = { kind: "ran", night, runId: record.id, status: result.status };
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await controller.fail(record.id, message);
        outcome = { kind: "failed", night, runId: record.id, error: message };
      }
      // Moved forward after a failed night too: a failed night is rerun by hand with `shift`, not requeued.
      if (dueAt !== undefined) {
        const next = nearestStart(new Date(dueAt), config.startAt).toISOString();
        if (next > (schedule.lastRunAt ?? "")) {
          writeJsonAtomic(paths.schedule, { ...schedule, lastRunAt: next });
        }
      }
      log(outcome.kind === "ran" ? `tick: shift ${night} finished ${outcome.status}` : `tick: shift ${night} failed: ${outcome.kind === "failed" ? outcome.error : ""}`);
      return outcome;
    } finally {
      store.close();
    }
  } finally {
    lock.release();
  }
}
