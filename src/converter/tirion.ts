import {
  createShellSubagentProfile,
  FileSubagentSessionStore,
  LocalSandbox,
  SubagentSupervisor,
} from "@future-agi/omega-core";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import type { ShiftConfig } from "../config.ts";
import type { Ledger, ParkReason } from "../ledger.ts";
import { quotaWaitSpans, readLedger } from "../ledger.ts";
import { realStepSleep, waitWallClock, watchHostSleep } from "../wall-clock.ts";
import { exec } from "../exec.ts";
import type { RunPaths } from "../paths.ts";
import { INSTRUCTION } from "./prompt.ts";
import { TRUST_ENV, writeNightSettings } from "./night-rules.ts";
import { fileAtCap, fileSpend, nightLimits, nightSpend as nightSpendOf, sessionCapUsd } from "../spend.ts";

export const MAX_PROVIDER_RETRIES = 5;
export const PROVIDER_BASE_WAIT_MS = 30_000;
export const QUOTA_MARGIN_MS = 120_000;
export const QUOTA_CAP_MS = 5 * 3_600_000;
const TIMEOUT_GRACE_MS = 30_000;

/**
 * Real values (from `tirion help`, `exit_classification` docs and the session-06 runs):
 * `outcome.status` is completed | incomplete | failed | cancelled | interrupted;
 * `exit_classification` is success | incomplete | failure | permission_fail | structured_output_invalid |
 * budget_cap | connection_lost | cancelled; `stop_reason` is e.g. `end_turn`.
 */
export type TirionResult =
  | {
      ok: true;
      sessionId: string;
      subagentSessionId: string;
      costUsd: number;
      coveredUsd: number;
      finalText: string;
      /** Tirion's own `outcome.status`: `completed`, or `incomplete` with the file changed. */
      status: string;
    }
  | {
      ok: false;
      reason: ParkReason;
      detail: string;
      sessionId: string | null;
      subagentSessionId: string | null;
      status: string | null;
    };

export interface TirionRunOptions {
  config: ShiftConfig;
  paths: RunPaths;
  ledger: Ledger;
  /** Ledger file key: the new `.ts` path. */
  file: string;
  worktree: string;
  attempt: number;
  /** The task text for stdin. */
  taskText: string;
  /** Resume this Tirion session (a retry). */
  sessionId?: string | null;
  /** One wait step (default 15 s of setTimeout); waits run in steps against the wall clock. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  confineShell?: "off" | "auto" | "required";
  extraWritablePaths?: string[];
  /** Added to the process timeout on top of Tirion's own `--timeout`. */
  graceMs?: number;
  /** Extra environment for the child (tests). */
  env?: Record<string, string>;
}

interface Parsed {
  sessionId: string | null;
  status: string | null;
  finalText: string;
  classification: string | null;
  stopReason: string | null;
  /** From `usage.turn`; null when the result has no turn usage. */
  usage: Usage | null;
  /** From `usage.session`, the running total for the session; null when absent. */
  sessionUsage: Usage | null;
}

interface Usage {
  costUsd: number;
  coveredUsd: number;
  inputTokens: number;
  outputTokens: number;
}

function toUsage(record: Record<string, unknown>): Usage | null {
  if (Object.keys(record).length === 0) {
    return null;
  }
  return {
    costUsd: num(record, "estimated_usd_micros") / 1e6,
    coveredUsd: num(record, "subscription_covered_usd_micros") / 1e6,
    inputTokens: num(record, "input_tokens"),
    outputTokens: num(record, "output_tokens"),
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function num(source: Record<string, unknown>, key: string): number {
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Reads Tirion's `result-json` object from stdout. Null when stdout holds no JSON object. */
export function parseResultJson(stdout: string): Parsed | null {
  const text = stdout.trim();
  const candidates = [text, text.split("\n").pop() ?? ""];
  for (const candidate of candidates) {
    try {
      const value: unknown = JSON.parse(candidate);
      if (typeof value !== "object" || value === null) {
        continue;
      }
      const root = asRecord(value);
      const usage = asRecord(root["usage"]);
      return {
        sessionId: str(root["session_id"]),
        status: str(asRecord(root["outcome"])["status"]),
        finalText: str(root["final_text"]) ?? "",
        classification: str(root["exit_classification"]),
        stopReason: str(root["stop_reason"]),
        usage: toUsage(asRecord(usage["turn"])),
        sessionUsage: toUsage(asRecord(usage["session"])),
      };
    } catch {
      continue;
    }
  }
  return null;
}

/** "1h 30m", "45m 10s", "2 hours": the delay a quota message names, in ms; null when none. */
export function parseResetDelay(stderr: string): number | null {
  const match = /quota exhausted; resets in ([^\n]*)/i.exec(stderr);
  if (match === null || match[1] === undefined) {
    return null;
  }
  const units: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };
  let total = 0;
  let found = false;
  for (const part of match[1].matchAll(/(\d+(?:\.\d+)?)\s*(d|h|m|s)/gi)) {
    total += Number(part[1]) * (units[(part[2] ?? "").toLowerCase()] ?? 0);
    found = true;
  }
  return found ? Math.round(total) : null;
}

function tail(text: string, lines = 8): string {
  return text.trim().split("\n").slice(-lines).join("\n");
}

const LABEL = /^\s*(warning|error|next|hint|note|info)\b\s*[:(]/i;

/**
 * What to keep of Tirion's stderr in a park: its `warning:` blocks (a long `Read(**)` notice came first
 * and buried the real error) are dropped; `error:` and `next:` lines are kept, then the last lines.
 */
export function errorDetail(stderr: string, lastLines = 4, maxChars = 1500): string {
  const lines = stderr.replace(/\r/g, "").split("\n");
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const label = LABEL.exec(line)?.[1]?.toLowerCase();
    if (label !== undefined) {
      skipping = label === "warning";
    } else if (line.trim() === "") {
      skipping = false;
    }
    if (!skipping && line.trim() !== "") {
      kept.push(line.trimEnd());
    }
  }
  const important = kept.filter((line) => /^\s*(error|next)\b\s*[:(]/i.test(line));
  const picked = [...important, ...kept.slice(-lastLines).filter((line) => !important.includes(line))];
  return picked.join("\n").slice(0, maxChars);
}

function nightSpend(paths: RunPaths): number {
  return nightSpendOf(readLedger(paths.ledger).events).estimatedUsd;
}

/**
 * Tirion stops a run at its `session_cost_cap_usd` with `exit_classification: budget_cap` (named in Tirion's
 * exit classification list; a live run could not be made here, so the stderr wording is matched too).
 */
export function isBudgetCapStop(parsed: Parsed | null, stderr: string): boolean {
  return parsed?.classification === "budget_cap" || /session cost cap|cost cap (reached|exceeded)|spending cap|budget cap/i.test(stderr);
}

/** Every attempt's usage is logged, failed and parked ones too, or the nightly cap undercounts. Once per `(sessionId, attempt)`. */
function recordSpend(
  options: Pick<TirionRunOptions, "config" | "paths" | "ledger" | "file">,
  sessionId: string,
  attempt: number,
  parsed: Parsed | null,
): Usage | null {
  const { config, paths, ledger, file } = options;
  if (hasSpend(paths, sessionId, attempt)) {
    return null;
  }
  const spend = attemptSpend(paths, sessionId, parsed);
  if (spend !== null) {
    ledger.append({
      type: "spend",
      file,
      sessionId,
      attempt,
      usd: spend.costUsd,
      coveredUsd: spend.coveredUsd,
      inputTokens: spend.inputTokens,
      outputTokens: spend.outputTokens,
      nightTotalUsd: nightSpend(paths) + spend.costUsd,
      capUsd: config.nightlySpendCapUsd,
    });
  }
  return spend;
}

/** What the ledger already holds for one Tirion session (every attempt's spend). */
function sessionSpent(paths: RunPaths, sessionId: string): Usage {
  const total: Usage = { costUsd: 0, coveredUsd: 0, inputTokens: 0, outputTokens: 0 };
  for (const event of readLedger(paths.ledger).events) {
    if (event.type === "spend" && event.sessionId === sessionId) {
      total.costUsd += event.usd;
      total.coveredUsd += event.coveredUsd;
      total.inputTokens += event.inputTokens;
      total.outputTokens += event.outputTokens;
    }
  }
  return total;
}

/** The attempt's spend: `usage.turn`, else `usage.session` minus what the ledger holds (never below zero). */
function attemptSpend(paths: RunPaths, sessionId: string, parsed: Parsed | null): Usage | null {
  if (parsed?.usage != null) {
    return parsed.usage;
  }
  const session = parsed?.sessionUsage;
  if (session == null) {
    return null;
  }
  const held = sessionSpent(paths, sessionId);
  return {
    costUsd: Math.max(0, session.costUsd - held.costUsd),
    coveredUsd: Math.max(0, session.coveredUsd - held.coveredUsd),
    inputTokens: Math.max(0, session.inputTokens - held.inputTokens),
    outputTokens: Math.max(0, session.outputTokens - held.outputTokens),
  };
}

function quotaWaited(paths: RunPaths): number {
  return quotaWaitSpans(readLedger(paths.ledger).events).reduce((sum, span) => sum + span.waitMs, 0);
}

/** True when the typed file differs from the rename commit (HEAD): Tirion did change it. */
async function fileChanged(worktree: string, file: string): Promise<boolean> {
  const result = await exec("git", ["status", "--porcelain", "--", file], { cwd: worktree });
  return result.exitCode === 0 && result.stdout.trim() !== "";
}

function hasSpend(paths: RunPaths, sessionId: string, attempt: number): boolean {
  return readLedger(paths.ledger).events.some(
    (event) => event.type === "spend" && event.sessionId === sessionId && event.attempt === attempt,
  );
}

/** Tirion's provider login is found through the user name; without USER and LOGNAME it says "This Claude plan is unavailable". */
export function loginEnv(): Record<string, string> {
  const user = process.env["USER"] ?? process.env["LOGNAME"] ?? userInfo().username;
  return { USER: user, LOGNAME: user };
}

const SIGNED_OUT = /isn't signed in|not signed in|OAuth session expired|claude auth login/i;

const PERMISSION_TEXT = /non-interactive prompt requested permission/i;

/**
 * A fail-on-ask stop: Tirion asked for permission for a tool call (a shell read the night rules do not
 * allow, e.g. through the symlinked `node_modules`). Matches the error text or the `permission_fail`
 * classification. `target` is the text after "requested permission" (the line that names the problem),
 * cut to 300 characters; a line that mentions `.env` is replaced, never stored.
 */
export function permissionRefusal(parsed: Parsed | null, stderr: string, stdout = ""): { tool: string; target: string } | null {
  const text = `${stderr}\n${stdout}`;
  if (!PERMISSION_TEXT.test(text) && parsed?.classification !== "permission_fail") {
    return null;
  }
  const line = text.split("\n").find((candidate) => PERMISSION_TEXT.test(candidate)) ?? text.split("\n").find((candidate) => /permission/i.test(candidate)) ?? "";
  const after = line.replace(/^.*?requested permission\s*(for|to)?\s*:?\s*/i, "").replace(/^\s*error:\s*/i, "").trim();
  const tool = /\b(Bash|shell|Read|Edit|Write|WebFetch|WebSearch|Net\w*)\b/i.exec(line)?.[1]?.toLowerCase() ?? "unknown";
  const target = /(^|[/\s'"=])\.env\b/.test(after) ? "[redacted: mentions .env]" : after === "" ? "unknown" : after.slice(0, 300);
  return { tool: tool === "bash" ? "shell" : tool, target };
}

/** True when Tirion's output says the provider sign-in is gone: waiting does not help, a person must sign in. */
export function isSignedOut(text: string): boolean {
  return SIGNED_OUT.test(text);
}

/** Thrown by `runTirion` when the sign-in expired: the file is not parked, the shift stops. */
export class SignedOutError extends Error {
  readonly detail: string;
  constructor(detail: string) {
    super(`The provider sign-in expired: ${detail}`);
    this.name = "SignedOutError";
    this.detail = detail;
  }
}

export const SIGN_IN_FIX = "Sign in again with `claude auth login`, then run the same night again: `node src/cli.ts shift --night <id>`.";

/** One cheap question on a fresh session before the first file; `ok:false` means the sign-in is gone. */
export async function checkSignedIn(config: ShiftConfig, cwd: string, run: typeof exec = exec): Promise<{ ok: boolean; detail: string }> {
  const home = process.env["HOME"] ?? homedir();
  const result = await run(
    config.tirionBin,
    ["-C", cwd, "--prompt", PROBE_PROMPT, "--access", "manual", "--prompt-permission-mode", "fail-on-ask", "--deny-tool", "*", "--timeout", "60", "--format", "result-json"],
    { cwd, timeoutMs: 120_000, env: { ...TRUST_ENV, HOME: home, ...loginEnv() } },
  );
  const text = `${result.stderr}\n${result.stdout}`;
  if (isSignedOut(text)) {
    return { ok: false, detail: errorDetail(result.stderr) || text.trim().slice(0, 300) };
  }
  return { ok: true, detail: "signed in" };
}

/**
 * Runs Tirion for one attempt under an Omega supervisor and handles provider drops and quota stops
 * by resuming the same session. Everything else ends as a park reason.
 */
export async function runTirion(options: TirionRunOptions): Promise<TirionResult> {
  const { config, paths, ledger, file, attempt } = options;
  const sleep = options.sleep ?? realStepSleep;
  const now = options.now ?? (() => new Date());
  /** Waits `plannedMs` of wall-clock time; a gap that shows the host slept is ledgered. */
  const wallWait = async (plannedMs: number, during: "quota_wait" | "provider_retry") => {
    const wait = await waitWallClock(plannedMs, { sleep, now });
    for (const gap of wait.hostSleeps) {
      ledger.append({ type: "host_slept", file, from: gap.from, to: gap.to, gapMs: gap.overMs, during });
    }
    return wait;
  };
  const timeoutSecs = Math.ceil(config.fileTimeoutMs / 1000);
  const home = process.env["HOME"] ?? homedir();
  const sandbox = new LocalSandbox({
    mode: "local",
    root: options.worktree,
    inheritEnv: false,
    // "auto" confinement makes Tirion fail with "This Claude plan is unavailable" (provider login is
    // blocked), even with ~/.tirion and ~/.claude writable; "off" works, so it is the default.
    confineShell: options.confineShell ?? "off",
    extraWritablePaths: options.extraWritablePaths ?? [join(home, ".tirion"), join(home, ".claude")],
    env: { PATH: `${config.targetNodeBin}:${process.env["PATH"] ?? ""}`, HOME: home, ...loginEnv() },
  });
  const supervisor = new SubagentSupervisor({
    store: new FileSubagentSessionStore(paths.subagentSessions),
    supervisorId: config.supervisorId,
  });
  let sessionId = options.sessionId ?? null;
  let providerRetries = 0;
  let sleepTimeoutRetries = 0;
  try {
    for (;;) {
      const resumed = sessionId !== null;
      // The cap is recomputed for every launch: a retry or resume of the same session counts what the session
      // has already cost against the same per-file cap, and the night's remainder only shrinks.
      const seen = readLedger(paths.ledger).events;
      // Tirion does not enforce the dollar cap on a subscription provider, so the file's own total is checked here.
      if (fileAtCap(seen, config, file)) {
        return {
          ok: false,
          reason: "spend-cap",
          detail: `${file} has cost $${fileSpend(seen, file).toFixed(4)}, at its per-file cap of $${config.perFileCapUsd}; no further attempt`,
          sessionId,
          subagentSessionId: null,
          status: null,
        };
      }
      const room = sessionCapUsd(seen, config, sessionId);
      if (room.roomUsd <= 0) {
        return {
          ok: false,
          reason: "spend-cap",
          detail: `no room left for this session: it has cost $${room.spentUsd.toFixed(4)} against a cap of $${room.capUsd.toFixed(4)}`,
          sessionId,
          subagentSessionId: null,
          status: null,
        };
      }
      const limits = nightLimits(readLedger(paths.ledger).events, config, sessionId);
      writeNightSettings(options.worktree, file, config.typecheckCommands, limits);
      const profile = createShellSubagentProfile({
        id: `tirion-${attempt}${resumed ? "-resume" : ""}`,
        name: "Tirion",
        command: config.tirionBin,
        args: [
          "-C",
          options.worktree,
          "--prompt",
          INSTRUCTION,
          "--access",
          "manual",
          "--prompt-permission-mode",
          "fail-on-ask",
          "--timeout",
          String(timeoutSecs),
          "--format",
          "result-json",
          ...(sessionId !== null ? ["--resume", sessionId] : []),
        ],
        env: { ...TRUST_ENV, HOME: home, ...loginEnv(), ...options.env },
        timeoutMs: config.fileTimeoutMs + (options.graceMs ?? TIMEOUT_GRACE_MS),
      });
      const sleepWatch = watchHostSleep({ now });
      const started = await supervisor.start({
        task: options.taskText,
        stdin: options.taskText,
        profile,
        sandbox,
        cwd: options.worktree,
      });
      // The subagent session id is known as soon as start() returns, before any waiting.
      const subagentSessionId = started.id;
      let record: Awaited<ReturnType<typeof supervisor.wait>> | null = null;
      let waitError = "";
      try {
        record = await supervisor.wait(subagentSessionId);
      } catch (error) {
        waitError = error instanceof Error ? error.message : String(error);
      }
      const runSleeps = sleepWatch.stop();
      for (const gap of runSleeps) {
        ledger.append({ type: "host_slept", file, from: gap.from, to: gap.to, gapMs: gap.overMs, during: "tirion" });
      }
      const result = record?.result;
      const stdout = result?.stdout ?? "";
      const stderr = result?.stderr ?? record?.error ?? waitError;
      const exitCode = result?.exitCode ?? -1;
      const parsed = parseResultJson(stdout);
      sessionId = parsed?.sessionId ?? /sess_[0-9a-f]+/.exec(stderr)?.[0] ?? sessionId;
      ledger.append({
        type: "tirion_session",
        file,
        sessionId: sessionId ?? "unknown",
        attempt,
        resumed,
        subagentSessionId,
        exitStatus: exitCode,
      });
      recordSpend(options, sessionId ?? "unknown", attempt, parsed);
      if (exitCode !== 0 && isSignedOut(`${stderr}\n${stdout}`)) {
        throw new SignedOutError(errorDetail(stderr) || tail(stderr, 2) || "isn't signed in");
      }
      const status = parsed?.status ?? null;
      const park = (reason: ParkReason, detail: string): TirionResult => ({
        ok: false,
        reason,
        detail,
        sessionId,
        subagentSessionId,
        status,
      });
      const succeed = (tirionStatus: string): TirionResult => ({
        ok: true,
        sessionId: sessionId ?? "unknown",
        subagentSessionId,
        costUsd: parsed?.usage?.costUsd ?? 0,
        coveredUsd: parsed?.usage?.coveredUsd ?? 0,
        finalText: parsed?.finalText ?? "",
        status: tirionStatus,
      });
      if (exitCode === 0 && status === "completed" && sessionId !== null) {
        return succeed(status);
      }
      // Tirion's own per-file cap: this file only is parked; the shift goes on with the next one.
      if (isBudgetCapStop(parsed, stderr)) {
        return park("spend-cap", `Tirion stopped at its session cost cap of $${limits.sessionCostCapUsd.toFixed(4)} (${parsed?.classification ?? "?"}/${parsed?.stopReason ?? "?"})`);
      }
      // `incomplete` (e.g. step or budget stop) with the file changed is handed on: the Verifier decides.
      if (status === "incomplete" && sessionId !== null && (await fileChanged(options.worktree, file))) {
        return succeed(status);
      }
      if (status === "incomplete") {
        return park("tirion-failed", `Tirion stopped incomplete (${parsed?.classification ?? "?"}/${parsed?.stopReason ?? "?"}) and the file did not change`);
      }
      // A refused tool call ends the attempt under fail-on-ask. The file is not lost: the caller resumes the
      // session with guidance (a normal retry) and parks `permission-refused` only when the retries run out.
      const refusal = permissionRefusal(parsed, stderr, stdout);
      if (refusal !== null) {
        ledger.append({ type: "permission_refused", file, attempt, tool: refusal.tool, target: refusal.target });
        return park("permission-refused", `permission: ${refusal.tool}, ${refusal.target}`);
      }
      if (result?.timedOut === true || record?.status === "timed_out" || exitCode === 143) {
        if (runSleeps.length > 0 && sleepTimeoutRetries < 1) {
          sleepTimeoutRetries += 1;
          ledger.append({ type: "retry", file, attempt, resumeSession: sessionId });
          continue;
        }
        return park(
          "tirion-timeout",
          sleepTimeoutRetries > 0
            ? `Tirion timed out after ${timeoutSecs}s (even after retrying once following host sleep)`
            : `Tirion timed out after ${timeoutSecs}s`,
        );
      }
      if (exitCode === 75 || /provider stream failed/i.test(stderr)) {
        providerRetries += 1;
        if (providerRetries > MAX_PROVIDER_RETRIES) {
          return park("provider-unavailable", `provider dropped ${providerRetries} times`);
        }
        const plannedMs = PROVIDER_BASE_WAIT_MS * 2 ** (providerRetries - 1);
        const wait = await wallWait(plannedMs, "provider_retry");
        // Written after the wait: `waitMs` is the measured wall-clock time, not the plan.
        ledger.append({ type: "provider_retry", file, attempt, retry: providerRetries, exitCode, waitMs: wait.elapsedMs });
        continue;
      }
      if (/quota exhausted/i.test(stderr)) {
        const delay = parseResetDelay(stderr);
        if (delay === null) {
          return park("tirion-failed", `quota stop without a reset time: ${tail(stderr)}`);
        }
        const waitMs = delay + QUOTA_MARGIN_MS;
        if (quotaWaited(paths) + waitMs > QUOTA_CAP_MS) {
          return park("provider-unavailable", "quota waits for this night would pass 5 hours");
        }
        const until = new Date(now().getTime() + waitMs).toISOString();
        ledger.append({ type: "quota_wait", file, attempt, until, waitMs });
        const wait = await wallWait(waitMs, "quota_wait");
        ledger.append({ type: "quota_wait_end", file, attempt, plannedMs: waitMs, waitMs: wait.elapsedMs });
        continue;
      }
      return park("tirion-failed", `exit ${exitCode}: ${errorDetail(stderr)}`);
    }
  } finally {
    supervisor.dispose();
  }
}

export const PROBE_PROMPT = "Reply OK, nothing else";
/** Probe spend is logged under `PROBE_ATTEMPT_BASE + n` so it never collides with a real attempt's `(sessionId, attempt)`. */
export const PROBE_ATTEMPT_BASE = 1000;
const PROBE_TIMEOUT_SECS = 120;

export interface ProbeOptions {
  config: ShiftConfig;
  paths: RunPaths;
  ledger: Ledger;
  /** Ledger file key of the parked file the probe resumes. */
  file: string;
  worktree: string;
  /** The parked file's own Tirion session. */
  sessionId: string;
  env?: Record<string, string>;
  graceMs?: number;
}

export interface ProbeResult {
  ok: boolean;
  detail: string;
  costUsd: number;
}

/**
 * One probe of the provider: resumes the parked file's own session with a one-word question, fail-on-ask and
 * every tool denied. A fresh tiny session is no probe: those kept working during the 19 Dec 2026 outage while
 * long and resumed sessions failed. One launch, no retries; the caller waits and decides. Its cost is logged as
 * a `spend` event like any attempt.
 */
export async function probeTirion(options: ProbeOptions): Promise<ProbeResult> {
  const { config, paths, worktree } = options;
  const home = process.env["HOME"] ?? homedir();
  const sandbox = new LocalSandbox({
    mode: "local",
    root: worktree,
    inheritEnv: false,
    confineShell: "off",
    extraWritablePaths: [join(home, ".tirion"), join(home, ".claude")],
    env: { PATH: `${config.targetNodeBin}:${process.env["PATH"] ?? ""}`, HOME: home, ...loginEnv() },
  });
  const supervisor = new SubagentSupervisor({
    store: new FileSubagentSessionStore(paths.subagentSessions),
    supervisorId: config.supervisorId,
  });
  try {
    const profile = createShellSubagentProfile({
      id: "tirion-probe",
      name: "Tirion probe",
      command: config.tirionBin,
      args: [
        "-C",
        worktree,
        "--prompt",
        PROBE_PROMPT,
        "--access",
        "manual",
        "--prompt-permission-mode",
        "fail-on-ask",
        "--deny-tool",
        "*",
        "--timeout",
        String(PROBE_TIMEOUT_SECS),
        "--format",
        "result-json",
        "--resume",
        options.sessionId,
      ],
      env: { ...TRUST_ENV, HOME: home, ...loginEnv(), ...options.env },
      timeoutMs: PROBE_TIMEOUT_SECS * 1000 + (options.graceMs ?? TIMEOUT_GRACE_MS),
    });
    const started = await supervisor.start({ task: PROBE_PROMPT, stdin: "", profile, sandbox, cwd: worktree });
    let record: Awaited<ReturnType<typeof supervisor.wait>> | null = null;
    let waitError = "";
    try {
      record = await supervisor.wait(started.id);
    } catch (error) {
      waitError = error instanceof Error ? error.message : String(error);
    }
    const stdout = record?.result?.stdout ?? "";
    const stderr = record?.result?.stderr ?? record?.error ?? waitError;
    const exitCode = record?.result?.exitCode ?? -1;
    const parsed = parseResultJson(stdout);
    const probes = readLedger(paths.ledger).events.filter(
      (event) => event.type === "spend" && event.sessionId === options.sessionId && event.attempt >= PROBE_ATTEMPT_BASE,
    ).length;
    const spend = recordSpend(options, options.sessionId, PROBE_ATTEMPT_BASE + probes, parsed);
    const ok = exitCode === 0 && parsed?.status === "completed";
    if (!ok && isSignedOut(`${stderr}\n${stdout}`)) {
      throw new SignedOutError(errorDetail(stderr) || tail(stderr, 2) || "isn't signed in");
    }
    return {
      ok,
      detail: ok ? "answered" : `exit ${exitCode}: ${errorDetail(stderr) || tail(stderr, 2) || "no answer"}`,
      costUsd: spend?.costUsd ?? 0,
    };
  } finally {
    supervisor.dispose();
  }
}
