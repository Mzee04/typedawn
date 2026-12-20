import { spawn } from "node:child_process";

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  /** Extra variables on top of PATH and HOME. */
  env?: Record<string, string>;
  /** A Node bin folder put first on PATH. */
  nodeBin?: string;
}

export interface ExecResult {
  /** Null when the process was killed (timeout) or never started. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Runs a program with an explicit argument list: no shell. Everything calls commands through this. */
export type Exec = (command: string, args: readonly string[], options?: ExecOptions) => Promise<ExecResult>;

const DEFAULT_TIMEOUT_MS = 600_000;

export function cleanEnv(options: ExecOptions, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const path = [options.nodeBin, source["PATH"]].filter((part) => part !== undefined && part !== "");
  const plain = source["OMEGA_STORE_ENCRYPTION"];
  return { PATH: path.join(":"), HOME: source["HOME"] ?? "", ...(plain === undefined ? {} : { OMEGA_STORE_ENCRYPTION: plain }), ...options.env };
}

export const exec: Exec = (command, args, options = {}) =>
  new Promise((resolve) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: cleanEnv(options),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ exitCode: null, stdout, stderr: `${stderr}${error.message}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr, timedOut });
    });
  });
