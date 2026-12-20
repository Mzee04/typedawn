import { createSpendBudgetLedger, type OmegaSpendBudgetLedger } from "@future-agi/omega-core";
import type { ShiftConfig } from "./config.ts";
import type { LedgerEvent } from "./ledger.ts";

/**
 * The night's money, from the ledger only.
 *
 * What counts against `nightlySpendCapUsd` is the ESTIMATED cost of every Tirion attempt, whether or not the
 * Claude plan covers it, so the cap means the same thing on the plan and on an API key. `coveredUsd` and
 * `paidUsd` (estimated minus covered) are reported beside it and never lower the total the cap sees.
 */
export interface NightSpend {
  estimatedUsd: number;
  coveredUsd: number;
  paidUsd: number;
}

const MICROS = 1e6;

type SpendEvent = Extract<LedgerEvent, { type: "spend" }>;

/** Each `(sessionId, attempt)` once: a resumed shift may log the same attempt again. The last line wins. */
export function uniqueSpends(events: readonly LedgerEvent[]): SpendEvent[] {
  const seen = new Map<string, SpendEvent>();
  for (const event of events) {
    if (event.type === "spend") {
      seen.set(`${event.sessionId}#${event.attempt}`, event);
    }
  }
  return [...seen.values()];
}

export function totalSpend(spends: readonly SpendEvent[]): NightSpend {
  const estimatedUsd = spends.reduce((sum, event) => sum + event.usd, 0);
  const coveredUsd = spends.reduce((sum, event) => sum + event.coveredUsd, 0);
  return { estimatedUsd, coveredUsd, paidUsd: Math.max(0, estimatedUsd - coveredUsd) };
}

export function nightSpend(ledger: readonly LedgerEvent[]): NightSpend {
  return totalSpend(uniqueSpends(ledger));
}

/** What one Tirion session has cost so far, over every attempt and probe on it. */
export function sessionSpend(ledger: readonly LedgerEvent[], sessionId: string): number {
  return totalSpend(uniqueSpends(ledger).filter((event) => event.sessionId === sessionId)).estimatedUsd;
}

/** What one file has cost (its typed path is the ledger key), failed and parked attempts included. */
export function fileSpend(ledger: readonly LedgerEvent[], file: string): number {
  return totalSpend(uniqueSpends(ledger).filter((event) => event.file === file)).estimatedUsd;
}

/** True when the file's spend so far (every attempt, resume and probe on it) has reached `perFileCapUsd`. */
export function fileAtCap(ledger: readonly LedgerEvent[], config: Pick<ShiftConfig, "perFileCapUsd">, file: string): boolean {
  // Rounded to a micro-dollar, the unit Tirion reports, so float sums do not hide a spend that equals the cap.
  return Math.round(fileSpend(ledger, file) * MICROS) >= Math.round(config.perFileCapUsd * MICROS);
}

/** The mean cost of the night's accepted files so far; `perFileCapUsd` before the first one. */
export function expectedFileCostUsd(ledger: readonly LedgerEvent[], config: Pick<ShiftConfig, "perFileCapUsd">): number {
  const accepted = new Set<string>();
  for (const event of ledger) {
    if (event.type === "accepted" && event.file !== undefined) {
      accepted.add(event.file);
    }
  }
  if (accepted.size === 0) {
    return config.perFileCapUsd;
  }
  let sum = 0;
  for (const file of accepted) {
    sum += fileSpend(ledger, file);
  }
  return sum / accepted.size;
}

export interface StartDecision {
  start: boolean;
  estimatedUsd: number;
  expectedUsd: number;
  capUsd: number;
}

/** Before a file starts: if what is spent plus one expected file would pass the nightly cap, do not start it. */
export function mayStartFile(
  ledger: readonly LedgerEvent[],
  config: Pick<ShiftConfig, "nightlySpendCapUsd" | "perFileCapUsd">,
): StartDecision {
  const estimatedUsd = nightSpend(ledger).estimatedUsd;
  const expectedUsd = expectedFileCostUsd(ledger, config);
  return {
    start: estimatedUsd + expectedUsd <= config.nightlySpendCapUsd,
    estimatedUsd,
    expectedUsd,
    capUsd: config.nightlySpendCapUsd,
  };
}

/**
 * Tirion's `session_cost_cap_usd` for one file's session: the smaller of `perFileCapUsd` and what is left of
 * the nightly cap. A session's cap counts everything the session has cost, earlier attempts and probes
 * included, so a resumed session is capped at what it has spent plus what the night has left. Rounded
 * down to a micro-dollar; `null` session means a new one.
 */
export function sessionCapUsd(
  ledger: readonly LedgerEvent[],
  config: Pick<ShiftConfig, "nightlySpendCapUsd" | "perFileCapUsd">,
  sessionId: string | null,
): { capUsd: number; spentUsd: number; roomUsd: number } {
  const spentUsd = sessionId === null ? 0 : sessionSpend(ledger, sessionId);
  const left = Math.max(0, config.nightlySpendCapUsd - nightSpend(ledger).estimatedUsd);
  const capUsd = Math.floor(Math.min(config.perFileCapUsd, spentUsd + left) * MICROS) / MICROS;
  return { capUsd, spentUsd, roomUsd: Math.max(0, capUsd - spentUsd) };
}

/**
 * Per-turn bounds for Tirion's `[limits]`. The session-06 runs cost $0.04 to $0.11 an attempt (a handful of
 * requests: read the file, edit it, run one or two typechecks and a lint), so these leave about three times
 * that room and still stop a loop long before the dollar cap does. (The ledger keeps no step counts; the
 * numbers are a judgement from those costs.)
 */
export const MAX_MODEL_REQUESTS_PER_TURN = 60;
export const MAX_TOOL_CALLS_PER_TURN = 80;

export interface NightLimits {
  sessionCostCapUsd: number;
  maxModelRequestsPerTurn: number;
  maxToolCallsPerTurn: number;
}

export function nightLimits(
  ledger: readonly LedgerEvent[],
  config: Pick<ShiftConfig, "nightlySpendCapUsd" | "perFileCapUsd">,
  sessionId: string | null,
): NightLimits {
  return {
    sessionCostCapUsd: sessionCapUsd(ledger, config, sessionId).capUsd,
    maxModelRequestsPerTurn: MAX_MODEL_REQUESTS_PER_TURN,
    maxToolCallsPerTurn: MAX_TOOL_CALLS_PER_TURN,
  };
}

/**
 * Omega's own model calls. The shift uses only `echoModel()`, which Omega prices at zero, so this ledger
 * stays at zero all night. It carries the same cap so that a later model call, wrapped with
 * `createSpendBudgetedModelProvider(provider, ledger)`, cannot slip past the cap unseen.
 */
export function createOmegaSpendLedger(config: Pick<ShiftConfig, "nightlySpendCapUsd">): OmegaSpendBudgetLedger {
  return createSpendBudgetLedger({ id: "typedawn-night", policy: { maxRunUsd: config.nightlySpendCapUsd, mode: "block" } });
}
