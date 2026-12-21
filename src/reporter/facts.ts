import { existsSync } from "node:fs";
import { typedPath } from "../converter/worktree.ts";
import { quotaWaitSpans, readLedger, type CheckName, type LedgerEvent, type ParkReason, type ShiftStatus } from "../ledger.ts";
import type { RunPaths } from "../paths.ts";
import { loadPlan, type Plan, type PlanFile } from "../plan.ts";
import { totalSpend, uniqueSpends, type NightSpend } from "../spend.ts";
import { typedFileShare } from "../surveyor/baselines.ts";
import { readAudit, type FileAudit } from "../verifier/verdict.ts";

/**
 * Every number the morning report and the PR bodies print. Nothing else computes one. A `Fact` carries the
 * ledger `seq` numbers it was counted from, so a reader can look each number up in `ledger.jsonl`.
 */
export interface Fact<T> {
  value: T;
  seqs: number[];
}

export type FileStatus = "accepted" | "parked" | "not-reached";

export interface FileFacts {
  /** The original `.js`/`.jsx` path. */
  path: string;
  /** The typed `.ts`/`.tsx` path. */
  to: string;
  slug: string;
  folder: string;
  status: FileStatus;
  renameOnly: boolean;
  /** Distinct Tirion attempts (from `tirion_session`; the audit file's attempt count when the ledger has none). */
  attempts: number;
  rejects: { attempt: number; check: CheckName; errors: string[]; seq: number }[];
  retries: number;
  parkReason: ParkReason | null;
  /** The exact `detail` of the last `parked` event. */
  parkDetail: string | null;
  commit: string | null;
  /** The pure-rename commit of the run that was accepted (the last `renamed` event). */
  renameCommit: string | null;
  diffStat: string | null;
  /** The last `proof` per check. */
  proofs: { check: CheckName; ok: boolean; detail: Record<string, string>; seq: number }[];
  skipped: { check: CheckName; reason: string; seq: number }[];
  sonarFindings: { rule: string; line: number; severity: string; message: string; seq: number }[];
  sessions: string[];
  spend: NightSpend;
  measured: { anyCount: number; suppressions: number; seq: number } | null;
  /** Time spent on the file in its last run, without waits; null when it never ran. */
  workMs: number | null;
  seqs: number[];
}

export interface RepoCounts {
  jsFiles: number;
  tsFiles: number;
  typedFileShare: number;
  anyCount: number;
  suppressions: number;
}

export interface Facts {
  night: string;
  planHash: string;
  files: FileFacts[];
  counts: {
    planned: Fact<number>;
    accepted: Fact<number>;
    typed: Fact<number>;
    renameOnly: Fact<number>;
    parked: Fact<number>;
    notReached: Fact<number>;
    attempts: Fact<number>;
    rejects: Fact<number>;
    retries: Fact<number>;
    parkedByReason: Record<string, Fact<number>>;
    rejectsByCheck: Record<string, Fact<number>>;
  };
  sonar: {
    /** How many times the Sonar check ran (`proof` lines). */
    checked: Fact<number>;
    findings: Fact<number>;
    /** Rejects caused by Sonar. */
    rejects: Fact<number>;
    /** Files rejected by Sonar and then accepted. */
    fixedFiles: Fact<string[]>;
    /** Files parked after a Sonar reject. */
    parkedFiles: Fact<string[]>;
    /** The check did not run: how often, and why. */
    skipped: Fact<number>;
    skippedReasons: string[];
    /** False when there was no Sonar loop at all; the report must not show one then. */
    happened: boolean;
  };
  /** Checks other than Sonar that were skipped, with the reason. */
  skippedChecks: { check: CheckName; reason: string; count: number; seqs: number[] }[];
  types: {
    before: RepoCounts;
    after: RepoCounts;
    measuredFiles: number;
    unmeasuredFiles: number;
    seqs: number[];
  };
  time: {
    firstTs: string | null;
    lastTs: string | null;
    wallMs: number;
    workMs: number;
    waitMs: number;
    /** Total machine sleep / wall-clock suspend time recorded via `host_slept`. */
    sleepMs: number;
    quotaWaitMs: number;
    providerWaitMs: number;
    providerRetryMs: number;
    shiftsStarted: Fact<number>;
    kills: Fact<number>;
    resumes: Fact<number>;
    killed: { seq: number; ts: string; signal: string; phase: string; file: string | null }[];
    resumed: { seq: number; ts: string; completed: number; redo: string | null }[];
    /** Files that had to be done again after a kill (named by `killed` or by `resumed.redo`). */
    redone: string[];
    waits: { seq: number; ts: string; kind: "quota" | "provider" | "provider-retry"; waitMs: number; detail: string }[];
    /** Gaps where the machine slept in the middle of a wait. */
    hostSlept: { seq: number; ts: string; from: string; to: string; gapMs: number; during: string }[];
  };
  spend: {
    total: NightSpend;
    inputTokens: number;
    outputTokens: number;
    capUsd: number;
    perFile: { file: string; spend: NightSpend }[];
    seqs: number[];
  };
  shift: { status: ShiftStatus | "unfinished"; detail: string | null; seqs: number[] };
}

export interface FactsInput {
  plan: Plan;
  events: readonly LedgerEvent[];
  /** Audit files by slug. */
  audits: ReadonlyMap<string, FileAudit>;
  /** The status the shift is about to write (the report step runs before `shift_finished`). */
  status?: ShiftStatus;
}

type Of<T extends LedgerEvent["type"]> = Extract<LedgerEvent, { type: T }>;

function fact<T>(value: T, seqs: number[]): Fact<T> {
  return { value, seqs };
}

function countFact(events: readonly { seq: number }[]): Fact<number> {
  return fact(events.length, events.map((event) => event.seq));
}

function ms(from: string, to: string): number {
  return Math.max(0, Date.parse(to) - Date.parse(from));
}

function lastOfEach<T extends { seq: number }>(items: readonly T[], key: (item: T) => string): T[] {
  const latest = new Map<string, T>();
  for (const item of items) {
    latest.set(key(item), item);
  }
  return [...latest.values()].sort((a, b) => a.seq - b.seq);
}

function repoCounts(jsFiles: number, tsFiles: number, anyCount: number, suppressions: number): RepoCounts {
  return { jsFiles, tsFiles, typedFileShare: typedFileShare(jsFiles, tsFiles), anyCount, suppressions };
}

function buildFile(file: PlanFile, events: readonly LedgerEvent[], audit: FileAudit | undefined): FileFacts {
  const to = typedPath(file.path);
  const mine = events.filter((event) => event.file === file.path || event.file === to);
  const accepted = mine.filter((event): event is Of<"accepted"> => event.type === "accepted");
  const parked = mine.filter((event): event is Of<"parked"> => event.type === "parked");
  const lastAccepted = accepted[accepted.length - 1];
  const lastParked = parked[parked.length - 1];
  const status: FileStatus = lastAccepted !== undefined ? "accepted" : lastParked !== undefined ? "parked" : "not-reached";
  const sessions = mine.filter((event): event is Of<"tirion_session"> => event.type === "tirion_session");
  const attempts = new Set(sessions.map((event) => event.attempt)).size;
  const rejects = mine
    .filter((event): event is Of<"rejected"> => event.type === "rejected")
    .map((event) => ({ attempt: event.attempt, check: event.check, errors: event.errors, seq: event.seq }));
  const proofs = lastOfEach(
    mine.filter((event): event is Of<"proof"> => event.type === "proof"),
    (event) => event.check,
  ).map((event) => ({ check: event.check, ok: event.ok, detail: event.detail, seq: event.seq }));
  const skipped = lastOfEach(
    mine.filter((event): event is Of<"check_skipped"> => event.type === "check_skipped"),
    (event) => event.check,
  ).map((event) => ({ check: event.check, reason: event.reason, seq: event.seq }));
  const renamed = mine.filter((event): event is Of<"renamed"> => event.type === "renamed");
  const measuredEvents = mine.filter((event): event is Of<"measured"> => event.type === "measured");
  const measuredEvent = measuredEvents[measuredEvents.length - 1];
  const terminal = lastAccepted ?? lastParked;
  let workMs: number | null = null;
  if (terminal !== undefined) {
    const start = [...mine].reverse().find((event) => event.type === "started" && event.seq < terminal.seq);
    if (start !== undefined) {
      const waited = mine
        .filter((event) => event.seq > start.seq && event.seq < terminal.seq)
        .reduce((sum, event) => sum + (event.type === "provider_retry" ? event.waitMs : 0), 0) +
        quotaWaitSpans(mine).filter((span) => span.seq > start.seq && span.seq < terminal.seq).reduce((sum, span) => sum + span.waitMs, 0);
      // Exclude machine sleep that happened outside waits (wait durations already include sleep inside them).
      const nonWaitSleep = events
        .filter(
          (event): event is Of<"host_slept"> =>
            event.type === "host_slept" &&
            event.seq > start.seq &&
            event.seq < terminal.seq &&
            event.during !== "quota_wait" &&
            event.during !== "provider_retry" &&
            event.during !== "provider_wait",
        )
        .reduce((sum, event) => sum + event.gapMs, 0);
      workMs = Math.max(0, ms(start.ts, terminal.ts) - waited - nonWaitSleep);
    }
  }
  const spends = uniqueSpends(events).filter((event) => event.file === to);
  return {
    path: file.path,
    to,
    slug: file.slug,
    folder: file.folder,
    status,
    renameOnly: lastAccepted?.renameOnly === true,
    attempts: attempts > 0 ? attempts : (audit?.attempts.length ?? 0),
    rejects,
    retries: mine.filter((event) => event.type === "retry").length,
    parkReason: status === "parked" && lastParked !== undefined ? lastParked.reason : null,
    parkDetail: status === "parked" && lastParked !== undefined ? lastParked.detail : null,
    commit: lastAccepted?.commit ?? null,
    renameCommit: renamed[renamed.length - 1]?.commit ?? null,
    diffStat: lastAccepted?.diffStat ?? null,
    proofs,
    skipped,
    sonarFindings: mine
      .filter((event): event is Of<"sonar_finding"> => event.type === "sonar_finding")
      .map((event) => ({ rule: event.rule, line: event.line, severity: event.severity, message: event.message, seq: event.seq })),
    sessions: [...new Set(sessions.map((event) => event.sessionId))],
    spend: totalSpend(spends),
    measured:
      measuredEvent === undefined
        ? null
        : { anyCount: measuredEvent.anyCount, suppressions: measuredEvent.suppressions, seq: measuredEvent.seq },
    workMs,
    seqs: mine.map((event) => event.seq),
  };
}

function groupFact<T extends { seq: number }>(items: readonly T[], key: (item: T) => string): Record<string, Fact<number>> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  }
  return Object.fromEntries([...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, list]) => [name, countFact(list)]));
}

export function buildFacts(input: FactsInput): Facts {
  const { plan, events } = input;
  const files = plan.files.map((file) => buildFile(file, events, input.audits.get(file.slug)));
  const accepted = files.filter((file) => file.status === "accepted");
  const parked = files.filter((file) => file.status === "parked");
  const notReached = files.filter((file) => file.status === "not-reached");
  const seqsOf = (list: readonly FileFacts[], type: LedgerEvent["type"]): number[] => {
    const wanted = new Set(list.map((file) => file.path));
    return events.filter((event) => event.type === type && event.file !== undefined && wanted.has(untyped(event.file))).map((event) => event.seq);
  };
  const untyped = (path: string): string => files.find((file) => file.to === path)?.path ?? path;
  const known = (event: LedgerEvent): boolean => event.file !== undefined && files.some((file) => file.path === event.file || file.to === event.file);
  const rejected = events.filter((event): event is Of<"rejected"> => event.type === "rejected" && known(event));
  const retries = events.filter((event) => event.type === "retry" && known(event));
  const sessionEvents = events.filter((event): event is Of<"tirion_session"> => event.type === "tirion_session" && known(event));

  const sonarRejected = files.filter((file) => file.rejects.some((reject) => reject.check === "sonar"));
  const sonarProofs = events.filter((event): event is Of<"proof"> => event.type === "proof" && event.check === "sonar");
  const sonarFindings = events.filter((event): event is Of<"sonar_finding"> => event.type === "sonar_finding");
  const sonarSkips = events.filter((event): event is Of<"check_skipped"> => event.type === "check_skipped" && event.check === "sonar");
  const sonarRejectEvents = rejected.filter((event) => event.check === "sonar");

  const otherSkips = new Map<string, Of<"check_skipped">[]>();
  for (const event of events) {
    if (event.type === "check_skipped" && event.check !== "sonar") {
      const key = `${event.check}\u0000${event.reason}`;
      otherSkips.set(key, [...(otherSkips.get(key) ?? []), event]);
    }
  }

  const measured = accepted.filter((file) => file.measured !== null);
  const addedAny = measured.reduce((sum, file) => sum + (file.measured?.anyCount ?? 0), 0);
  const addedSuppressions = measured.reduce((sum, file) => sum + (file.measured?.suppressions ?? 0), 0);
  const base = plan.baselines;

  const first = events[0];
  const last = events[events.length - 1];
  const quota = quotaWaitSpans(events);
  const hostSlept = events.filter((event): event is Of<"host_slept"> => event.type === "host_slept");
  const providerWaits = events.filter((event): event is Of<"provider_wait"> => event.type === "provider_wait");
  const providerRetries = events.filter((event): event is Of<"provider_retry"> => event.type === "provider_retry");
  const killed = events.filter((event): event is Of<"killed"> => event.type === "killed");
  const resumed = events.filter((event): event is Of<"resumed"> => event.type === "resumed");
  const sum = (list: readonly { waitMs: number }[]): number => list.reduce((total, event) => total + event.waitMs, 0);
  const quotaMs = sum(quota);
  const providerMs = sum(providerWaits.filter((event) => event.phase === "probe"));
  const retryMs = sum(providerRetries);
  const sleepMs = hostSlept.reduce((total, event) => total + event.gapMs, 0);
  const redone = [
    ...new Set(
      [...killed.map((event) => event.file), ...resumed.map((event) => event.redo)]
        .filter((file): file is string => file !== undefined && file !== null)
        .map(untyped),
    ),
  ];

  const spends = uniqueSpends(events);
  const finished = events.filter((event): event is Of<"shift_finished"> => event.type === "shift_finished");
  const end = finished[finished.length - 1];
  const spentFiles = [...new Set(spends.map((event) => event.file ?? ""))].filter((file) => file !== "");

  return {
    night: plan.night,
    planHash: plan.planHash,
    files,
    counts: {
      planned: fact(plan.files.length, events.filter((event) => event.type === "queued" || event.type === "surveyed").map((event) => event.seq)),
      accepted: fact(accepted.length, seqsOf(accepted, "accepted")),
      typed: fact(accepted.filter((file) => !file.renameOnly).length, seqsOf(accepted.filter((file) => !file.renameOnly), "accepted")),
      renameOnly: fact(accepted.filter((file) => file.renameOnly).length, seqsOf(accepted.filter((file) => file.renameOnly), "accepted")),
      parked: fact(parked.length, seqsOf(parked, "parked")),
      notReached: fact(notReached.length, []),
      attempts: fact(files.reduce((total, file) => total + file.attempts, 0), sessionEvents.map((event) => event.seq)),
      rejects: countFact(rejected),
      retries: countFact(retries),
      parkedByReason: groupFact(
        parked.map((file) => ({ seq: Math.max(...seqsOf([file], "parked")), reason: file.parkReason ?? "unknown" })),
        (item) => item.reason,
      ),
      rejectsByCheck: groupFact(rejected, (event) => event.check),
    },
    sonar: {
      checked: countFact(sonarProofs),
      findings: countFact(sonarFindings),
      rejects: countFact(sonarRejectEvents),
      fixedFiles: fact(
        sonarRejected.filter((file) => file.status === "accepted").map((file) => file.to),
        sonarRejectEvents.map((event) => event.seq),
      ),
      parkedFiles: fact(
        sonarRejected.filter((file) => file.status === "parked").map((file) => file.to),
        sonarRejectEvents.map((event) => event.seq),
      ),
      skipped: countFact(sonarSkips),
      skippedReasons: [...new Set(sonarSkips.map((event) => event.reason))],
      happened: sonarFindings.length > 0 || sonarRejectEvents.length > 0 || sonarProofs.length > 0,
    },
    skippedChecks: [...otherSkips.values()].map((list) => ({
      check: (list[0] as Of<"check_skipped">).check,
      reason: (list[0] as Of<"check_skipped">).reason,
      count: list.length,
      seqs: list.map((event) => event.seq),
    })),
    types: {
      before: repoCounts(base.jsFiles, base.tsFiles, base.anyCount, base.suppressions),
      after: repoCounts(base.jsFiles - accepted.length, base.tsFiles + accepted.length, base.anyCount + addedAny, base.suppressions + addedSuppressions),
      measuredFiles: measured.length,
      unmeasuredFiles: accepted.length - measured.length,
      seqs: measured.map((file) => file.measured?.seq ?? 0),
    },
    time: {
      firstTs: first?.ts ?? null,
      lastTs: last?.ts ?? null,
      wallMs: first === undefined || last === undefined ? 0 : ms(first.ts, last.ts),
      workMs: files.reduce((total, file) => total + (file.workMs ?? 0), 0),
      waitMs: quotaMs + providerMs + retryMs,
      sleepMs,
      quotaWaitMs: quotaMs,
      providerWaitMs: providerMs,
      providerRetryMs: retryMs,
      shiftsStarted: countFact(events.filter((event) => event.type === "shift_started")),
      kills: countFact(killed),
      resumes: countFact(resumed),
      killed: killed.map((event) => ({ seq: event.seq, ts: event.ts, signal: event.signal, phase: event.phase, file: event.file ?? null })),
      resumed: resumed.map((event) => ({ seq: event.seq, ts: event.ts, completed: event.completed.length, redo: event.redo })),
      redone,
      waits: [
        ...quota.map((span) => ({
          seq: span.seq,
          ts: span.ts,
          kind: "quota" as const,
          waitMs: span.waitMs,
          detail: `until ${span.until}${span.measured ? `, planned ${Math.round(span.plannedMs / 1000)}s` : ", no end recorded"}`,
        })),
        ...providerWaits.map((event) => ({
          seq: event.seq,
          ts: event.ts,
          kind: "provider" as const,
          waitMs: event.phase === "probe" ? event.waitMs : 0,
          detail: `${event.phase}${event.ok === null ? "" : event.ok ? " ok" : " failed"}`,
        })),
        ...providerRetries.map((event) => ({
          seq: event.seq,
          ts: event.ts,
          kind: "provider-retry" as const,
          waitMs: event.waitMs,
          detail: `retry ${event.retry}, exit ${event.exitCode}`,
        })),
      ].sort((a, b) => a.seq - b.seq),
      hostSlept: hostSlept.map((event) => ({ seq: event.seq, ts: event.ts, from: event.from, to: event.to, gapMs: event.gapMs, during: event.during })),
    },
    spend: {
      total: totalSpend(spends),
      inputTokens: spends.reduce((total, event) => total + event.inputTokens, 0),
      outputTokens: spends.reduce((total, event) => total + event.outputTokens, 0),
      capUsd: plan.caps.spendUsd,
      perFile: spentFiles.map((file) => ({ file, spend: totalSpend(spends.filter((event) => event.file === file)) })),
      seqs: spends.map((event) => event.seq),
    },
    shift: {
      status: end?.status ?? input.status ?? "unfinished",
      detail: end?.detail ?? null,
      seqs: finished.map((event) => event.seq),
    },
  };
}

/** Reads `plan.json`, the ledger and the audit files of one night. */
export function readFacts(paths: RunPaths, status?: ShiftStatus): Facts {
  if (!existsSync(paths.plan)) {
    throw new Error(`No plan for this night at ${paths.plan}`);
  }
  const plan = loadPlan(paths.plan);
  const audits = new Map<string, FileAudit>();
  for (const file of plan.files) {
    const audit = readAudit(paths, file.slug);
    if (audit !== null) {
      audits.set(file.slug, audit);
    }
  }
  return buildFacts({ plan, events: readLedger(paths.ledger).events, audits, ...(status === undefined ? {} : { status }) });
}
