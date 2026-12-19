import type { ExecResult } from "../exec.ts";
import type { CheckContext, CheckOutcome } from "./types.ts";

export interface TscError {
  file: string;
  line: number;
  code: string;
  message: string;
}

const ERROR_LINE = /^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/;

/** Parses `tsc` plain output; indented continuation lines belong to the previous error's message. */
export function parseTscErrors(output: string): TscError[] {
  const errors: TscError[] = [];
  for (const raw of output.split("\n")) {
    const line = raw.replace(/\r$/, "");
    const match = ERROR_LINE.exec(line);
    if (match !== null) {
      errors.push({ file: match[1] ?? "", line: Number(match[2]), code: match[3] ?? "", message: match[4] ?? "" });
    } else if (/^\s+\S/.test(line) && errors.length > 0) {
      const last = errors[errors.length - 1];
      if (last !== undefined) {
        last.message += `\n${line}`;
      }
    }
  }
  return errors;
}

export const errorKey = (error: TscError): string => `${error.file}:${error.code}`;

function format(error: TscError): string {
  return `${error.file}:${error.line} ${error.code} ${error.message}`;
}

/** Splits a configured command into a program and arguments (no shell is involved). */
export function commandWords(command: string): string[] {
  return command.split(/\s+/).filter((word) => word !== "");
}

/** Check 2: the target's own typecheck commands in the worktree; only errors new since the baseline reject. */
export async function checkTsc(context: CheckContext): Promise<CheckOutcome> {
  const errors: TscError[] = [];
  const crashes: string[] = [];
  const results: ExecResult[] = [];
  for (const command of context.config.typecheckCommands) {
    const [program, ...args] = commandWords(command);
    if (program === undefined) {
      continue;
    }
    const result = await context.exec(program, args, {
      cwd: context.worktree,
      nodeBin: context.config.targetNodeBin,
      ...(context.env === undefined ? {} : { env: context.env }),
    });
    results.push(result);
    const parsed = parseTscErrors(`${result.stdout}\n${result.stderr}`);
    errors.push(...parsed);
    if (result.exitCode !== 0 && parsed.length === 0) {
      crashes.push(`\`${command}\` exited ${result.exitCode ?? "without a code"}: ${`${result.stdout}${result.stderr}`.trim().split("\n").slice(-10).join("\n")}`);
    }
  }
  const own = errors.filter((error) => error.file === context.file || error.file.endsWith(`/${context.file}`));
  const others = errors.filter((error) => !own.includes(error));
  const baselineKeys = context.baseline.typecheckKeys;
  const newOthers =
    baselineKeys !== undefined
      ? others.filter((error) => !baselineKeys.has(errorKey(error)))
      : others.length > context.baseline.typecheckErrors
        ? others
        : [];
  const detail = {
    errors: String(errors.length),
    changedFileErrors: String(own.length),
    baselineErrors: String(context.baseline.typecheckErrors),
  };
  const messages = [...own.map(format), ...newOthers.map(format), ...crashes];
  if (messages.length === 0) {
    return { status: "pass", detail };
  }
  if (own.length === 0 && newOthers.length === 0) {
    return { status: "reject", messages, detail };
  }
  const note =
    newOthers.length > 0 && baselineKeys === undefined
      ? [`${others.length} errors outside the changed file, baseline is ${context.baseline.typecheckErrors}`]
      : [];
  return { status: "reject", messages: [...messages, ...note], detail };
}
