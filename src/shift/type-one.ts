import type { Toolchain } from "../toolchain.ts";
import type { ShiftConfig } from "../config.ts";
import { exec as realExec, type Exec } from "../exec.ts";
import { NightMailbox } from "../handoff/mailbox.ts";
import { Ledger, readLedger } from "../ledger.ts";
import { assertDevNightId, devRunPaths, fileSlug, workPaths } from "../paths.ts";
import { makePlan, type Plan } from "../plan.ts";
import { createFileWorkers, readAudit, type FileAudit, type FileWorkersOptions } from "../verifier/verdict.ts";

export interface TypeOneOptions {
  config: ShiftConfig;
  /** Repo root; one-off runs write under `<root>/test/.tmp/dev-runs`. */
  root: string;
  /** A `dev-YYYY-MM-DD[-suffix]` night id. */
  night: string;
  /** The `.js`/`.jsx` path relative to the target. */
  file: string;
  headSha: string;
  /** Typecheck errors the target already has (the plan's baseline). */
  baselineErrors?: number;
  /** The target's compiler behaviour (the operator script probes it). */
  toolchain?: Toolchain;
  exec?: Exec;
  now?: () => Date;
  workers?: Partial<FileWorkersOptions>;
}

export interface TypeOneReport {
  file: string;
  to: string;
  attempts: number;
  rejections: { attempt: number; check: string | null; messages: string[] }[];
  verdict: "accepted" | "parked";
  parkReason: string | null;
  commit: string | null;
  /** Accepted as the rename alone (Tirion changed nothing). */
  renameOnly: boolean;
  sessionIds: string[];
  costUsd: number;
  seconds: number;
  worktree: string;
  ledger: string;
  audit: string;
}

/** Runs the real Converter and Verifier on one file, end to end, with a dev night id. */
export async function typeOne(options: TypeOneOptions): Promise<TypeOneReport> {
  const { config, night, file } = options;
  assertDevNightId(night);
  const now = options.now ?? (() => new Date());
  const startedAt = now().getTime();
  const paths = devRunPaths(options.root, night);
  const ledger = new Ledger(paths.ledger, night);
  const slug = fileSlug(file);
  const plan: Plan = makePlan({
    version: 1,
    night,
    target: { path: config.targetPath, fork: config.fork, baseBranch: config.baseBranch, headSha: options.headSha },
    createdAt: now().toISOString(),
    caps: { maxFiles: 1, spendUsd: config.nightlySpendCapUsd, retryCap: config.retryCap, fileTimeoutMs: config.fileTimeoutMs },
    baselines: {
      jsFiles: 1,
      tsFiles: 0,
      anyCount: 0,
      suppressions: 0,
      typedFileShare: 0,
      tests: { passed: 0, failed: 0 },
      typecheck: { errors: options.baselineErrors ?? 0 },
      sonar: null,
      toolchain: options.toolchain ?? { compiler: "none" },
    },
    skipped: [],
    files: [
      {
        index: 0,
        path: file,
        slug,
        folder: file.slice(0, Math.max(0, file.lastIndexOf("/"))),
        ext: file.endsWith(".jsx") ? "jsx" : "js",
        imports: [],
        order: 0,
      },
    ],
  });
  const planFile = plan.files[0];
  if (planFile === undefined) {
    throw new Error("plan has no file");
  }
  const exec = options.exec ?? realExec;
  const workers = createFileWorkers({ exec, config, paths, now, ...options.workers });
  const mailbox = new NightMailbox(paths, night);
  const context = { plan, file: planFile, ledger };
  await mailbox.open();
  await mailbox.delegate(file);
  await mailbox.claim(file);
  const work = await workers.work(context);
  await mailbox.handoff(file, work.summary);
  const verdict = await workers.verify(context, work);
  await mailbox.acknowledge(file, verdict);
  const audit = readAudit(paths, slug);
  if (audit === null) {
    throw new Error(`No audit file written for ${file}`);
  }
  return summarize(audit, {
    spentUsd: ledgerSpend(paths.ledger, file),
    seconds: (now().getTime() - startedAt) / 1000,
    ledger: paths.ledger,
    auditPath: `${paths.filesDir}/${slug}.json`,
    worktree: workPaths(config.workRoot, night, slug).worktree,
  });
}

/** The ledger's spend total for the file (each session/attempt counted once), parked attempts included. */
function ledgerSpend(ledgerPath: string, file: string): number {
  const seen = new Map<string, number>();
  for (const event of readLedger(ledgerPath).events) {
    if (event.type === "spend" && (event.file === file || event.file === typedName(file))) {
      seen.set(`${event.sessionId}#${event.attempt}`, event.usd);
    }
  }
  return [...seen.values()].reduce((sum, usd) => sum + usd, 0);
}

function typedName(file: string): string {
  return file.replace(/\.js$/, ".ts").replace(/\.jsx$/, ".tsx");
}

function summarize(audit: FileAudit, extra: { spentUsd: number; seconds: number; ledger: string; auditPath: string; worktree: string }): TypeOneReport {
  return {
    file: audit.path,
    to: audit.to,
    attempts: audit.attempts.length,
    rejections: audit.attempts
      .filter((attempt) => attempt.verdict === "rejected" || (attempt.verdict === "parked" && attempt.rejectedCheck !== null))
      .map((attempt) => ({ attempt: attempt.attempt, check: attempt.rejectedCheck, messages: attempt.messages })),
    verdict: audit.verdict ?? "parked",
    parkReason: audit.parkReason,
    commit: audit.commit,
    renameOnly: audit.renameOnly === true,
    sessionIds: [...new Set(audit.attempts.map((attempt) => attempt.sessionId).filter((id): id is string => id !== null))],
    costUsd: Math.max(extra.spentUsd, audit.totalCostUsd),
    seconds: extra.seconds,
    worktree: extra.worktree,
    ledger: extra.ledger,
    audit: extra.auditPath,
  };
}

/** The per-file summary the operator reads. */
export function formatReport(report: TypeOneReport): string {
  const lines = [
    `file:     ${report.file} -> ${report.to}`,
    `verdict:  ${report.verdict}${report.renameOnly ? " (rename only)" : ""}${report.parkReason === null ? "" : ` (${report.parkReason})`}`,
    `attempts: ${report.attempts}`,
  ];
  for (const rejection of report.rejections) {
    lines.push(`  attempt ${rejection.attempt} rejected by ${rejection.check ?? "?"}:`);
    for (const message of rejection.messages) {
      lines.push(...message.split("\n").map((line) => `    ${line}`));
    }
  }
  lines.push(
    `tirion session(s): ${report.sessionIds.join(", ") || "none"}`,
    `cost:     $${report.costUsd.toFixed(4)}`,
    `time:     ${report.seconds.toFixed(1)}s`,
    `commit:   ${report.commit ?? "none"}`,
    `ledger:   ${report.ledger}`,
    `audit:    ${report.audit}`,
  );
  return `${lines.join("\n")}\n`;
}
