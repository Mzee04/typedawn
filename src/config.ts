import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  getInteger,
  getNonEmptyString,
  getNullableInteger,
  getNumber,
  getObject,
  getStringArray,
  isObject,
  type JsonObject,
} from "./validate.ts";

export interface ShiftConfig {
  targetPath: string;
  fork: string;
  upstream: string;
  baseBranch: string;
  targetNodeBin: string;
  tirionBin: string;
  workRoot: string;
  runsDir: string;
  supervisorId: string;
  /** A converter quiet for longer than this is presumed dead by recovery. */
  staleAfterMs: number;
  retryCap: number;
  fileTimeoutMs: number;
  nightlySpendCapUsd: number;
  /** Tirion's own hard cap on one file's session (`[limits] session_cost_cap_usd`), before the night's remainder lowers it. */
  perFileCapUsd: number;
  maxFiles: number | null;
  include: string[];
  exclude: string[];
  /** Run from the worktree root; each must exit 0 for the file to typecheck. */
  typecheckCommands: string[];
  /** Local `HH:MM` the nightly shift becomes due. */
  startAt: string;
}

const WHERE = "shift";
export const DEFAULT_STALE_AFTER_MS = 300_000;
export const DEFAULT_PER_FILE_CAP_USD = 2.5;
export const DEFAULT_START_AT = "22:30";
const START_AT_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function readStartAt(shift: JsonObject): string {
  if (shift["startAt"] === undefined) {
    return DEFAULT_START_AT;
  }
  const value = getNonEmptyString(shift, "startAt", WHERE);
  if (!START_AT_PATTERN.test(value)) {
    throw new Error(`Invalid "${WHERE}.startAt": must be a local time as HH:MM, got "${value}"`);
  }
  return value;
}

function getPositive(shift: JsonObject, key: string): number {
  const value = getNumber(shift, key, WHERE);
  if (value <= 0) {
    throw new Error(`${WHERE}.${key} must be above 0, got ${value}`);
  }
  return value;
}

export function expandHome(path: string, home: string = homedir()): string {
  if (path === "~") {
    return home;
  }
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

function readPath(shift: JsonObject, key: string, home: string): string {
  return expandHome(getNonEmptyString(shift, key, WHERE), home);
}

export function parseShiftConfig(raw: unknown, home: string = homedir()): ShiftConfig {
  if (!isObject(raw)) {
    throw new Error("Config must be a JSON object");
  }
  const shift = getObject(raw, "shift");
  return {
    targetPath: readPath(shift, "targetPath", home),
    fork: getNonEmptyString(shift, "fork", WHERE),
    upstream: getNonEmptyString(shift, "upstream", WHERE),
    baseBranch: getNonEmptyString(shift, "baseBranch", WHERE),
    targetNodeBin: readPath(shift, "targetNodeBin", home),
    tirionBin: readPath(shift, "tirionBin", home),
    workRoot: readPath(shift, "workRoot", home),
    runsDir: getNonEmptyString(shift, "runsDir", WHERE),
    supervisorId: getNonEmptyString(shift, "supervisorId", WHERE),
    staleAfterMs: shift["staleAfterMs"] === undefined ? DEFAULT_STALE_AFTER_MS : getInteger(shift, "staleAfterMs", WHERE, 1),
    retryCap: getInteger(shift, "retryCap", WHERE),
    fileTimeoutMs: getInteger(shift, "fileTimeoutMs", WHERE, 1),
    nightlySpendCapUsd: getNumber(shift, "nightlySpendCapUsd", WHERE),
    perFileCapUsd: shift["perFileCapUsd"] === undefined ? DEFAULT_PER_FILE_CAP_USD : getPositive(shift, "perFileCapUsd"),
    maxFiles: getNullableInteger(shift, "maxFiles", WHERE, 1),
    include: getStringArray(shift, "include", WHERE),
    exclude: getStringArray(shift, "exclude", WHERE),
    typecheckCommands: getStringArray(shift, "typecheckCommands", WHERE),
    startAt: readStartAt(shift),
  };
}

export function loadShiftConfig(path: string, home: string = homedir()): ShiftConfig {
  return parseShiftConfig(JSON.parse(readFileSync(path, "utf8")), home);
}
