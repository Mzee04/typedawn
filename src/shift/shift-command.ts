import { tool, type ToolDefinition } from "@future-agi/omega-core";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { ShiftConfig } from "../config.ts";
import type { ConvertFn } from "../verifier/verdict.ts";
import { createFileWorkers, type FileWorkersOptions } from "../verifier/verdict.ts";
import { typedPath, type PreparedWorktree } from "../converter/worktree.ts";
import { checkSignedIn, SIGN_IN_FIX, SignedOutError } from "../converter/tirion.ts";
import { exec as realExec, type Exec } from "../exec.ts";
import { NightMailbox } from "../handoff/mailbox.ts";
import { loadInteractiveSessions } from "../handoff/sessions.ts";
import { endOfNight, Ledger, readLedger, type ShiftStatus } from "../ledger.ts";
import { usePlainStores } from "../plain-stores.ts";
import { acquireLock } from "../lock.ts";
import { nightPaths, type RunPaths } from "../paths.ts";
import { loadPlan, type Plan } from "../plan.ts";
import { recover, type RecoverResult } from "../recover.ts";
import { measureAccepted } from "../reporter/measure.ts";
import { writeMorningReport } from "../reporter/report.ts";
import { survey as realSurvey } from "../surveyor/survey.ts";
import { createHandoffFileTool, type FileContext } from "./file-step.ts";
import { createNightGuard, withEndOfNightRetry, type NightGuardOptions } from "./night-guard.ts";
import { runShift } from "./run-shift.ts";
import { FILE_TOOL_NAME, REPORT_TOOL_NAME } from "./workflow.ts";

export type ShiftPhase = "starting" | "survey" | "recover" | "shift" | "report";

export interface ShiftCommandOptions {
  config: ShiftConfig;
  /** The repo root: `runs/` (or `test/.tmp/dev-runs/` for a `dev-` night) lives under it. */
  root: string;
  night: string;
  /** Only used when the plan is not frozen yet. */
  maxFiles?: number | null;
  /** Swaps Tirion for a deterministic fake; everything else stays real. */
  fakeConverter?: boolean;
  /** The durable run that asked for this shift (`tick`), or `manual`. */
  runId?: string;
  exec?: Exec;
  /** The Exec for the omega CLI during recovery (default: the real one). */
  recoverExec?: Exec;
  now?: () => Date;
  workers?: Partial<FileWorkersOptions>;
  guard?: Partial<Pick<NightGuardOptions, "probe" | "sleep">>;
  survey?: typeof realSurvey;
  /** Asks whether the provider sign-in still works, before the first file (default: a cheap Tirion probe; not run with the fake converter). */
  signInCheck?: () => Promise<{ ok: boolean; detail: string }>;
  /** Hold the machine awake with `caffeinate` (default: on macOS only). */
  caffeinate?: boolean;
  /** Install SIGINT/SIGTERM handlers that write `killed` (default true). */
  signals?: boolean;
  exit?: (code: number) => never;
  log?: (line: string) => void;
}

export interface ShiftCommandResult {
  night: string;
  status: ShiftStatus;
  mode: "started" | "resumed" | "already-finished";
  surveyed: boolean;
  recovery: RecoverResult | null;
  caffeinate: "held" | "unavailable" | "off";
  paths: RunPaths;
  plan: Plan;
}

/** A deterministic stand-in for Tirion: it adds one unused, type-only alias and reports a zero-cost session. */
export function fakeConverter(config: Pick<ShiftConfig, "nightlySpendCapUsd">): (prepared: PreparedWorktree, context: FileContext) => ConvertFn {
  return (prepared, context) => async (input) => {
    // The kill test slows each file down so that it can be killed while one is in flight.
    const delayMs = Number(process.env["TYPEDAWN_FAKE_DELAY_MS"] ?? 0);
    if (delayMs > 0) {
      await new Promise((done) => setTimeout(done, delayMs));
    }
    appendFileSync(join(prepared.worktree, prepared.to), "\ntype TypeDawnFake = unknown;\n");
    const sessionId = `fake-${context.file.slug}`;
    context.ledger.append({
      type: "tirion_session",
      file: prepared.to,
      sessionId,
      attempt: input.attempt,
      resumed: input.sessionId !== null,
      subagentSessionId: `fake-subagent-${context.file.slug}`,
      exitStatus: 0,
    });
    context.ledger.append({
      type: "spend",
      file: prepared.to,
      sessionId,
      attempt: input.attempt,
      usd: 0,
      coveredUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      nightTotalUsd: 0,
      capUsd: config.nightlySpendCapUsd,
    });
    return {
      ok: true,
      sessionId,
      subagentSessionId: `fake-subagent-${context.file.slug}`,
      costUsd: 0,
      coveredUsd: 0,
      finalText: "typed by the fake converter",
      status: "completed",
    };
  };
}

interface Awake {
  state: "held" | "unavailable" | "off";
  stop(): void;
}

/** `caffeinate -i -s -w <own pid>`: no idle or system sleep while this process lives; it exits when we do. */
async function keepAwake(enabled: boolean): Promise<Awake> {
  if (!enabled) {
    return { state: "off", stop: () => undefined };
  }
  const child: ChildProcess = spawn("caffeinate", ["-i", "-s", "-w", String(process.pid)], { stdio: "ignore" });
  const state = await new Promise<"held" | "unavailable">((done) => {
    child.once("spawn", () => done("held"));
    child.once("error", () => done("unavailable"));
  });
  child.unref();
  return { state, stop: () => void child.kill() };
}

function createReportTool(night: string, paths: RunPaths, enter: () => void, measure: () => Promise<unknown> = async () => undefined): ToolDefinition {
  return tool({
    name: REPORT_TOOL_NAME,
    description: "Writes the morning report from the ledger.",
    inputSchema: { type: "object", properties: { night: { type: "string" } }, additionalProperties: true },
    annotations: { idempotent: true },
    execute: async () => {
      enter();
      await measure();
      const finished = endOfNight(readLedger(paths.ledger).events);
      const status: ShiftStatus = finished?.type === "shift_finished" ? finished.status : "done";
      writeMorningReport(night, paths, status);
      return { status };
    },
  });
}

/** The whole night: survey and freeze if needed, recover after an unclean stop, run or resume the SHIFT workflow. */
export async function runNight(options: ShiftCommandOptions): Promise<ShiftCommandResult> {
  const { config, night } = options;
  const log = options.log ?? (() => undefined);
  const now = options.now ?? (() => new Date());
  const exec = options.exec ?? realExec;
  usePlainStores();
  const paths = nightPaths(options.root, config.runsDir, night);
  const lock = acquireLock(join(paths.nightDir, "shift.lock"));
  if (lock === null) {
    throw new Error(`Night ${night} is already being worked by another shift (see ${join(paths.nightDir, "shift.lock")})`);
  }
  const state: { phase: ShiftPhase; file: string | undefined } = { phase: "starting", file: undefined };
  let awake: Awake | undefined;
  let signedOut: SignedOutError | undefined;
  const onSignal = (signal: NodeJS.Signals) => {
    // A fresh Ledger reads the file again, so its seq follows whatever the running one wrote.
    new Ledger(paths.ledger, night, { now }).append({
      type: "killed",
      signal,
      phase: state.phase,
      ...(state.file === undefined ? {} : { file: state.file }),
    });
    awake?.stop();
    (options.exit ?? ((code: number) => process.exit(code)))(signal === "SIGINT" ? 130 : 143);
  };
  const signals: NodeJS.Signals[] = options.signals === false ? [] : ["SIGINT", "SIGTERM"];
  for (const signal of signals) {
    process.on(signal, onSignal);
  }
  try {
    awake = await keepAwake(options.caffeinate ?? process.platform === "darwin");
    if (awake.state === "unavailable") {
      log("caffeinate is not available; the machine may sleep during the shift");
    }

    state.phase = "survey";
    const planExists = existsSync(paths.plan);
    if (!planExists) {
      await (options.survey ?? realSurvey)({
        config,
        night,
        exec,
        paths,
        now,
        ...(options.maxFiles === undefined ? {} : { maxFiles: options.maxFiles }),
      });
    } else if (options.maxFiles !== undefined && options.maxFiles !== null) {
      log(`plan ${paths.plan} is already frozen; --max-files is ignored`);
    }
    const plan = loadPlan(paths.plan);
    const ledger = new Ledger(paths.ledger, night, { now });
    const before = readLedger(paths.ledger).events;
    const unfinished = endOfNight(before) === undefined;
    if (!before.some((event) => event.type === "queued")) {
      ledger.append({ type: "queued", planHash: plan.planHash, files: plan.files.length, runId: options.runId ?? "manual" });
    }
    ledger.append({
      type: "shift_started",
      pid: process.pid,
      runId: options.runId ?? "manual",
      resumed: planExists,
      fakeConverter: options.fakeConverter === true,
      caffeinate: awake.state,
    });
    const startedSeq = readLedger(paths.ledger).events.length === 0 ? 0 : Math.max(...readLedger(paths.ledger).events.map((event) => event.seq));
    /** The sign-in expired: the in-flight file stays not done, the ledger and the report say so, the exit is non-zero. */
    const finishSignedOut = async (): Promise<ShiftCommandResult> => {
      if (!readLedger(paths.ledger).events.some((event) => event.type === "shift_finished" && event.status === "signed-out" && event.seq > startedSeq)) {
        ledger.append({ type: "shift_finished", status: "signed-out" });
      }
      log(`provider sign-in expired: ${signedOut?.detail ?? ""}. ${SIGN_IN_FIX}`);
      writeMorningReport(night, paths);
      return { night, status: "signed-out", mode: unfinished && planExists ? "resumed" : "started", surveyed: !planExists, recovery, caffeinate: awake?.state ?? "off", paths, plan };
    };

    let recovery: RecoverResult | null = null;
    if (unfinished && existsSync(paths.delegatedWork)) {
      state.phase = "recover";
      // This process holds the night's lock, so whoever worked before is gone: count its sessions as stale.
      const captured = (await loadInteractiveSessions(paths.delegatedWork))[0]?.capturedAt;
      const quietUntil = captured === undefined ? 0 : Date.parse(captured) + config.staleAfterMs + 1_000;
      recovery = await recover({
        paths,
        ledger,
        supervisorId: config.supervisorId,
        staleAfterMs: config.staleAfterMs,
        now: new Date(Math.max(now().getTime(), quietUntil)),
        cli: { exec: options.recoverExec ?? realExec },
      });
      log(`recovery ${recovery.plan.recoveryStatus} (${recovery.mode}): redelivered ${recovery.execution.counts.redelivered}`);
    }

    state.phase = "shift";
    // A cheap probe before the first file: an expired sign-in ends the night at once instead of parking every file.
    const signIn =
      options.signInCheck ??
      (options.fakeConverter === true ? undefined : () => checkSignedIn(config, options.root));
    if (unfinished && signIn !== undefined) {
      const answer = await signIn();
      if (!answer.ok) {
        signedOut = new SignedOutError(answer.detail);
        return finishSignedOut();
      }
    }
    const workers = createFileWorkers({
      exec,
      config,
      paths,
      now,
      ...(options.fakeConverter === true ? { convert: fakeConverter(config) } : {}),
      ...options.workers,
    });
    const guard = createNightGuard({ config, paths, plan, ledger, retryParked: workers.retryParked, now, ...options.guard });
    const fileTool = createHandoffFileTool({
      plan,
      ledger,
      mailbox: new NightMailbox(paths, night, { now }),
      work: workers.work,
      verify: workers.verify,
      guard,
    });
    const stopOnSignedOut = (tool: ToolDefinition): ToolDefinition => ({
      ...tool,
      execute: async (...args: Parameters<ToolDefinition["execute"]>) => {
        try {
          return await tool.execute(...args);
        } catch (error) {
          if (error instanceof SignedOutError) {
            signedOut = error;
            if (!readLedger(paths.ledger).events.some((event) => event.type === "shift_finished" && event.status === "signed-out" && event.seq > startedSeq)) {
              ledger.append({ type: "shift_finished", status: "signed-out" });
            }
          }
          throw error;
        }
      },
    });
    const trackedFileTool: ToolDefinition = stopOnSignedOut({
      ...fileTool,
      execute: async (...args: Parameters<ToolDefinition["execute"]>) => {
        const slug = (args[0] as { slug?: string } | undefined)?.slug;
        const file = plan.files.find((candidate) => candidate.slug === slug);
        state.phase = "shift";
        state.file = file === undefined ? slug : typedPath(file.path);
        try {
          return await fileTool.execute(...args);
        } finally {
          state.file = undefined;
        }
      },
    });
    const reportTool = stopOnSignedOut(withEndOfNightRetry(
      createReportTool(
        night,
        paths,
        () => {
          state.phase = "report";
        },
        () => measureAccepted({ exec, targetPath: config.targetPath, plan, ledger }),
      ),
      guard,
    ));
    if (trackedFileTool.name !== FILE_TOOL_NAME) {
      throw new Error(`Unexpected file tool name ${trackedFileTool.name}`);
    }
    let result: Awaited<ReturnType<typeof runShift>>;
    try {
      result = await runShift({ plan, paths, ledger, fileTool: trackedFileTool, reportTool, signedOut: () => signedOut !== undefined });
    } catch (error) {
      if (signedOut === undefined) {
        throw error;
      }
      result = { mode: "started", status: "signed-out" };
    }
    // A capped or failed night still gets a report that agrees with its final ledger line.
    if (result.mode !== "already-finished") {
      await measureAccepted({ exec, targetPath: config.targetPath, plan, ledger });
      writeMorningReport(night, paths);
    }
    if (result.status === "signed-out") {
      return finishSignedOut();
    }
    return {
      night,
      status: result.status ?? "failed",
      mode: result.mode,
      surveyed: !planExists,
      recovery,
      caffeinate: awake.state,
      paths,
      plan,
    };
  } finally {
    for (const signal of signals) {
      process.off(signal, onSignal);
    }
    awake?.stop();
    lock.release();
  }
}
