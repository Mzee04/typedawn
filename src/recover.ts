import {
  FileAgentMailboxStore,
  FileOmegaWorkerRecoverySessionStore,
  FileSubagentSessionStore,
  SubagentSupervisor,
  applyOmegaWorkerRecoveryPlan,
  createOmegaWorkerRecoveryPlanFromSessions,
  omegaWorkerRecoveryExecutionToJson,
  omegaWorkerRecoveryPlanToJson,
  parseOmegaWorkerRecoveryExecution,
  parseOmegaWorkerRecoveryPlan,
  type OmegaWorkerRecoveryExecution,
  type OmegaWorkerRecoveryPlan,
} from "@future-agi/omega-core";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { writeJsonAtomic } from "./atomic.ts";
import type { Exec } from "./exec.ts";
import { loadInteractiveSessions } from "./handoff/sessions.ts";
import type { Ledger } from "./ledger.ts";
import { fileSlug, type RunPaths } from "./paths.ts";

/** The `omega` bin of the `@future-agi/omega@1.5.0` dev dependency. */
export const OMEGA_BIN = resolve(import.meta.dirname, "..", "node_modules", "@future-agi", "omega", "omega-launch.cjs");

export interface RecoverOptions {
  paths: RunPaths;
  ledger: Ledger;
  supervisorId: string;
  staleAfterMs: number;
  /** Recovery's "now": passed in, never waited for. */
  now: Date;
  /** Present: plan and apply through the `omega` CLI. Absent: the library functions. */
  cli?: { exec: Exec; omegaBin?: string };
}

export interface RecoverResult {
  mode: "cli" | "library";
  swept: number;
  plan: OmegaWorkerRecoveryPlan;
  execution: OmegaWorkerRecoveryExecution;
}

export function transitionStorePath(paths: RunPaths): string {
  return join(paths.recoveryDir, "session-transitions.json");
}

async function sweep(options: RecoverOptions): Promise<number> {
  const supervisor = new SubagentSupervisor({
    store: new FileSubagentSessionStore(options.paths.subagentSessions),
    supervisorId: options.supervisorId,
  });
  try {
    return (await supervisor.sweepStaleSessions("typedawn restart")).length;
  } finally {
    supervisor.dispose();
  }
}

async function runOmega(cli: NonNullable<RecoverOptions["cli"]>, args: string[]): Promise<void> {
  const result = await cli.exec(process.execPath, [cli.omegaBin ?? OMEGA_BIN, ...args]);
  if (result.exitCode !== 0) {
    throw new Error(`omega ${args.slice(0, 2).join(" ")} exited ${String(result.exitCode)}: ${result.stdout}${result.stderr}`);
  }
}

/** Step 2: a plan from the saved sessions. Changes nothing but the plan file. */
export async function planRecovery(options: RecoverOptions): Promise<{ plan: OmegaWorkerRecoveryPlan; mode: "cli" | "library" }> {
  const { paths } = options;
  mkdirSync(paths.recoveryDir, { recursive: true });
  const at = options.now.toISOString();
  if (options.cli !== undefined) {
    await runOmega(options.cli, [
      "workers", "recovery-plan",
      "--sessions", paths.delegatedWork,
      "--mailbox-store", paths.mailbox,
      "--session-store", transitionStorePath(paths),
      "--at", at,
      "--stale-after-ms", String(options.staleAfterMs),
      "--out", paths.recoveryPlan,
      "--check", "--json",
    ]);
    return { plan: parseOmegaWorkerRecoveryPlan(JSON.parse(readFileSync(paths.recoveryPlan, "utf8"))), mode: "cli" };
  }
  const sessions = await loadInteractiveSessions(paths.delegatedWork);
  const plan = createOmegaWorkerRecoveryPlanFromSessions(sessions, { at, staleAfterMs: options.staleAfterMs });
  writeJsonAtomic(paths.recoveryPlan, omegaWorkerRecoveryPlanToJson(plan));
  return { plan, mode: "library" };
}

/** Step 3: re-deliver each listed delivery once. A second apply re-delivers nothing. */
export async function applyRecovery(options: RecoverOptions): Promise<OmegaWorkerRecoveryExecution> {
  const { paths } = options;
  const at = options.now.toISOString();
  const target = options.cli === undefined || !existsSync(paths.recoveryExecution) ? paths.recoveryExecution : `${paths.recoveryExecution}.again`;
  if (options.cli !== undefined) {
    await runOmega(options.cli, [
      "workers", "apply-recovery",
      "--plan", paths.recoveryPlan,
      "--mailbox-store", paths.mailbox,
      "--session-store", transitionStorePath(paths),
      "--now", at,
      "--out", target,
      "--json",
    ]);
    return parseOmegaWorkerRecoveryExecution(JSON.parse(readFileSync(target, "utf8")));
  }
  const plan = parseOmegaWorkerRecoveryPlan(JSON.parse(readFileSync(paths.recoveryPlan, "utf8")));
  const mailbox = new FileAgentMailboxStore(paths.mailbox);
  const execution = await applyOmegaWorkerRecoveryPlan(plan, {
    mailbox,
    sessions: new FileOmegaWorkerRecoverySessionStore(transitionStorePath(paths)),
    now: at,
  });
  writeJsonAtomic(paths.recoveryExecution, omegaWorkerRecoveryExecutionToJson(execution));
  return execution;
}

/** Steps 1 to 3 of `recover`; the restarted converter claims the copy when the shift resumes. */
export async function recover(options: RecoverOptions): Promise<RecoverResult> {
  const { ledger } = options;
  const swept = await sweep(options);
  ledger.append({ type: "recovery", step: "sweep", detail: `swept ${swept} stale subagent session(s) of ${options.supervisorId}` });

  const { plan, mode } = await planRecovery(options);
  ledger.append({
    type: "recovery",
    step: "plan",
    detail: `${mode}: ${plan.recoveryStatus}; restart ${plan.restart.length}, resume ${plan.resume.length}, redeliver ${plan.redeliver.length}`,
  });

  const execution = await applyRecovery(options);
  ledger.append({
    type: "recovery",
    step: "apply",
    detail: `${mode}: redelivered ${execution.counts.redelivered}, already ${execution.counts.alreadyRedelivered}, missing ${execution.counts.missing}`,
  });
  for (const record of execution.redeliveries) {
    if (record.outcome !== "redelivered" || record.redeliveryId === undefined) {
      continue;
    }
    const original = await new FileAgentMailboxStore(options.paths.mailbox).getDelivery(record.deliveryId);
    ledger.append({
      type: "redelivered",
      ...(original?.threadId === undefined ? {} : { file: fileSlug(original.threadId) }),
      original: record.deliveryId,
      copy: record.redeliveryId,
      planFingerprint: plan.fingerprint,
    });
  }
  return { mode, swept, plan, execution };
}
