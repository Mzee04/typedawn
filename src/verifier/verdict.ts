import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeJsonAtomic } from "../atomic.ts";
import type { ShiftConfig } from "../config.ts";
import { writeNightSettings } from "../converter/night-rules.ts";
import { buildTaskText, permissionRefusedMessage } from "../converter/prompt.ts";
import { fileAtCap, nightLimits } from "../spend.ts";
import { readLedger } from "../ledger.ts";
import { runTirion, type TirionResult } from "../converter/tirion.ts";
import { prepareWorktree, type PreparedWorktree } from "../converter/worktree.ts";
import type { Exec } from "../exec.ts";
import type { CheckName, Ledger, ParkReason } from "../ledger.ts";
import { auditFilePath, type RunPaths } from "../paths.ts";
import type { Verdict } from "../handoff/mailbox.ts";
import type { FileContext, VerifyFn, WorkFn } from "../shift/file-step.ts";
import { checkCompile } from "./compile.ts";
import { checkLint } from "./lint.ts";
import { checkSonar } from "./sonar.ts";
import { checkTests } from "./tests.ts";
import { checkTsc } from "./tsc.ts";
import { checkTypesOnly } from "./types-only.ts";
import type { CheckContext, CheckFn, CheckOutcome, SonarSettings } from "./types.ts";
import { CHECK_ORDER } from "./types.ts";

const IDENTITY = ["-c", "user.name=TypeDawn", "-c", "user.email=typedawn@users.noreply.github.com"];

export const DEFAULT_CHECKS: Record<CheckName, CheckFn> = {
  "types-only": checkTypesOnly,
  compile: checkCompile,
  tsc: checkTsc,
  lint: checkLint,
  tests: checkTests,
  sonar: checkSonar,
};

export type ChecksResult =
  | { verdict: "accept"; proofSeqs: number[]; checks: string[] }
  | { verdict: "reject"; check: CheckName; messages: string[]; proofSeqs: number[]; checks: string[] }
  | { verdict: "park"; reason: ParkReason; check: CheckName; messages: string[]; proofSeqs: number[]; checks: string[] };

/** Runs the checks in order and stops at the first failure. Each one writes its `proof` (or `check_skipped`) line. */
export async function runChecks(
  context: CheckContext,
  ledger: Ledger,
  checks: Record<CheckName, CheckFn> = DEFAULT_CHECKS,
): Promise<ChecksResult> {
  const proofSeqs: number[] = [];
  const done: string[] = [];
  for (const name of CHECK_ORDER) {
    const outcome: CheckOutcome = await checks[name](context);
    if (outcome.status === "skipped") {
      proofSeqs.push(ledger.append({ type: "check_skipped", file: context.file, check: name, reason: outcome.reason }).seq);
      done.push(`${name}:skipped(${outcome.reason})`);
      continue;
    }
    const ok = outcome.status === "pass";
    proofSeqs.push(ledger.append({ type: "proof", file: context.file, check: name, ok, detail: outcome.detail }).seq);
    done.push(`${name}:${ok ? "pass" : outcome.status}`);
    if (outcome.status === "reject") {
      return { verdict: "reject", check: name, messages: outcome.messages, proofSeqs, checks: done };
    }
    if (outcome.status === "park") {
      return { verdict: "park", reason: outcome.reason, check: name, messages: outcome.messages, proofSeqs, checks: done };
    }
  }
  return { verdict: "accept", proofSeqs, checks: done };
}

export interface AuditAttempt {
  attempt: number;
  sessionId: string | null;
  costUsd: number;
  checks: string[];
  rejectedCheck: CheckName | null;
  messages: string[];
  verdict: "pending" | "accepted" | "rejected" | "parked";
}

export type AuditState = "renamed" | "typing" | "verifying" | "rejected" | "accepted" | "parked";

export interface FileAudit {
  slug: string;
  path: string;
  to: string;
  state: AuditState;
  attempts: AuditAttempt[];
  verdict: "accepted" | "parked" | null;
  parkReason: ParkReason | null;
  commit: string | null;
  /** Accepted as the rename alone: Tirion changed nothing and the checks passed. */
  renameOnly?: boolean;
  summary: string;
  evidenceSeqs: number[];
  totalCostUsd: number;
  startedAt: string;
  finishedAt: string | null;
}

export function readAudit(paths: RunPaths, slug: string): FileAudit | null {
  const path = auditFilePath(paths, slug);
  if (!existsSync(path)) {
    return null;
  }
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  return typeof value === "object" && value !== null && (value as FileAudit).slug === slug ? (value as FileAudit) : null;
}

export function writeAudit(paths: RunPaths, audit: FileAudit): void {
  const path = auditFilePath(paths, audit.slug);
  mkdirSync(dirname(path), { recursive: true });
  writeJsonAtomic(path, audit);
}

export interface ConvertInput {
  attempt: number;
  /** The exact Verifier messages from the previous attempt. */
  rejection?: string;
  /** Resume this Tirion session. */
  sessionId: string | null;
}

/** One Converter attempt: the real one runs Tirion; tests pass a fake. */
export type ConvertFn = (input: ConvertInput) => Promise<TirionResult>;

export interface FileWorkersOptions {
  exec: Exec;
  config: ShiftConfig;
  paths: RunPaths;
  /** Replaces the real Tirion run (tests). */
  convert?: (prepared: PreparedWorktree, context: FileContext) => ConvertFn;
  checks?: Record<CheckName, CheckFn>;
  retryCap?: number;
  sonar?: SonarSettings;
  /** Extra environment for the verifier's tools and for Tirion (tests). */
  env?: Record<string, string>;
  now?: () => Date;
  typecheckKeys?: ReadonlySet<string>;
  /** Passed to `runTirion` (tests). */
  tirion?: Partial<Pick<Parameters<typeof runTirion>[0], "sleep" | "confineShell" | "graceMs">>;
}

interface Pending {
  prepared: PreparedWorktree;
  first: TirionResult;
  convert: ConvertFn;
  audit: FileAudit;
  /** Attempts already made before this run of the file (a retry of a parked file resumes after them). */
  base: number;
}

/** The real directory the worktree's `node_modules` symlink points to; undefined when there is none. */
function realNodeModules(worktree: string): string | undefined {
  try {
    return realpathSync(join(worktree, "node_modules"));
  } catch {
    return undefined;
  }
}

export function tirionConvert(options: FileWorkersOptions, context: FileContext, prepared: PreparedWorktree): ConvertFn {
  return (input) =>
    runTirion({
      config: options.config,
      paths: options.paths,
      ledger: context.ledger,
      file: prepared.to,
      worktree: prepared.worktree,
      attempt: input.attempt,
      taskText: buildTaskText({
        file: prepared.to,
        typecheckCommands: options.config.typecheckCommands,
        toolchain: context.plan.baselines.toolchain,
        ...(realNodeModules(prepared.worktree) === undefined ? {} : { nodeModulesPath: realNodeModules(prepared.worktree) as string }),
        ...(input.rejection === undefined ? {} : { rejection: input.rejection }),
      }),
      sessionId: input.sessionId,
      ...(options.env === undefined ? {} : { env: options.env }),
      ...options.tirion,
    });
}

async function commit(exec: Exec, prepared: PreparedWorktree, sessionId: string | null): Promise<{ commit: string; diffStat: string }> {
  const run = async (args: string[]) => {
    const result = await exec("git", args, { cwd: prepared.worktree });
    if (result.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed in ${prepared.worktree}: ${result.stderr.trim()}`);
    }
    return result.stdout.trim();
  };
  await run(["add", "--", prepared.to]);
  await run([
    ...IDENTITY,
    "commit",
    "-m",
    `TypeDawn: add types to ${prepared.to}`,
    "-m",
    `Tirion session: ${sessionId ?? "unknown"}`,
  ]);
  return { commit: await run(["rev-parse", "HEAD"]), diffStat: await run(["diff", "--stat", "HEAD~1", "HEAD"]) };
}

/**
 * The real work and verify functions for the file step. `work` renames the file and runs the first
 * Converter attempt; `verify` runs the checks and, on a reject, the retry loop (Converter resumes the same
 * Tirion session with the exact messages), then commits on accept or parks.
 */
export function createFileWorkers(options: FileWorkersOptions): {
  work: WorkFn;
  verify: VerifyFn;
  retryParked: (context: FileContext, sessionId: string | null) => Promise<Verdict>;
} {
  const now = options.now ?? (() => new Date());
  const pending = new Map<string, Pending>();
  const terminal = new Map<string, FileAudit>();
  /** Files parked `provider-unavailable` that are being run once more, resuming their session. */
  const resuming = new Map<string, { attempt: number; sessionId: string | null }>();

  const save = (audit: FileAudit, state: AuditState) => {
    audit.state = state;
    audit.totalCostUsd = audit.attempts.reduce((sum, attempt) => sum + attempt.costUsd, 0);
    writeAudit(options.paths, audit);
  };

  const work: WorkFn = async (context) => {
    const { file, ledger } = context;
    const existing = readAudit(options.paths, file.slug);
    if (existing !== null && (existing.state === "accepted" || existing.state === "parked")) {
      terminal.set(file.slug, existing);
      return { summary: existing.summary };
    }
    const resumeFrom = resuming.get(file.slug);
    resuming.delete(file.slug);
    const prepared = await prepareWorktree({
      exec: options.exec,
      targetPath: options.config.targetPath,
      workRoot: options.config.workRoot,
      night: context.plan.night,
      slug: file.slug,
      file: file.path,
      headSha: context.plan.target.headSha,
      ledger,
    });
    writeNightSettings(
      prepared.worktree,
      prepared.to,
      options.config.typecheckCommands,
      nightLimits(readLedger(ledger.path).events, options.config, resumeFrom?.sessionId ?? null),
    );
    const audit: FileAudit = resumeFrom === undefined ? {
      slug: file.slug,
      path: file.path,
      to: prepared.to,
      state: "renamed",
      attempts: [],
      verdict: null,
      parkReason: null,
      commit: null,
      summary: "",
      evidenceSeqs: [],
      totalCostUsd: 0,
      startedAt: now().toISOString(),
      finishedAt: null,
    } : { ...(existing as FileAudit), state: "renamed", verdict: null, parkReason: null, finishedAt: null, evidenceSeqs: [], summary: "" };
    save(audit, "renamed");
    const convert = (options.convert ?? ((p, c) => tirionConvert(options, c, p)))(prepared, context);
    const base = resumeFrom === undefined ? 0 : resumeFrom.attempt - 1;
    const attempt = base + 1;
    if (resumeFrom !== undefined) {
      ledger.append({ type: "retry", file: prepared.to, attempt, resumeSession: resumeFrom.sessionId });
    }
    audit.attempts.push(newAttempt(attempt));
    save(audit, "typing");
    const first = await convert({ attempt, sessionId: resumeFrom?.sessionId ?? null });
    recordTirion(audit, attempt, first);
    save(audit, "verifying");
    pending.set(file.slug, { prepared, first, convert, audit, base });
    const summary = first.ok ? `typed ${prepared.to} (session ${first.sessionId})` : `Tirion failed on ${prepared.to}: ${first.detail}`;
    audit.summary = summary;
    return { summary };
  };

  const verify: VerifyFn = async (context) => {
    const { file, ledger, plan } = context;
    const done = terminal.get(file.slug);
    if (done !== undefined) {
      return { ok: done.verdict === "accepted", summary: done.summary, evidenceSeqs: done.evidenceSeqs };
    }
    const job = pending.get(file.slug);
    if (job === undefined) {
      throw new Error(`verify called for ${file.slug} before its work step`);
    }
    const { prepared, audit, convert, base } = job;
    const retryCap = options.retryCap ?? plan.caps.retryCap;
    const checkContext: CheckContext = {
      exec: options.exec,
      config: options.config,
      worktree: prepared.worktree,
      file: prepared.to,
      originalPath: file.path,
      headSha: plan.target.headSha,
      planFile: file,
      toolchain: plan.baselines.toolchain,
      baseline: {
        typecheckErrors: plan.baselines.typecheck.errors,
        ...(options.typecheckKeys === undefined ? {} : { typecheckKeys: options.typecheckKeys }),
      },
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.sonar === undefined ? {} : { sonar: options.sonar }),
    };
    const evidence: number[] = [];
    const finish = (verdict: "accepted" | "parked", ok: boolean, summary: string, extra: Partial<FileAudit>): Verdict => {
      audit.verdict = verdict;
      audit.summary = summary;
      audit.evidenceSeqs = evidence;
      audit.finishedAt = now().toISOString();
      Object.assign(audit, extra);
      save(audit, verdict);
      return { ok, summary, evidenceSeqs: evidence };
    };
    const park = (reason: ParkReason, detail: string): Verdict => {
      const current = audit.attempts[audit.attempts.length - 1];
      if (current !== undefined) {
        current.verdict = "parked";
      }
      evidence.push(ledger.append({ type: "parked", file: prepared.to, reason, detail }).seq);
      return finish("parked", false, `parked (${reason}): ${detail}`, { parkReason: reason });
    };

    let result = job.first;
    /** Resumes the same Tirion session as the next attempt, with `rejection` as the message. */
    const resumeWith = async (attempt: number, rejection: string): Promise<void> => {
      const resumeSession = result.sessionId;
      evidence.push(ledger.append({ type: "retry", file: prepared.to, attempt: attempt + 1, resumeSession }).seq);
      audit.attempts.push(newAttempt(attempt + 1));
      save(audit, "typing");
      result = await convert({ attempt: attempt + 1, rejection, sessionId: resumeSession });
      recordTirion(audit, attempt + 1, result);
      save(audit, "verifying");
    };
    for (let attempt = base + 1; ; attempt += 1) {
      if (!result.ok) {
        // A refused shell command is retried like a rejection (it counts toward the retry cap), with guidance.
        if (result.reason === "permission-refused" && attempt - base <= retryCap) {
          if (fileAtCap(readLedger(ledger.path).events, options.config, prepared.to)) {
            return park("spend-cap", `${prepared.to} has reached its per-file cap of $${options.config.perFileCapUsd}; not retried`);
          }
          await resumeWith(attempt, permissionRefusedMessage(result.detail.replace(/^permission:\s*/, ""), realNodeModules(prepared.worktree)));
          continue;
        }
        return park(result.reason, result.detail);
      }
      const current = audit.attempts[attempt - 1] ?? newAttempt(attempt);
      const human = needsHuman(result.finalText);
      if (human !== null) {
        current.messages = [human];
        return park("needs-human", human);
      }
      const changed = await options.exec("git", ["status", "--porcelain", "--", prepared.to], { cwd: prepared.worktree });
      const renameOnly = changed.stdout.trim() === "";
      const outcome: ChecksResult = await runChecks(checkContext, ledger, options.checks);
      evidence.push(...outcome.proofSeqs);
      current.checks = outcome.checks;
      if (outcome.verdict === "accept") {
        current.verdict = "accepted";
        if (renameOnly) {
          // Strict mode is on: a file that typechecks has no implicit any left, so the rename is the conversion.
          evidence.push(
            ledger.append({
              type: "accepted",
              file: prepared.to,
              commit: prepared.commit,
              proofs: outcome.checks,
              diffStat: "rename only",
              renameOnly: true,
            }).seq,
          );
          return finish("accepted", true, `accepted ${prepared.to} as a rename only after ${attempt} attempt(s)`, {
            commit: prepared.commit,
            renameOnly: true,
          });
        }
        const made = await commit(options.exec, prepared, result.sessionId);
        evidence.push(
          ledger.append({ type: "accepted", file: prepared.to, commit: made.commit, proofs: outcome.checks, diffStat: made.diffStat }).seq,
        );
        return finish("accepted", true, `accepted ${prepared.to} after ${attempt} attempt(s)`, { commit: made.commit });
      }
      if (outcome.verdict === "park") {
        current.messages = outcome.messages;
        current.rejectedCheck = outcome.check;
        return park(outcome.reason, outcome.messages.join("\n"));
      }
      current.verdict = "rejected";
      current.rejectedCheck = outcome.check;
      current.messages = outcome.messages;
      evidence.push(
        ledger.append({ type: "rejected", file: prepared.to, attempt, check: outcome.check, errors: outcome.messages }).seq,
      );
      // Tirion's own dollar cap is not enforced on a plan provider: TypeDawn parks a file that has reached its cap.
      if (fileAtCap(readLedger(ledger.path).events, options.config, prepared.to)) {
        return park("spend-cap", `${prepared.to} has reached its per-file cap of $${options.config.perFileCapUsd}; not retried`);
      }
      if (attempt - base > retryCap) {
        return park("retry-cap", `rejected ${attempt} times; last rejection by ${outcome.check}`);
      }
      await resumeWith(attempt, `Check ${outcome.check} rejected the file:\n${outcome.messages.join("\n")}`);
    }
  };

  /**
   * One more run of a file parked `provider-unavailable`: its worktree is rebuilt from the base (as any redo is)
   * and its own Tirion session is resumed under the next attempt number, so its spend is a new `(sessionId, attempt)`.
   * A null `sessionId` (a `permission-refused` file) starts a fresh Tirion session instead.
   */
  const retryParked = async (context: FileContext, sessionId: string | null): Promise<Verdict> => {
    const existing = readAudit(options.paths, context.file.slug);
    if (existing === null || existing.verdict !== "parked") {
      throw new Error(`${context.file.slug} is not parked; nothing to retry`);
    }
    if (fileAtCap(readLedger(options.paths.ledger).events, options.config, existing.to)) {
      return { ok: false, summary: `${existing.to} is at its per-file cap; not resumed`, evidenceSeqs: [] };
    }
    terminal.delete(context.file.slug);
    resuming.set(context.file.slug, { attempt: existing.attempts.length + 1, sessionId });
    existing.state = "typing";
    existing.verdict = null;
    writeAudit(options.paths, existing);
    const done = await work(context);
    return verify(context, done);
  };

  return { work, verify, retryParked };
}

/** Tirion starts its final answer with `NEEDS-HUMAN:` when the file cannot be typed without a runtime change. */
export function needsHuman(finalText: string): string | null {
  const match = /^\s*NEEDS-HUMAN:\s*([\s\S]*)$/.exec(finalText);
  if (match === null) {
    return null;
  }
  const reason = (match[1] ?? "").trim().slice(0, 600);
  return reason === "" ? "Tirion asked for a person (no reason given)" : reason;
}

function newAttempt(attempt: number): AuditAttempt {
  return { attempt, sessionId: null, costUsd: 0, checks: [], rejectedCheck: null, messages: [], verdict: "pending" };
}

function recordTirion(audit: FileAudit, attempt: number, result: TirionResult): void {
  const entry = audit.attempts[attempt - 1];
  if (entry === undefined) {
    return;
  }
  entry.sessionId = result.sessionId;
  entry.costUsd = result.ok ? result.costUsd : 0;
}
