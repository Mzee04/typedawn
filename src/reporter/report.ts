import { writeTextAtomic } from "../atomic.ts";
import { readLedger, type LedgerEvent, type ShiftStatus } from "../ledger.ts";
import type { RunPaths } from "../paths.ts";
import { nightSpend } from "../spend.ts";

export interface ReportCounts {
  planned: number;
  accepted: number;
  parked: number;
  /** Files with no terminal event yet. */
  open: number;
  rejectedAttempts: number;
  retries: number;
  killed: number;
  resumed: number;
  redelivered: number;
  parkReasons: Record<string, number>;
  status: ShiftStatus | "unfinished";
  estimatedUsd: number;
  paidUsd: number;
}

/** Counts from the ledger alone; the real Reporter replaces the text, not these numbers. */
export function countLedger(events: readonly LedgerEvent[]): ReportCounts {
  const surveyed = events.filter((event) => event.type === "surveyed");
  const planned = surveyed.length === 0 ? 0 : (surveyed[surveyed.length - 1] as Extract<LedgerEvent, { type: "surveyed" }>).planned;
  const last = new Map<string, "accepted" | "parked">();
  const parkReasons: Record<string, number> = {};
  for (const event of events) {
    if (event.file === undefined) {
      continue;
    }
    if (event.type === "accepted") {
      last.set(event.file, "accepted");
    } else if (event.type === "parked" && last.get(event.file) !== "accepted") {
      last.set(event.file, "parked");
    }
  }
  const lastReason = new Map<string, string>();
  for (const event of events) {
    if (event.type === "parked" && event.file !== undefined && last.get(event.file) === "parked") {
      lastReason.set(event.file, event.reason);
    }
  }
  for (const reason of lastReason.values()) {
    parkReasons[reason] = (parkReasons[reason] ?? 0) + 1;
  }
  const finished = events.filter((event) => event.type === "shift_finished");
  const end = finished[finished.length - 1];
  const spend = nightSpend(events);
  const states = [...last.values()];
  const accepted = states.filter((state) => state === "accepted").length;
  const parked = states.filter((state) => state === "parked").length;
  return {
    planned,
    accepted,
    parked,
    open: Math.max(0, planned - accepted - parked),
    rejectedAttempts: events.filter((event) => event.type === "rejected").length,
    retries: events.filter((event) => event.type === "retry").length,
    killed: events.filter((event) => event.type === "killed").length,
    resumed: events.filter((event) => event.type === "resumed").length,
    redelivered: events.filter((event) => event.type === "redelivered").length,
    parkReasons,
    status: end?.type === "shift_finished" ? end.status : "unfinished",
    estimatedUsd: spend.estimatedUsd,
    paidUsd: spend.paidUsd,
  };
}

export function formatMorningReport(night: string, counts: ReportCounts): string {
  const reasons = Object.entries(counts.parkReasons).sort(([a], [b]) => a.localeCompare(b));
  const lines = [
    `# TypeDawn morning report ${night}`,
    "",
    `Shift status: ${counts.status}`,
    "",
    "| Count | Files |",
    "| --- | --- |",
    `| planned | ${counts.planned} |`,
    `| accepted | ${counts.accepted} |`,
    `| parked | ${counts.parked} |`,
    `| not reached | ${counts.open} |`,
    `| rejected attempts | ${counts.rejectedAttempts} |`,
    `| retries | ${counts.retries} |`,
    `| kills | ${counts.killed} |`,
    `| resumes | ${counts.resumed} |`,
    `| redeliveries | ${counts.redelivered} |`,
    "",
    `Tirion spend: $${counts.estimatedUsd.toFixed(4)} estimated, $${counts.paidUsd.toFixed(4)} paid.`,
  ];
  if (reasons.length > 0) {
    lines.push("", "Park reasons:", ...reasons.map(([reason, count]) => `- ${reason}: ${count}`));
  }
  return `${lines.join("\n")}\n`;
}

/** Writes `morning-report.md` from the ledger and returns its text. A minimal version; the full Reporter comes later. */
export function writeMorningReport(night: string, paths: RunPaths, status?: ShiftStatus): string {
  const counts = countLedger(readLedger(paths.ledger).events);
  // The report step runs before the shift writes `shift_finished`, so it may name the status it is about to get.
  const text = formatMorningReport(night, status !== undefined && counts.status === "unfinished" ? { ...counts, status } : counts);
  writeTextAtomic(paths.report, text);
  return text;
}
