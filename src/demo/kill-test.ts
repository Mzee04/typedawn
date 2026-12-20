import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkRun } from "../check-run.ts";
import { Ledger, readLedger, type LedgerEvent } from "../ledger.ts";
import { devRunPaths } from "../paths.ts";
import { buildDemoFixture } from "./fixture.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const CLI = join(REPO_ROOT, "src", "cli.ts");
const MARKER = ".typedawn-demo";
const DELAY_MS = 4000;
const WAIT_MS = 120_000;

export interface KillTestItem {
  name: string;
  ok: boolean;
  detail: string;
}

export interface KillTestOptions {
  dir?: string;
  log?: (line: string) => void;
}

export interface KillTestOutcome {
  ok: boolean;
  items: KillTestItem[];
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The demo folder is wiped on every run, so it must be new, empty, or ours. */
function prepareDir(dir: string): void {
  if (existsSync(dir) && readdirSync(dir).length > 0) {
    if (!existsSync(join(dir, MARKER))) {
      throw new Error(`${dir} is not empty and is not a kill-test folder (no ${MARKER}); refusing to wipe it`);
    }
    rmSync(dir, { recursive: true, force: true });
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, MARKER), "created by `typedawn demo kill-test`\n");
}

function startCli(args: string[], env: NodeJS.ProcessEnv, logFile: string) {
  const fd = openSync(logFile, "a");
  const child = spawn(process.execPath, [CLI, ...args], { cwd: REPO_ROOT, env, stdio: ["ignore", fd, fd] });
  const exited = new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
  void exited.then(() => closeSync(fd));
  return { child, exited };
}

function events(ledger: string): LedgerEvent[] {
  return existsSync(ledger) ? readLedger(ledger).events : [];
}

const names = (list: readonly LedgerEvent[]) => list.map((event) => event.file ?? "?").join(", ") || "none";

/**
 * Builds a tiny fixture repo, runs a fake-converter shift in a child, SIGKILLs it while the second file is in
 * flight, recovers, finishes the night and reads the ledger back as a checklist. It needs no network, keys or Tirion.
 */
export async function runKillTest(options: KillTestOptions = {}): Promise<KillTestOutcome> {
  const log = options.log ?? (() => undefined);
  const dir = options.dir ?? join(REPO_ROOT, "test", ".tmp", "demo-kill");
  prepareDir(dir);
  const fixture = buildDemoFixture(dir);
  const night = `dev-${new Date().toISOString().slice(0, 10)}-kill`;
  const paths = devRunPaths(REPO_ROOT, night);
  rmSync(paths.nightDir, { recursive: true, force: true });
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${fixture.bin}:${process.env["PATH"] ?? ""}` };
  const logFile = join(dir, "kill-test.log");
  const common = ["--night", night, "--config", fixture.config];
  log(`fixture repo ${fixture.target}; night ${night}; ledger ${paths.ledger}`);

  log("1. shift (fake converter, each file takes a few seconds) ...");
  const first = startCli(["shift", ...common, "--fake-converter", "--max-files", "3"], { ...env, TYPEDAWN_FAKE_DELAY_MS: String(DELAY_MS) }, logFile);
  const started = Date.now();
  for (;;) {
    const seen = events(paths.ledger);
    if (seen.filter((event) => event.type === "started").length >= 2 && seen.some((event) => event.type === "accepted")) {
      break;
    }
    if (first.child.exitCode !== null || Date.now() - started > WAIT_MS) {
      first.child.kill("SIGKILL");
      throw new Error(`the shift never had a second file in flight (see ${logFile})`);
    }
    await sleep(100);
  }
  const inFlightEvent = events(paths.ledger).filter((event) => event.type === "started")[1];
  const inFlight = inFlightEvent?.file?.replace(/\.[jt]sx?$/, ".ts");
  first.child.kill("SIGKILL");
  const code = await first.exited;
  log(`2. killed the shift with SIGKILL while ${inFlightEvent?.file ?? "a file"} was in flight (exit ${String(code)})`);
  new Ledger(paths.ledger, night).append({
    type: "killed",
    signal: "SIGKILL",
    phase: "shift",
    ...(inFlightEvent?.file === undefined ? {} : { file: inFlightEvent.file }),
    detail: "written by the kill-test parent, which sent the signal; a SIGKILLed process cannot write its own event",
  });

  log("3. recover ...");
  const recovered = await startCli(["recover", ...common], env, logFile).exited;
  if (recovered !== 0) {
    throw new Error(`recover exited ${String(recovered)} (see ${logFile})`);
  }
  log("4. shift again to finish ...");
  const finished = await startCli(["shift", ...common, "--fake-converter"], { ...env, TYPEDAWN_FAKE_DELAY_MS: "0" }, logFile).exited;
  if (finished !== 0) {
    throw new Error(`the second shift exited ${String(finished)} (see ${logFile})`);
  }

  const items = readChecklist(paths, inFlight);
  log("");
  for (const item of items) {
    log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}: ${item.detail}`);
  }
  const ok = items.every((item) => item.ok);
  log(ok ? "\nKill test passed." : "\nKill test FAILED.");
  return { ok, items };
}

function readChecklist(paths: ReturnType<typeof devRunPaths>, inFlight: string | undefined): KillTestItem[] {
  const all = events(paths.ledger);
  const killed = all.find((event) => event.type === "killed" && event.signal === "SIGKILL");
  const killSeq = killed?.seq ?? Number.POSITIVE_INFINITY;
  const accepted = all.filter((event) => event.type === "accepted");
  const before = accepted.filter((event) => event.seq < killSeq);
  const redone = inFlight === undefined ? undefined : accepted.find((event) => event.file === inFlight && event.seq > killSeq);
  const redelivered = all.filter((event) => event.type === "redelivered");
  const queued = all.find((event) => event.type === "queued");
  const planned = queued?.type === "queued" ? queued.files : 0;
  const perFile = new Map<string, { accepted: number; sessions: number }>();
  for (const event of all) {
    if (event.file !== undefined && (event.type === "accepted" || event.type === "tirion_session")) {
      const entry = perFile.get(event.file) ?? { accepted: 0, sessions: 0 };
      entry[event.type === "accepted" ? "accepted" : "sessions"] += 1;
      perFile.set(event.file, entry);
    }
  }
  const twice = [...perFile].filter(([, entry]) => entry.accepted !== 1 || entry.sessions !== 1).map(([file]) => file);
  const end = all.filter((event) => event.type === "shift_finished").pop();
  const reportText = existsSync(paths.report) ? readFileSync(paths.report, "utf8") : "";
  const clean = checkRun(paths.nightDir);
  return [
    { name: "files accepted before the kill", ok: before.length >= 1, detail: `${before.length} (${names(before)})` },
    {
      name: "the file in flight was redone",
      ok: redone !== undefined && all.filter((event) => event.type === "started" && event.file?.replace(/\.[jt]sx?$/, ".ts") === inFlight).length >= 2,
      detail: redone === undefined ? `${inFlight ?? "none"} was not accepted after the kill` : `${inFlight} accepted again after the kill`,
    },
    { name: "the delivery was copied once", ok: redelivered.length === 1, detail: `${redelivered.length} redelivered event(s)` },
    {
      name: "no file converted twice",
      ok: twice.length === 0 && perFile.size === planned && planned > 0,
      detail: twice.length === 0 ? `${perFile.size} of ${planned} files, one accepted line and one Tirion session each` : `more or less than one for ${twice.join(", ")}`,
    },
    {
      name: "the report was written",
      ok: end?.type === "shift_finished" && end.status === "done" && reportText.includes("Shift status: done"),
      detail: `${paths.report} (status ${end?.type === "shift_finished" ? end.status : "unfinished"})`,
    },
    { name: "the run folder is clean (check-run)", ok: clean.findings.length === 0, detail: `${clean.scanned} files scanned, ${clean.findings.length} finding(s)` },
  ];
}
