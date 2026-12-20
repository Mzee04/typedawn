import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadShiftConfig } from "./config.ts";
import { exec } from "./exec.ts";
import { Ledger } from "./ledger.ts";
import { nightPaths } from "./paths.ts";
import { recover } from "./recover.ts";
import { openPrs, preparePrs } from "./reporter/prs.ts";
import { writeMorningReport } from "./reporter/report.ts";
import { runNight } from "./shift/shift-command.ts";
import { tick } from "./tick.ts";
import { survey } from "./surveyor/survey.ts";

const USAGE = "Usage: node src/cli.ts shift --night <id> [--max-files <n>] [--fake-converter]\n       node src/cli.ts tick [--now <iso>]\n       node src/cli.ts report --night <id>\n       node src/cli.ts prs --night <id> [--open]\n       node src/cli.ts recover --night <id> [--run]\n       node src/cli.ts survey --night <YYYY-MM-DD> [--runs-dir <dir>] [--max-files <n>] [--config <file>]\n       node src/cli.ts recover --night <YYYY-MM-DD> [--at <iso>] [--runs-dir <dir>] [--config <file>]";

async function runSurvey(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      night: { type: "string" },
      "runs-dir": { type: "string" },
      "max-files": { type: "string" },
      config: { type: "string" },
    },
    strict: true,
  });
  if (values.night === undefined) {
    throw new Error(`--night is required. ${USAGE}`);
  }
  const maxFiles = values["max-files"] === undefined ? undefined : Number(values["max-files"]);
  if (maxFiles !== undefined && (!Number.isInteger(maxFiles) || maxFiles < 1)) {
    throw new Error(`--max-files must be a positive integer, got "${values["max-files"]}"`);
  }
  const config = loadShiftConfig(resolve(values.config ?? "typedawn.config.json"));
  const started = Date.now();
  const result = await survey({
    config,
    night: values.night,
    exec,
    runsDir: values["runs-dir"],
    maxFiles,
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const { plan } = result;
  console.log(
    [
      `night ${plan.night}: plan ${result.freeze} at ${result.planPath}`,
      `candidates ${result.candidates}, skipped (open PR) ${plan.skipped.length}, planned ${plan.files.length}`,
      `cycles ${result.cycles.length}, unresolved imports ${result.warnings.length}`,
      `baselines ${JSON.stringify(plan.baselines)}`,
      `took ${seconds}s`,
    ].join("\n"),
  );
}

async function runRecover(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: { night: { type: "string" }, at: { type: "string" }, "runs-dir": { type: "string" }, config: { type: "string" }, run: { type: "boolean" } },
    strict: true,
  });
  if (values.night === undefined) {
    throw new Error(`--night is required. ${USAGE}`);
  }
  const config = loadShiftConfig(resolve(values.config ?? "typedawn.config.json"));
  const paths = nightPaths(process.cwd(), values["runs-dir"] ?? config.runsDir, values.night);
  const now = values.at === undefined ? new Date() : new Date(values.at);
  if (Number.isNaN(now.getTime())) {
    throw new Error(`--at must be an ISO time, got "${values.at}"`);
  }
  const result = await recover({
    paths,
    ledger: new Ledger(paths.ledger, values.night),
    supervisorId: config.supervisorId,
    staleAfterMs: config.staleAfterMs,
    now,
    cli: { exec },
  });
  console.log(
    [
      `night ${values.night}: recovery ${result.plan.recoveryStatus} (${result.mode}), swept ${result.swept}`,
      `restart ${JSON.stringify(result.plan.restart)}, resume ${JSON.stringify(result.plan.resume)}`,
      `redelivered ${result.execution.counts.redelivered}, already ${result.execution.counts.alreadyRedelivered}`,
    ].join("\n"),
  );
  if (values.run === true) {
    const shifted = await runNight({ config, root: process.cwd(), night: values.night, log: (line) => console.log(line) });
    console.log(`night ${shifted.night}: ${shifted.mode}, status ${shifted.status}`);
    process.exitCode = shifted.status === "failed" || shifted.status === "provider-down" ? 1 : 0;
  }
}

function parseMaxFiles(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`--max-files must be a positive integer, got "${raw}"`);
  }
  return value;
}

async function runShiftCommand(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      night: { type: "string" },
      "max-files": { type: "string" },
      "fake-converter": { type: "boolean" },
      config: { type: "string" },
    },
    strict: true,
  });
  if (values.night === undefined) {
    throw new Error(`--night is required. ${USAGE}`);
  }
  const config = loadShiftConfig(resolve(values.config ?? "typedawn.config.json"));
  const maxFiles = parseMaxFiles(values["max-files"]);
  const result = await runNight({
    config,
    root: process.cwd(),
    night: values.night,
    ...(maxFiles === undefined ? {} : { maxFiles }),
    fakeConverter: values["fake-converter"] === true,
    log: (line) => console.log(line),
  });
  console.log(`night ${result.night}: ${result.mode}, status ${result.status}, report ${result.paths.report}`);
  process.exitCode = result.status === "failed" || result.status === "provider-down" ? 1 : 0;
}

async function runTickCommand(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { now: { type: "string" }, config: { type: "string" } }, strict: true });
  const now = values.now === undefined ? new Date() : new Date(values.now);
  if (Number.isNaN(now.getTime())) {
    throw new Error(`--now must be an ISO time, got "${values.now}"`);
  }
  const config = loadShiftConfig(resolve(values.config ?? "typedawn.config.json"));
  const root = process.cwd();
  const outcome = await tick({
    config,
    root,
    now,
    runNight: (night, runId) => runNight({ config, root, night, runId, log: (line) => console.log(line) }),
    log: (line) => console.log(line),
  });
  process.exitCode = outcome.kind === "failed" ? 1 : 0;
}

async function runReport(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { night: { type: "string" }, config: { type: "string" } }, strict: true });
  if (values.night === undefined) {
    throw new Error(`--night is required. ${USAGE}`);
  }
  const config = loadShiftConfig(resolve(values.config ?? "typedawn.config.json"));
  const paths = nightPaths(process.cwd(), config.runsDir, values.night);
  if (!existsSync(paths.ledger)) {
    throw new Error(`No ledger for night ${values.night} at ${paths.ledger}`);
  }
  writeMorningReport(values.night, paths);
  console.log(`wrote ${paths.report}`);
}

async function runPrs(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { night: { type: "string" }, open: { type: "boolean" }, config: { type: "string" } }, strict: true });
  if (values.night === undefined) {
    throw new Error(`--night is required. ${USAGE}`);
  }
  const config = loadShiftConfig(resolve(values.config ?? "typedawn.config.json"));
  const paths = nightPaths(process.cwd(), config.runsDir, values.night);
  const options = { exec, config, paths, night: values.night };
  if (values.open === true) {
    const opened = await openPrs(options);
    for (const pr of opened.opened) console.log(`opened ${pr.group}: ${pr.url}`);
    for (const skip of opened.skipped) console.log(`skipped ${skip.group}: ${skip.reason}`);
    return;
  }
  const result = await preparePrs(options);
  for (const pr of result.prepared) console.log(`prepared ${pr.branch} (${pr.files.length} files, typecheck ${pr.typecheck})`);
  for (const skip of result.skipped) console.log(`skipped ${skip.group}: ${skip.reason}`);
}

export async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  if (command === "shift") {
    await runShiftCommand(rest);
    return;
  }
  if (command === "tick") {
    await runTickCommand(rest);
    return;
  }
  if (command === "report") {
    await runReport(rest);
    return;
  }
  if (command === "prs") {
    await runPrs(rest);
    return;
  }
  if (command === "recover") {
    await runRecover(rest);
    return;
  }
  if (command === "survey") {
    await runSurvey(rest);
    return;
  }
  throw new Error(`Unknown command "${command ?? ""}". ${USAGE}`);
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
