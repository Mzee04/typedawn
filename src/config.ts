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
  retryCap: number;
  fileTimeoutMs: number;
  nightlySpendCapUsd: number;
  maxFiles: number | null;
  include: string[];
  exclude: string[];
  /** Run from the worktree root; each must exit 0 for the file to typecheck. */
  typecheckCommands: string[];
}

const WHERE = "shift";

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
    retryCap: getInteger(shift, "retryCap", WHERE),
    fileTimeoutMs: getInteger(shift, "fileTimeoutMs", WHERE, 1),
    nightlySpendCapUsd: getNumber(shift, "nightlySpendCapUsd", WHERE),
    maxFiles: getNullableInteger(shift, "maxFiles", WHERE, 1),
    include: getStringArray(shift, "include", WHERE),
    exclude: getStringArray(shift, "exclude", WHERE),
    typecheckCommands: getStringArray(shift, "typecheckCommands", WHERE),
  };
}

export function loadShiftConfig(path: string, home: string = homedir()): ShiftConfig {
  return parseShiftConfig(JSON.parse(readFileSync(path, "utf8")), home);
}
