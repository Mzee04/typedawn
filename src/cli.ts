import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadShiftConfig } from "./config.ts";
import { exec } from "./exec.ts";
import { Ledger } from "./ledger.ts";
import { runPaths } from "./paths.ts";
import { recover } from "./recover.ts";
import { survey } from "./surveyor/survey.ts";

const USAGE = "Usage: node src/cli.ts survey --night <YYYY-MM-DD> [--runs-dir <dir>] [--max-files <n>] [--config <file>]\n       node src/cli.ts recover --night <YYYY-MM-DD> [--at <iso>] [--runs-dir <dir>] [--config <file>]";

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
    options: { night: { type: "string" }, at: { type: "string" }, "runs-dir": { type: "string" }, config: { type: "string" } },
    strict: true,
  });
  if (values.night === undefined) {
    throw new Error(`--night is required. ${USAGE}`);
  }
  const config = loadShiftConfig(resolve(values.config ?? "typedawn.config.json"));
  const paths = runPaths(process.cwd(), values["runs-dir"] ?? config.runsDir, values.night);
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
}

export async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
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
