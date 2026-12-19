import { appendFileSync, cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { parseShiftConfig, type ShiftConfig } from "../src/config.ts";
import { exec as realExec, type Exec } from "../src/exec.ts";
import type { CheckFn } from "../src/verifier/types.ts";
import type { CheckName } from "../src/ledger.ts";
import { fakeConverter, runNight, type ShiftCommandOptions } from "../src/shift/shift-command.ts";
import { makeTempDir } from "./helpers.ts";

const FIXTURE = resolve(import.meta.dirname, "fixtures/target-mini");

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "ignore" });
}

export function makeNightTarget(): string {
  const target = join(makeTempDir("ntarget-"), "mini");
  cpSync(FIXTURE, target, { recursive: true });
  git(target, "init", "-q");
  git(target, "add", ".");
  git(target, "commit", "-q", "-m", "fixture");
  return target;
}

export function nightConfig(target: string, work: string): ShiftConfig {
  return parseShiftConfig({
    shift: {
      targetPath: target, fork: "me/fork", upstream: "up/stream", baseBranch: "develop",
      targetNodeBin: "/node18/bin", tirionBin: "/t", workRoot: work, runsDir: "runs",
      supervisorId: "typedawn-converter", staleAfterMs: 300000, retryCap: 2, fileTimeoutMs: 1000, nightlySpendCapUsd: 40,
      perFileCapUsd: 2.5, maxFiles: null, include: ["client/**", "server/**"],
      exclude: ["**/*.test.*", "**/*.spec.*", "**/__tests__/**", "**/__mocks__/**", "**/*.stories.*", "server/migrations/**", "server/scripts/**"],
      typecheckCommands: [],
    },
  });
}

/** git is real; gh, npm, npx and node answer like a quiet target. */
export const nightExec: Exec = async (command, args, opts) => {
  if (command === "git") {
    return realExec(command, args, opts);
  }
  if (command === "gh") {
    return { exitCode: 0, stdout: "[]", stderr: "", timedOut: false };
  }
  if (command === "npx") {
    const out = args.indexOf("--outputFile");
    if (out !== -1) {
      writeFileSync(args[out + 1] ?? "", JSON.stringify({ numPassedTests: 1, numFailedTests: 0 }));
    }
    return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
  }
  if (command === "node") {
    return { exitCode: 0, stdout: JSON.stringify({ status: "no-babel" }), stderr: "", timedOut: false };
  }
  return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
};

const pass: CheckFn = async () => ({ status: "pass", detail: {} });
const passAll = Object.fromEntries((["types-only", "compile", "tsc", "lint", "tests", "sonar"] as CheckName[]).map((name) => [name, pass])) as Record<CheckName, CheckFn>;

/** Counts one line per converter call in `effects.jsonl`; hangs forever on `hangOn`. */
export function nightOptions(dir: string, target: string, work: string, night: string, hangOn?: string): ShiftCommandOptions {
  const config = nightConfig(target, work);
  const effects = join(dir, "effects.jsonl");
  return {
    config,
    root: dir,
    night,
    exec: nightExec,
    caffeinate: false,
    signals: false,
    workers: {
      checks: passAll,
      convert: (prepared, context) => {
        const inner = fakeConverter(config)(prepared, context);
        return async (input) => {
          appendFileSync(effects, `${context.file.slug}\n`);
          if (hangOn === context.file.slug) {
            await new Promise<never>(() => setInterval(() => undefined, 1_000));
          }
          return inner(input);
        };
      },
    },
  };
}

export function converterCalls(dir: string): string[] {
  const file = join(dir, "effects.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((line) => line !== "") : [];
}

export { runNight };
