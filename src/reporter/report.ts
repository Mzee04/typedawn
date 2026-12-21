import { writeJsonAtomic, writeTextAtomic } from "../atomic.ts";
import { isAbsolute, relative } from "node:path";
import type { ShiftStatus } from "../ledger.ts";
import type { RunPaths } from "../paths.ts";
import { loadPlan } from "../plan.ts";
import { readFacts, type Facts, type FileFacts } from "./facts.ts";
import { planGroups, type PrGroup } from "./groups.ts";
import { duration, percent, plural, proofSummary, usd } from "./text.ts";

/** What a person should do about a parked file, by reason code. */
export function nextStep(file: FileFacts): string {
  if (/declare/i.test(file.parkDetail ?? "")) {
    return "this target's Babel cannot compile `declare` fields; enable `allowDeclareFields` or type this class by hand.";
  }
  switch (file.parkReason) {
    case "runtime-change":
      return "typing this file would change what it does at run time (enum, namespace, parameter property or decorator); type it by hand.";
    case "retry-cap":
      return "Tirion could not satisfy the checks in the allowed attempts; read the last error and fix the file by hand, or rerun the night.";
    case "tirion-timeout":
      return "Tirion ran out of time on this file; rerun with a longer `fileTimeoutMs` or type it by hand.";
    case "tirion-failed":
      return "Tirion failed before finishing; check its session, then rerun the night.";
    case "provider-unavailable":
      return "the model provider was down; rerun `typedawn shift --night <id>` once it is back.";
    case "spend-cap":
      return "the spend cap stopped work on this file; raise the cap or rerun tomorrow night.";
    case "needs-human":
      return "the checks cannot decide this one; a person has to review it.";
    case "permission-refused":
      return "rerun the night; if it keeps happening, add a named deny for that command in the night rules (`READ_SHELL_DENIES` in `src/converter/night-rules.ts`).";
    default:
      return "read the last error, then fix the file by hand or rerun the night.";
  }
}

function plainReason(reason: string | null): string {
  switch (reason) {
    case "runtime-change":
      return "typing it would change runtime behaviour";
    case "retry-cap":
      return "still failing the checks after the retries";
    case "tirion-timeout":
      return "Tirion timed out";
    case "tirion-failed":
      return "Tirion failed";
    case "provider-unavailable":
      return "the model provider was unavailable";
    case "spend-cap":
      return "the spend cap was reached";
    case "needs-human":
      return "needs a person";
    case "permission-refused":
      return "Tirion kept trying a shell command the night rules do not allow";
    default:
      return reason ?? "unknown";
  }
}

/** The one line of a long error that names the problem, whole (cut at a word with an ellipsis only when very long). */
export function errorLine(detail: string, max = 300): string {
  const lines = detail.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  const line = lines.find((candidate) => /^(error|permission)\b/i.test(candidate)) ?? lines[0] ?? "none recorded";
  if (line.length <= max) {
    return line;
  }
  const cut = line.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max / 2))}...`;
}

/** Why a file was parked, in plain words. */
function whyText(file: FileFacts, line: string): string {
  if (file.parkReason === "permission-refused") {
    const command = line.replace(/^permission:\s*/i, "");
    return `Tirion kept trying a shell command the night rules don't allow (\`${command}\`) (\`permission-refused\`).`;
  }
  return `${plainReason(file.parkReason)} (\`${file.parkReason ?? "unknown"}\`).`;
}

/** `17:04 WAT (16:04 UTC)`: local time with the zone name, then UTC; the date is added when it differs from `baseIso`'s day. */
export function localTime(iso: string | null, timeZone?: string, baseIso?: string | null): string {
  const date = iso === null ? new Date(Number.NaN) : new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso ?? "an unknown time";
  }
  const zone = timeZone === undefined ? {} : { timeZone };
  const clock = new Intl.DateTimeFormat("en-GB", { ...zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  const name = new Intl.DateTimeFormat("en-US", { ...zone, timeZoneName: "short" }).formatToParts(date).find((part) => part.type === "timeZoneName")?.value ?? "";
  const day = (value: Date) => new Intl.DateTimeFormat("en-CA", { ...zone }).format(value);
  const base = baseIso === undefined || baseIso === null ? null : new Date(baseIso);
  const dated = base !== null && !Number.isNaN(base.getTime()) && day(base) !== day(date) ? `${day(date)} ` : "";
  return `${dated}${clock} ${name} (${iso?.slice(11, 16)} UTC)`;
}

/** Where the run's files are, relative to the repo root (a path outside it stays absolute). */
export interface ReportLocations {
  ledger: string;
  filesDir: string;
}

export function reportLocations(paths: RunPaths, rootDir: string = process.cwd()): ReportLocations {
  const show = (path: string) => {
    const rel = relative(rootDir, path);
    return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? path : rel;
  };
  return { ledger: show(paths.ledger), filesDir: show(paths.filesDir) };
}

export interface ReportOptions {
  /** Real run paths for "How to check it"; without them the real-night `runs/<night>` layout is assumed. */
  locations?: ReportLocations;
  /** An IANA zone for local times (tests); default is the machine's. */
  timeZone?: string;
}

function statusLine(facts: Facts): string {
  const t = facts.time;
  const clean = t.kills.value === 0 && t.resumes.value === 0 && t.waitMs === 0;
  const bits = [plural(t.kills.value, "kill"), plural(t.resumes.value, "resume"), `${duration(t.waitMs)} waiting`];
  return `${clean ? "The night ran clean" : "The night did not run clean"} (${bits.join(", ")}); shift status: ${facts.shift.status}.`;
}

function acceptedLines(files: readonly FileFacts[]): string[] {
  return files
    .filter((f) => f.status === "accepted")
    .map((f) => `- \`${f.to}\`${f.renameOnly ? " (rename only)" : ""}: ${proofSummary([f])}`);
}

export function formatMorningReport(night: string, facts: Facts, groups: readonly PrGroup[] = [], reportOptions: ReportOptions = {}): string {
  const c = facts.counts;
  const locations = reportOptions.locations ?? { ledger: `runs/${night}/ledger.jsonl`, filesDir: `runs/${night}/files` };
  const at = (iso: string | null) => localTime(iso, reportOptions.timeZone, facts.time.firstTs);
  const s = facts.spend;
  const t = facts.time;
  const statusSuffix = facts.shift.detail !== null ? ` (${facts.shift.detail})` : "";
  const lines: string[] = [`# TypeDawn morning report ${night}`, "", `Shift status: ${facts.shift.status}${statusSuffix}`, ""];
  if (facts.shift.status === "signed-out") {
    lines.push(
      "## The provider sign-in expired",
      "",
      `The Claude sign-in that Tirion uses expired at ${at(t.lastTs)}. The shift stopped there instead of parking the rest of the night's files; the file in flight was put back as not done.`,
      "",
      "How to fix it: run `claude auth login`, then run the same night again (`node src/cli.ts shift --night " + night + "`). Waiting does not help.",
      "",
    );
  }
  lines.push("## Summary", "");
  lines.push(
    `1. Typed ${c.typed.value} of ${plural(c.planned.value, "planned file")}; ${c.renameOnly.value} accepted as a rename only.`,
    `2. Ready to review: ${c.accepted.value} accepted ${c.accepted.value === 1 ? "file" : "files"}.`,
    `3. Needs a person: ${c.parked.value} parked, ${c.notReached.value} not reached.`,
    `4. Cost: ${usd(s.total.estimatedUsd)} estimated, ${usd(s.total.coveredUsd)} covered by the plan, ${usd(s.total.paidUsd)} paid, cap ${usd(s.capUsd)}.`,
    `5. ${statusLine(facts)}`,
    "",
    "## Ready to review",
    "",
  );
  const byPath = new Map(facts.files.map((f) => [f.path, f]));
  const ready = groups
    .map((group) => ({ group, files: group.files.map((file) => byPath.get(file.path) as FileFacts) }))
    .filter(({ files }) => files.some((f) => f.status === "accepted"));
  if (ready.length === 0) {
    lines.push(c.accepted.value === 0 ? "Nothing was accepted." : "No folder group has accepted files.", "");
  }
  for (const { group, files } of ready) {
    const complete = files.every((f) => f.status === "accepted");
    lines.push(`### ${group.branch}${complete ? "" : " (not every file accepted: no PR branch)"}`, "", ...acceptedLines(files), "");
  }

  lines.push("## Needs a person", "");
  const parked = facts.files.filter((f) => f.status === "parked");
  if (parked.length === 0) {
    lines.push("No file is parked.", "");
  }
  for (const file of parked) {
    const last = file.rejects[file.rejects.length - 1];
    const error = errorLine(file.parkDetail ?? (last === undefined ? "none recorded" : last.errors.join("\n")));
    lines.push(
      `### \`${file.path}\``,
      "",
      `- Why: ${whyText(file, error)}`,
      `- Attempts: ${file.attempts}, rejects: ${file.rejects.length}.`,
      `- Last error: \`${error}\``,
      `- Next step: ${nextStep(file)}`,
      "",
    );
  }
  if (c.notReached.value > 0) {
    lines.push(`${plural(c.notReached.value, "file")} not reached: ${facts.files.filter((f) => f.status === "not-reached").map((f) => `\`${f.path}\``).join(", ")}.`, "");
  }

  lines.push("## What happened overnight", "", `- Start: ${t.firstTs === null ? "no events" : at(t.firstTs)}.`);
  const timeline = [
    ...t.killed.map((k) => ({ seq: k.seq, text: `${at(k.ts)}: killed by ${k.signal} during ${k.phase}${k.file === null ? "" : ` on \`${k.file}\``}` })),
    ...t.resumed.map((r) => ({ seq: r.seq, text: `${at(r.ts)}: resumed with ${plural(r.completed, "file")} done${r.redo === null ? "" : `, redoing \`${r.redo}\``}` })),
    ...t.hostSlept.map((h) => ({ seq: h.seq, text: `${at(h.ts)}: the host slept from ${at(h.from)} to ${at(h.to)} (${duration(h.gapMs)} suspended, during ${h.during.replace("_", " ")})` })),
    ...t.waits.map((w) => ({ seq: w.seq, text: `${at(w.ts)}: ${w.kind} wait, ${duration(w.waitMs)} (${w.detail})` })),
  ].sort((a, b) => a.seq - b.seq);
  lines.push(...timeline.map((event) => `- ${event.text}.`));
  lines.push(`- Finish: ${t.lastTs === null ? "no events" : at(t.lastTs)} (${facts.shift.status}${facts.shift.detail !== null ? `: ${facts.shift.detail}` : ""}).`);
  if (t.redone.length > 0) {
    lines.push(`- Redone after a kill: ${t.redone.map((f) => `\`${f}\``).join(", ")}.`);
  }
  lines.push(
    `- Wall time ${duration(t.wallMs)}: working ${duration(t.workMs)}, waiting ${duration(t.waitMs)} (quota ${duration(t.quotaWaitMs)}, provider ${duration(t.providerWaitMs)}, provider retries ${duration(t.providerRetryMs)})${t.sleepMs > 0 ? `, sleeping ${duration(t.sleepMs)}` : ""}.`,
    "",
    "## Numbers",
    "",
  );
  const b = facts.types.before;
  const a = facts.types.after;
  lines.push(
    "| | Before | After |",
    "| --- | --- | --- |",
    `| JS files | ${b.jsFiles} | ${a.jsFiles} |`,
    `| TS files | ${b.tsFiles} | ${a.tsFiles} |`,
    `| typed file share | ${percent(b.typedFileShare)} | ${percent(a.typedFileShare)} |`,
    `| \`any\` | ${b.anyCount} | ${a.anyCount} |`,
    `| suppressions | ${b.suppressions} | ${a.suppressions} |`,
    "",
  );
  if (facts.types.unmeasuredFiles > 0) {
    lines.push(`${plural(facts.types.unmeasuredFiles, "accepted file")} not measured; ${facts.types.unmeasuredFiles === 1 ? "its" : "their"} \`any\` and suppressions are not in the After column.`, "");
  }
  lines.push(
    "| Files | Count |",
    "| --- | --- |",
    `| planned | ${c.planned.value} |`,
    `| accepted | ${c.accepted.value} |`,
    `| parked | ${c.parked.value} |`,
    `| not reached | ${c.notReached.value} |`,
    `| attempts | ${c.attempts.value} |`,
    `| rejected attempts | ${c.rejects.value} |`,
    `| retries | ${c.retries.value} |`,
    `| kills | ${t.kills.value} |`,
    `| resumes | ${t.resumes.value} |`,
    "",
  );
  const reasons = Object.entries(c.parkedByReason);
  if (reasons.length > 0) {
    lines.push("Parked by reason:", ...reasons.map(([reason, fact]) => `- ${reason}: ${fact.value}`), "");
  }
  const byCheck = Object.entries(c.rejectsByCheck);
  if (byCheck.length > 0) {
    lines.push("Rejects by check:", ...byCheck.map(([check, fact]) => `- ${check}: ${fact.value}`), "");
  }
  lines.push(
    `Spend: ${usd(s.total.estimatedUsd)} estimated, ${usd(s.total.coveredUsd)} plan-covered, ${usd(s.total.paidUsd)} paid, against a nightly cap of ${usd(s.capUsd)}; ${s.inputTokens} input and ${s.outputTokens} output tokens.`,
    ...s.perFile.map((row) => `- \`${row.file}\`: ${usd(row.spend.estimatedUsd)} estimated, ${usd(row.spend.paidUsd)} paid`),
    "",
  );
  const sonar = facts.sonar;
  if (sonar.happened) {
    lines.push(
      `Sonar loop: ${sonar.findings.value} findings, ${sonar.rejects.value} rejects caused by Sonar, ${sonar.fixedFiles.value.length} files fixed afterwards, ${sonar.parkedFiles.value.length} files parked after a Sonar reject.`,
    );
  }
  if (sonar.skipped.value > 0) {
    lines.push(`Sonar check skipped ${sonar.skipped.value} times: ${sonar.skippedReasons.join(", ")}.${sonar.happened ? "" : " There was no Sonar loop."}`);
  } else if (!sonar.happened) {
    lines.push("The Sonar check did not run and no skip was recorded; there was no Sonar loop.");
  }
  for (const skip of facts.skippedChecks) {
    lines.push(`Check \`${skip.check}\` skipped ${skip.count} times: ${skip.reason}.`);
  }
  lines.push(
    "",
    "## How to check it",
    "",
    `- Read the ledger: \`less ${locations.ledger}\` (\`report.json\` lists the \`seq\` numbers behind each number).`,
    `- One file's audit: \`${locations.filesDir}/<slug>.json\`.`,
    `- Rerun one file's proof: check out its branch \`typedawn/${night}/<group>\` in the target, then run the target's typecheck and the file's tests.`,
    `- Regenerate this report: \`node src/cli.ts report --night ${night}\`.`,
    "",
  );
  return lines.join("\n");
}

/** Writes `morning-report.md` and `report.json` (the facts, for the live page) and returns the text. */
export function writeMorningReport(night: string, paths: RunPaths, status?: ShiftStatus, rootDir: string = process.cwd()): string {
  const facts = readFacts(paths, status);
  const text = formatMorningReport(night, facts, planGroups(loadPlan(paths.plan)), { locations: reportLocations(paths, rootDir) });
  writeTextAtomic(paths.report, text);
  writeJsonAtomic(paths.reportJson, facts);
  return text;
}
