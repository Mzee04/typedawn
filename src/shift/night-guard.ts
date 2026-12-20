import type { ToolDefinition } from "@future-agi/omega-core";
import type { ShiftConfig } from "../config.ts";
import { probeTirion, type ProbeResult } from "../converter/tirion.ts";
import { typedPath } from "../converter/worktree.ts";
import type { Verdict } from "../handoff/mailbox.ts";
import type { Ledger, LedgerEvent } from "../ledger.ts";
import { endOfNight, readLedger } from "../ledger.ts";
import { workPaths, type RunPaths } from "../paths.ts";
import type { Plan, PlanFile } from "../plan.ts";
import { fileAtCap, mayStartFile } from "../spend.ts";
import { realStepSleep, waitWallClock } from "../wall-clock.ts";
import { readAudit, writeAudit, type FileAudit } from "../verifier/verdict.ts";
import type { FileContext } from "./file-step.ts";

/** Three `provider-unavailable` parks in a row pause the shift. */
export const PROVIDER_DOWN_STREAK = 3;
/** Between probes. */
export const PROBE_INTERVAL_MS = 10 * 60_000;
/** The shift gives up (`provider-down`) after this much failed probing in all for the night. */
export const PROVIDER_GIVE_UP_MS = 3 * 3_600_000;

export interface ProbeTarget {
  /** The parked file's ledger key (its typed path). */
  file: string;
  slug: string;
  sessionId: string;
  worktree: string;
}

export type ProbeFn = (target: ProbeTarget) => Promise<ProbeResult>;

export interface NightGuardOptions {
  config: ShiftConfig;
  paths: RunPaths;
  plan: Plan;
  ledger: Ledger;
  /** Default: `probeTirion`, resuming the parked file's own Tirion session. */
  probe?: ProbeFn;
  /** Re-runs one file parked `provider-unavailable`, resuming its session; the real one is `createFileWorkers().retryParked`. */
  retryParked?: (context: FileContext, sessionId: string | null) => Promise<Verdict>;
  /** One wait step (default 15 s of setTimeout); the probe interval is waited against the wall clock. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

export interface NightGuard {
  /** Called before a file's step starts any work. `stop` means the file was parked (or skipped) without running. */
  before(file: PlanFile): Promise<"go" | "stop">;
  /** Before the report: one more try for each file parked `provider-unavailable`, if the spend cap allows. */
  retryProviderParked(): Promise<{ tried: string[]; accepted: string[] }>;
}

/** How many `provider-unavailable` parks end the ledger so far, with nothing (accept, other park, recovery) in between. */
export function providerStreak(events: readonly LedgerEvent[]): number {
  let streak = 0;
  for (const event of events) {
    if (event.type === "parked") {
      streak = event.reason === "provider-unavailable" ? streak + 1 : 0;
    } else if (event.type === "accepted" || (event.type === "provider_wait" && event.phase === "recovered")) {
      streak = 0;
    }
  }
  return streak;
}

/** True while a `provider_wait` was started and not yet recovered (a killed shift resumes into it). */
export function waitIsOpen(events: readonly LedgerEvent[]): boolean {
  let open = false;
  for (const event of events) {
    if (event.type === "provider_wait") {
      open = event.phase !== "recovered";
    }
  }
  return open;
}

/** Milliseconds of failed probes so far; each probe event carries the sleep that came before it. */
export function failedProbeMs(events: readonly LedgerEvent[]): number {
  return events.reduce(
    (sum, event) => (event.type === "provider_wait" && event.phase === "probe" && event.ok === false ? sum + event.waitMs : sum),
    0,
  );
}

export function createNightGuard(options: NightGuardOptions): NightGuard {
  const { config, paths, plan, ledger } = options;
  const sleep = options.sleep ?? realStepSleep;
  const now = options.now ?? (() => new Date());
  const events = () => readLedger(paths.ledger).events;
  const finished = () => endOfNight(events());
  const fileFor = (key: string) => plan.files.find((file) => typedPath(file.path) === key);
  const lastSession = (slug: string): string | null =>
    [...(readAudit(paths, slug)?.attempts ?? [])].reverse().find((attempt) => attempt.sessionId !== null)?.sessionId ?? null;

  const probe: ProbeFn =
    options.probe ??
    ((target) => probeTirion({ config, paths, ledger, file: target.file, worktree: target.worktree, sessionId: target.sessionId }));

  /** Parks a file that never started: ledger line plus a terminal audit, so a re-entry returns it unchanged. */
  const parkUnstarted = (file: PlanFile, detail: string): void => {
    const to = typedPath(file.path);
    ledger.append({ type: "parked", file: to, reason: "spend-cap", detail });
    const audit: FileAudit = {
      slug: file.slug,
      path: file.path,
      to,
      state: "parked",
      attempts: [],
      verdict: "parked",
      parkReason: "spend-cap",
      commit: null,
      summary: `parked (spend-cap): ${detail}`,
      evidenceSeqs: [],
      totalCostUsd: 0,
      startedAt: now().toISOString(),
      finishedAt: now().toISOString(),
    };
    writeAudit(paths, audit);
  };

  const lastProviderParked = (): ProbeTarget | null => {
    const parked = events().filter((event) => event.type === "parked" && event.reason === "provider-unavailable");
    const key = parked[parked.length - 1]?.file;
    const file = key === undefined ? undefined : fileFor(key);
    const sessionId = file === undefined ? null : lastSession(file.slug);
    if (file === undefined || sessionId === null) {
      return null;
    }
    return { file: typedPath(file.path), slug: file.slug, sessionId, worktree: workPaths(config.workRoot, plan.night, file.slug).worktree };
  };

  /** The pause: probe every 10 minutes until one succeeds or 3 hours of failed probes are used up. Returns false when the shift gave up. */
  const waitForProvider = async (): Promise<boolean> => {
    const target = lastProviderParked();
    if (!waitIsOpen(events())) {
      ledger.append({
        type: "provider_wait",
        phase: "start",
        sessionId: target?.sessionId ?? null,
        ok: null,
        waitMs: 0,
        detail: `${PROVIDER_DOWN_STREAK} files in a row parked provider-unavailable`,
      });
    }
    for (;;) {
      if (failedProbeMs(events()) >= PROVIDER_GIVE_UP_MS) {
        ledger.append({ type: "shift_finished", status: "provider-down" });
        return false;
      }
      const waited = await waitWallClock(PROBE_INTERVAL_MS, { sleep, now });
      for (const gap of waited.hostSleeps) {
        ledger.append({ type: "host_slept", from: gap.from, to: gap.to, gapMs: gap.overMs, during: "provider_wait" });
      }
      // A parked file with no session to resume cannot be probed: the sleep is all the wait there is.
      const result: ProbeResult =
        target === null ? { ok: true, detail: "no session to probe; waited one interval", costUsd: 0 } : await probe(target);
      ledger.append({
        type: "provider_wait",
        phase: "probe",
        sessionId: target?.sessionId ?? null,
        ok: result.ok,
        waitMs: waited.elapsedMs,
        detail: result.detail,
      });
      if (result.ok) {
        ledger.append({ type: "provider_wait", phase: "recovered", sessionId: target?.sessionId ?? null, ok: true, waitMs: 0, detail: "probe answered" });
        return true;
      }
    }
  };

  const before = async (file: PlanFile): Promise<"go" | "stop"> => {
    const audit = readAudit(paths, file.slug);
    if (audit !== null && (audit.state === "accepted" || audit.state === "parked")) {
      return "go"; // re-entry after a resume: the step returns its saved result
    }
    const done = finished();
    if (done !== undefined && done.type === "shift_finished") {
      if (done.status === "capped") {
        parkUnstarted(file, "the nightly spend cap was reached earlier tonight");
      }
      return "stop";
    }
    if (providerStreak(events()) >= PROVIDER_DOWN_STREAK && !(await waitForProvider())) {
      return "stop";
    }
    const decision = mayStartFile(events(), config);
    if (!decision.start) {
      parkUnstarted(
        file,
        `spent $${decision.estimatedUsd.toFixed(4)} and one more file is expected to cost $${decision.expectedUsd.toFixed(4)}, which would pass the cap of $${decision.capUsd}`,
      );
      ledger.append({ type: "shift_finished", status: "capped" });
      return "stop";
    }
    return "go";
  };

  const retryProviderParked = async (): Promise<{ tried: string[]; accepted: string[] }> => {
    const tried: string[] = [];
    const accepted: string[] = [];
    const retry = options.retryParked;
    if (retry === undefined) {
      return { tried, accepted };
    }
    for (const file of plan.files) {
      const seen = events();
      const to = typedPath(file.path);
      const parks = seen.filter((event) => event.type === "parked" && event.file === to);
      const last = parks[parks.length - 1];
      const accepted_ = seen.some((event) => event.type === "accepted" && event.file === to);
      const reason = last?.type === "parked" ? last.reason : null;
      const sameParks = parks.filter((event) => event.type === "parked" && event.reason === reason);
      // Once only: a file already retried (two such parks) is left parked.
      if (accepted_ || (reason !== "provider-unavailable" && reason !== "permission-refused") || sameParks.length !== 1) {
        continue;
      }
      // A provider-parked file resumes its session; a permission-refused one gets a fresh session.
      const sessionId = reason === "provider-unavailable" ? lastSession(file.slug) : null;
      const end = seen.find((event) => event.type === "shift_finished");
      if ((reason === "provider-unavailable" && sessionId === null) || (end?.type === "shift_finished" && end.status === "provider-down")) {
        continue;
      }
      if (!mayStartFile(seen, config).start || fileAtCap(seen, config, to)) {
        continue;
      }
      tried.push(file.slug);
      const verdict = await retry({ plan, file, ledger }, sessionId);
      if (verdict.ok) {
        accepted.push(file.slug);
      }
    }
    return { tried, accepted };
  };

  return { before, retryProviderParked };
}

/** The report step with the end-of-night retry in front of it. The workflow graph does not change. */
export function withEndOfNightRetry(reportTool: ToolDefinition, guard: NightGuard): ToolDefinition {
  return {
    ...reportTool,
    execute: async (...args: Parameters<ToolDefinition["execute"]>) => {
      await guard.retryProviderParked();
      return reportTool.execute(...args);
    },
  };
}
