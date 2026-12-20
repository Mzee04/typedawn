import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Exec } from "./exec.ts";
import { OMEGA_BIN } from "./recover.ts";

/**
 * How much slower the candidate session may be than the baseline. One Tirion run on one file takes minutes and a
 * model's duration varies by well over a minute from run to run with the same prompt, so 5 minutes lets normal
 * variation pass while a stuck or looping session (many times longer) still fails.
 */
export const MAX_DURATION_REGRESSION_MS = 300_000;

export interface ReplaySessions {
  baseline?: string;
  candidate?: string;
}

export function readReplaySessions(dir: string): ReplaySessions {
  const file = join(dir, "sessions.json");
  if (!existsSync(file)) {
    return {};
  }
  const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  return {
    ...(typeof record["baseline"] === "string" && record["baseline"] !== "" ? { baseline: record["baseline"] } : {}),
    ...(typeof record["candidate"] === "string" && record["candidate"] !== "" ? { candidate: record["candidate"] } : {}),
  };
}

export interface ReplayOptions {
  /** `ci/replay`. */
  dir: string;
  exec: Exec;
  omegaBin?: string;
  log: (line: string) => void;
}

/** `skipped` while there is no candidate session yet; `failed` when any replay or the comparison does not pass. */
export async function runReplayCheck(options: ReplayOptions): Promise<"skipped" | "passed" | "failed"> {
  const { dir, log } = options;
  const sessions = readReplaySessions(dir);
  if (sessions.candidate === undefined) {
    log("replay check skipped: ci/replay/sessions.json has no candidate session yet (record one with `npm run record:replay -- --candidate`)");
    return "skipped";
  }
  if (sessions.baseline === undefined) {
    log("replay check FAILED: sessions.json has a candidate but no baseline");
    return "failed";
  }
  const store = join(dir, "subagent-sessions.json");
  const bin = options.omegaBin ?? OMEGA_BIN;
  const run = async (args: string[]): Promise<boolean> => {
    const result = await options.exec(process.execPath, [bin, "subagent", ...args], { env: { OMEGA_STORE_ENCRYPTION: "off" } });
    log(`omega subagent ${args.slice(0, 2).join(" ")}: exit ${String(result.exitCode)}`);
    if (result.exitCode !== 0) {
      log(`${result.stdout}${result.stderr}`.trim());
    }
    return result.exitCode === 0;
  };
  const results = [
    await run(["replay", sessions.baseline, "--store", store, "--check"]),
    await run(["replay", sessions.candidate, "--store", store, "--check"]),
    await run([
      "replay-compare",
      "--baseline", sessions.baseline,
      "--candidate", sessions.candidate,
      "--store", store,
      "--check",
      "--json",
      "--max-duration-regression-ms", String(MAX_DURATION_REGRESSION_MS),
      "--out", join(dir, "compare.json"),
    ]),
  ];
  const passed = results.every(Boolean);
  log(passed ? "replay check passed" : "replay check FAILED");
  return passed ? "passed" : "failed";
}
