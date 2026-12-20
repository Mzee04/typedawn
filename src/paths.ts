import { tmpdir } from "node:os";
import { basename, extname, join, resolve, sep } from "node:path";

const NIGHT_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const FORBIDDEN_WORK_ROOTS = ["/tmp", "/private/tmp", "/var/folders"];

export function nightId(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

const DEV_NIGHT_PATTERN = /^dev-(\d{4}-\d{2}-\d{2})(-[a-z0-9]+)*$/;
export const DEV_RUNS_DIR = "dev-runs";

/** A one-off run id: `dev-` plus a real date, with an optional suffix such as `-b`. */
export function isDevNight(night: string): boolean {
  const match = DEV_NIGHT_PATTERN.exec(night);
  if (match?.[1] === undefined) {
    return false;
  }
  const date = new Date(`${match[1]}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === match[1];
}

export function assertDevNightId(night: string): string {
  if (!DEV_NIGHT_PATTERN.test(night) || !isDevNight(night)) {
    throw new Error(`Invalid dev night id "${night}": one-off runs need dev-YYYY-MM-DD[-suffix]`);
  }
  return night;
}

/** Real nights are YYYY-MM-DD and live in `runs/`; dev ids live only under a `dev-runs` folder. */
function assertRunId(night: string, runsDir: string): string {
  if (!isDevNight(night)) {
    return assertNightId(night);
  }
  if (basename(runsDir) !== DEV_RUNS_DIR) {
    throw new Error(`Dev night "${night}" must not write outside a ${DEV_RUNS_DIR} folder, got "${runsDir}"`);
  }
  return night;
}

/** Where one-off runs write: `<root>/test/.tmp/dev-runs`, never `runs/`. */
export function devRunPaths(rootDir: string, night: string): RunPaths {
  return runPaths(join(rootDir, "test", ".tmp"), DEV_RUNS_DIR, assertDevNightId(night));
}

/** A real night or a `dev-` id: what a plan, a survey and every command accept. */
export function assertRunNightId(night: string): string {
  return isDevNight(night) ? assertDevNightId(night) : assertNightId(night);
}

export function assertNightId(night: string): string {
  const parsed = new Date(`${night}T00:00:00Z`);
  const valid = NIGHT_PATTERN.test(night) && !Number.isNaN(parsed.getTime());
  if (!valid || parsed.toISOString().slice(0, 10) !== night) {
    throw new Error(`Invalid night id "${night}": expected a real date as YYYY-MM-DD`);
  }
  return night;
}

/** `client/a/b.jsx` becomes `client__a__b`: `/` replaced by `__`, extension dropped. */
export function fileSlug(filePath: string): string {
  const extension = extname(filePath);
  return filePath.slice(0, filePath.length - extension.length).split("/").join("__");
}

function isInside(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

export function assertSafeWorkRoot(workRoot: string, tmpDirEnv = process.env["TMPDIR"]): string {
  const resolved = resolve(workRoot);
  const forbidden = [...FORBIDDEN_WORK_ROOTS, tmpdir()];
  if (tmpDirEnv !== undefined && tmpDirEnv !== "") {
    forbidden.push(tmpDirEnv);
  }
  const clash = forbidden.map((root) => resolve(root)).find((root) => isInside(resolved, root));
  if (clash !== undefined) {
    throw new Error(`Work root ${resolved} is under ${clash}; scratch must not live in a temp folder`);
  }
  return resolved;
}

export interface RunPaths {
  omegaStore: string;
  schedule: string;
  tickLog: string;
  nightDir: string;
  plan: string;
  ledger: string;
  checkpoint: string;
  checkpointTemp: string;
  checkpointLog: string;
  toolJournal: string;
  report: string;
  reportJson: string;
  prsDir: string;
  filesDir: string;
  subagentSessions: string;
  mailbox: string;
  mailboxWal: string;
  delegatedWork: string;
  recoveryDir: string;
  recoveryPlan: string;
  recoveryExecution: string;
}

export function runPaths(rootDir: string, runsDir: string, night: string): RunPaths {
  const runs = resolve(rootDir, runsDir);
  const nightDir = join(runs, assertRunId(night, runs));
  const mailbox = join(nightDir, "mailbox.json");
  const checkpoint = join(nightDir, "checkpoint.json");
  const recoveryDir = join(nightDir, "recovery");
  return {
    omegaStore: join(runs, "omega", "runs.sqlite"),
    schedule: join(runs, "schedule.json"),
    tickLog: join(runs, "tick.log"),
    nightDir,
    plan: join(nightDir, "plan.json"),
    ledger: join(nightDir, "ledger.jsonl"),
    checkpoint,
    checkpointTemp: `${checkpoint}.tmp`,
    checkpointLog: join(nightDir, "checkpoints.jsonl"),
    toolJournal: join(nightDir, "tool-journal.json"),
    report: join(nightDir, "morning-report.md"),
    reportJson: join(nightDir, "report.json"),
    prsDir: join(nightDir, "prs"),
    filesDir: join(nightDir, "files"),
    subagentSessions: join(nightDir, "subagent-sessions.json"),
    mailbox,
    mailboxWal: `${mailbox}.wal.jsonl`,
    delegatedWork: join(nightDir, "delegated-work.json"),
    recoveryDir,
    recoveryPlan: join(recoveryDir, "plan.json"),
    recoveryExecution: join(recoveryDir, "execution.json"),
  };
}

export interface RunsPaths {
  runs: string;
  omegaStore: string;
  schedule: string;
  tickLog: string;
  tickLock: string;
}

/** The files that belong to no single night. */
export function runsPaths(rootDir: string, runsDir: string): RunsPaths {
  const runs = resolve(rootDir, runsDir);
  return {
    runs,
    omegaStore: join(runs, "omega", "runs.sqlite"),
    schedule: join(runs, "schedule.json"),
    tickLog: join(runs, "tick.log"),
    tickLock: join(runs, "tick.lock"),
  };
}

/** `runs/<night>` for a real night, `<root>/test/.tmp/dev-runs/<night>` for a `dev-` one. */
export function nightPaths(rootDir: string, runsDir: string, night: string): RunPaths {
  return isDevNight(night) ? devRunPaths(rootDir, night) : runPaths(rootDir, runsDir, night);
}

export function auditFilePath(paths: RunPaths, slug: string): string {
  return join(paths.filesDir, `${slug}.json`);
}

export interface WorkPaths {
  nightDir: string;
  worktree: string;
  branch: string;
}

export function workPaths(workRoot: string, night: string, slug: string): WorkPaths {
  const nightDir = join(assertSafeWorkRoot(workRoot), isDevNight(night) ? assertDevNightId(night) : assertNightId(night));
  return { nightDir, worktree: join(nightDir, slug), branch: `typedawn/${night}/${slug}` };
}
