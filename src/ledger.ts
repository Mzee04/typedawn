import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { writeTextAtomic } from "./atomic.ts";

export type CheckName = "types-only" | "compile" | "tsc" | "lint" | "tests" | "sonar";
export type ParkReason =
  | "runtime-change"
  | "retry-cap"
  | "tirion-timeout"
  | "tirion-failed"
  | "provider-unavailable"
  | "spend-cap"
  | "needs-human"
  | "permission-refused";
export type ShiftStatus = "done" | "capped" | "failed" | "provider-down" | "signed-out";

interface Payloads {
  surveyed: { candidates: number; skipped: number; planned: number; cycles: number; warnings: number };
  queued: { planHash: string; files: number; runId: string };
  started: { attempt: number; worktree: string; branch: string };
  renamed: { from: string; to: string; commit: string };
  tirion_session: {
    sessionId: string;
    attempt: number;
    resumed: boolean;
    subagentSessionId: string;
    exitStatus: number | string;
  };
  sonar_finding: { rule: string; line: number; severity: string; message: string };
  rejected: { attempt: number; check: CheckName; errors: string[] };
  retry: { attempt: number; resumeSession: string | null };
  /** Tirion's attempt ended on a refused tool call (fail-on-ask); `target` is cut to 300 characters and never holds `.env` content. */
  permission_refused: { attempt: number; tool: string; target: string };
  proof: { check: CheckName; ok: boolean; detail: Record<string, string> };
  accepted: { commit: string; proofs: string[]; diffStat: string; renameOnly?: true };
  parked: { reason: ParkReason; detail: string };
  killed: { signal: string; phase: string; detail?: string };
  resumed: { fromCheckpoint: number; completed: string[]; redo: string | null };
  redelivered: { original: string; copy: string; planFingerprint: string };
  recovery: { step: "sweep" | "plan" | "apply"; detail: string };
  pr_opened: { folder: string; url: string; files: string[] };
  /** A group's PR branch was built locally (nothing pushed). `typecheck` is the worktree-safe check run on the branch. */
  pr_prepared: { group: string; branch: string; files: string[]; commits: string[]; typecheck: "pass" | "fail" | "skipped"; detail: string };
  /** The typed file as committed: `any` types and suppression comments (`file` is the typed path). */
  measured: { commit: string; anyCount: number; suppressions: number };
  spend: {
    sessionId: string;
    attempt: number;
    usd: number;
    /** What the Claude plan covered (`subscription_covered_usd_micros`); paid is `usd - coveredUsd`. */
    coveredUsd: number;
    inputTokens: number;
    outputTokens: number;
    nightTotalUsd: number;
    capUsd: number;
  };
  provider_retry: { attempt: number; retry: number; exitCode: number; waitMs: number };
  /** `waitMs` is the plan; `quota_wait_end` carries the wall-clock time the wait really took. */
  quota_wait: { attempt: number; until: string; waitMs: number };
  quota_wait_end: { attempt: number; plannedMs: number; waitMs: number };
  /** A wait step took far longer than asked: the machine slept between `from` and `to`. `during` names the wait. */
  host_slept: { from: string; to: string; gapMs: number; during: "quota_wait" | "provider_retry" | "provider_wait" | "tirion" | "shift" };
  /**
   * The shift paused after three `provider-unavailable` parks in a row. `start` opens the wait; each `probe` is one
   * resume of the last parked file's session after sleeping `waitMs` (`ok` is its result); `recovered` closes it.
   */
  provider_wait: { phase: "start" | "probe" | "recovered"; sessionId: string | null; ok: boolean | null; waitMs: number; detail: string };
  /** One run of the shift process: `caffeinate` says whether the machine is held awake for it. */
  shift_started: { pid: number; runId: string; resumed: boolean; fakeConverter: boolean; caffeinate: "held" | "unavailable" | "off" };
  shift_finished: { status: ShiftStatus; detail?: string };
  check_skipped: { check: CheckName; reason: string };
}

export type LedgerType = keyof Payloads;

/** An event as callers describe it: the ledger adds `ts`, `night` and `seq`. */
export type NewLedgerEvent = {
  [K in LedgerType]: { type: K; file?: string } & Payloads[K];
}[LedgerType];

export type LedgerEvent = NewLedgerEvent & { ts: string; night: string; seq: number };

const LEDGER_TYPES: readonly string[] = [
  "surveyed",
  "queued",
  "started",
  "renamed",
  "tirion_session",
  "sonar_finding",
  "rejected",
  "retry",
  "permission_refused",
  "proof",
  "accepted",
  "parked",
  "killed",
  "resumed",
  "redelivered",
  "recovery",
  "pr_opened",
  "pr_prepared",
  "measured",
  "spend",
  "provider_retry",
  "quota_wait",
  "quota_wait_end",
  "host_slept",
  "provider_wait",
  "shift_started",
  "shift_finished",
  "check_skipped",
] satisfies LedgerType[];

export interface LedgerRead {
  events: LedgerEvent[];
  /** True when an unparseable final line (a torn write) was dropped. */
  tornTail: boolean;
  /** The lines that were kept, without their newline. */
  lines: string[];
}

function isLedgerEvent(value: unknown): value is LedgerEvent {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record["ts"] === "string" &&
    typeof record["night"] === "string" &&
    typeof record["seq"] === "number" &&
    typeof record["type"] === "string" &&
    LEDGER_TYPES.includes(record["type"])
  );
}

function parseLine(line: string): LedgerEvent | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isLedgerEvent(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function readLedger(path: string): LedgerRead {
  if (!existsSync(path)) {
    return { events: [], tornTail: false, lines: [] };
  }
  const lines = readFileSync(path, "utf8").split("\n");
  if (lines[lines.length - 1] === "") {
    lines.pop();
  }
  const events: LedgerEvent[] = [];
  let tornTail = false;
  lines.forEach((line, position) => {
    const event = parseLine(line);
    if (event !== undefined) {
      events.push(event);
    } else if (position === lines.length - 1) {
      tornTail = true;
    } else {
      throw new Error(`Ledger ${path} has a bad line ${position + 1} in the middle of the file`);
    }
  });
  return { events, tornTail, lines: tornTail ? lines.slice(0, -1) : lines };
}

type Finished = Extract<LedgerEvent, { type: "shift_finished" }>;

/** The `shift_finished` that ends a night. `signed-out` and `failed` do not: the same night can be resumed. */
export function endOfNight(events: readonly LedgerEvent[]): Finished | undefined {
  return events.find(
    (event): event is Finished =>
      event.type === "shift_finished" && event.status !== "signed-out" && event.status !== "failed",
  );
}

export interface LedgerOptions {
  now?: () => Date;
}

export class Ledger {
  readonly path: string;
  readonly night: string;
  /** True when opening the ledger dropped a torn final line. */
  readonly repairedTornTail: boolean;
  private nextSeq: number;
  private readonly now: () => Date;

  constructor(path: string, night: string, options: LedgerOptions = {}) {
    this.path = path;
    this.night = night;
    this.now = options.now ?? (() => new Date());
    mkdirSync(dirname(path), { recursive: true });
    const existing = readLedger(path);
    this.repairedTornTail = existing.tornTail;
    this.nextSeq = (existing.events[existing.events.length - 1]?.seq ?? 0) + 1;
    this.normalizeFile(existing);
  }

  append(event: NewLedgerEvent): LedgerEvent {
    const full = {
      ts: this.now().toISOString(),
      night: this.night,
      seq: this.nextSeq,
      ...event,
    } as LedgerEvent;
    const fd = openSync(this.path, "a");
    try {
      writeSync(fd, `${JSON.stringify(full)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    this.nextSeq += 1;
    return full;
  }

  /** Make sure the file ends right after a whole line, so appends never join a torn one. */
  private normalizeFile(existing: LedgerRead): void {
    if (existing.lines.length === 0 && !existing.tornTail) {
      return;
    }
    const clean = existing.lines.length === 0 ? "" : `${existing.lines.join("\n")}\n`;
    if (existing.tornTail || readFileSync(this.path, "utf8") !== clean) {
      writeTextAtomic(this.path, clean);
    }
  }
}

export interface QuotaWaitSpan {
  seq: number;
  ts: string;
  until: string;
  plannedMs: number;
  /** The wall-clock wait from `quota_wait_end`; the plan when the wait has no end (the shift died inside it). */
  waitMs: number;
  measured: boolean;
}

/** Each `quota_wait` paired with the `quota_wait_end` that closed it. */
export function quotaWaitSpans(events: readonly LedgerEvent[]): QuotaWaitSpan[] {
  const spans: QuotaWaitSpan[] = [];
  let open: QuotaWaitSpan | null = null;
  for (const event of events) {
    if (event.type === "quota_wait") {
      open = { seq: event.seq, ts: event.ts, until: event.until, plannedMs: event.waitMs, waitMs: event.waitMs, measured: false };
      spans.push(open);
    } else if (event.type === "quota_wait_end" && open !== null) {
      open.waitMs = event.waitMs;
      open.measured = true;
      open = null;
    }
  }
  return spans;
}
