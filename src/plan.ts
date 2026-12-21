import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeJsonAtomic } from "./atomic.ts";
import { NO_TOOLCHAIN, type Toolchain } from "./toolchain.ts";
import { assertRunNightId, fileSlug } from "./paths.ts";
import {
  getInteger,
  getNonEmptyString,
  getNullableInteger,
  getNumber,
  getObject,
  getOneOf,
  getString,
  getStringArray,
  isObject,
  mapObjects,
  type JsonObject,
} from "./validate.ts";

export interface PlanFile {
  index: number;
  path: string;
  slug: string;
  folder: string;
  ext: "js" | "jsx";
  imports: string[];
  order: number;
}

export type SkippedFile =
  | { path: string; reason: "open-pr"; pr: string }
  | { path: string; reason: "already-typed"; night: string };

export interface Plan {
  version: 1;
  night: string;
  target: { path: string; fork: string; baseBranch: string; headSha: string };
  createdAt: string;
  planHash: string;
  caps: { maxFiles: number | null; spendUsd: number; retryCap: number; fileTimeoutMs: number };
  baselines: {
    jsFiles: number;
    tsFiles: number;
    anyCount: number;
    suppressions: number;
    typedFileShare: number;
    tests: { passed: number; failed: number };
    typecheck: { errors: number };
    sonar: { issues: number } | null;
    toolchain: Toolchain;
  };
  skipped: SkippedFile[];
  files: PlanFile[];
}

export type PlanDraft = Omit<Plan, "planHash">;

export function computePlanHash(files: readonly PlanFile[]): string {
  return createHash("sha256").update(JSON.stringify(files)).digest("hex");
}

export function makePlan(draft: PlanDraft): Plan {
  return { ...draft, planHash: computePlanHash(draft.files) };
}

function readFile(item: JsonObject, where: string): PlanFile {
  return {
    index: getInteger(item, "index", where),
    path: getNonEmptyString(item, "path", where),
    slug: getNonEmptyString(item, "slug", where),
    folder: getString(item, "folder", where),
    ext: getOneOf(item, "ext", ["js", "jsx"], where),
    imports: getStringArray(item, "imports", where),
    order: getInteger(item, "order", where),
  };
}

function readToolchain(raw: JsonObject): Toolchain {
  if (raw["toolchain"] === undefined) {
    return NO_TOOLCHAIN;
  }
  const where = "baselines.toolchain";
  const value = getObject(raw, "toolchain", "baselines");
  if (getOneOf(value, "compiler", ["none", "babel"], where) === "none") {
    return NO_TOOLCHAIN;
  }
  return {
    compiler: "babel",
    declareFields: getOneOf(value, "declareFields", ["breaks-build", "ok"], where),
    typeOnlyFields: getOneOf(value, "typeOnlyFields", ["emitted", "erased"], where),
  };
}

function readBaselines(raw: JsonObject): Plan["baselines"] {
  const where = "baselines";
  const tests = getObject(raw, "tests", where);
  const typecheck = getObject(raw, "typecheck", where);
  const sonar = raw["sonar"] === null ? null : getObject(raw, "sonar", where);
  return {
    jsFiles: getInteger(raw, "jsFiles", where),
    tsFiles: getInteger(raw, "tsFiles", where),
    anyCount: getInteger(raw, "anyCount", where),
    suppressions: getInteger(raw, "suppressions", where),
    typedFileShare: getNumber(raw, "typedFileShare", where),
    tests: {
      passed: getInteger(tests, "passed", "baselines.tests"),
      failed: getInteger(tests, "failed", "baselines.tests"),
    },
    typecheck: { errors: getInteger(typecheck, "errors", "baselines.typecheck") },
    sonar: sonar === null ? null : { issues: getInteger(sonar, "issues", "baselines.sonar") },
    toolchain: readToolchain(raw),
  };
}

function assertFileOrder(files: readonly PlanFile[]): void {
  const slugs = new Set<string>();
  const paths = new Set<string>();
  files.forEach((file, position) => {
    const where = `files[${position}]`;
    if (file.index !== position) {
      throw new Error(`Invalid "${where}.index": expected ${position}, got ${file.index}`);
    }
    if (file.slug !== fileSlug(file.path)) {
      throw new Error(`Invalid "${where}.slug": "${file.slug}" does not match path "${file.path}"`);
    }
    if (slugs.has(file.slug) || paths.has(file.path)) {
      throw new Error(`Invalid "${where}": duplicate file "${file.path}"`);
    }
    slugs.add(file.slug);
    paths.add(file.path);
    const previous = files[position - 1];
    if (previous !== undefined && file.order <= previous.order) {
      throw new Error(`Invalid "${where}.order": files must be in strictly increasing order`);
    }
  });
}

export function validatePlan(raw: unknown): Plan {
  if (!isObject(raw)) {
    throw new Error("Plan must be a JSON object");
  }
  if (raw["version"] !== 1) {
    throw new Error('Invalid "version": must be 1');
  }
  const target = getObject(raw, "target");
  const caps = getObject(raw, "caps");
  const skipped = mapObjects(raw, "skipped", "", (item, where): SkippedFile => {
    const path = getNonEmptyString(item, "path", where);
    const reason = getOneOf(item, "reason", ["open-pr", "already-typed"], where);
    if (reason === "already-typed") {
      return { path, reason, night: getNonEmptyString(item, "night", where) };
    }
    return { path, reason, pr: getString(item, "pr", where) };
  });
  const files = mapObjects(raw, "files", "", readFile);
  assertFileOrder(files);
  const plan: Plan = {
    version: 1,
    night: assertRunNightId(getString(raw, "night")),
    target: {
      path: getNonEmptyString(target, "path", "target"),
      fork: getNonEmptyString(target, "fork", "target"),
      baseBranch: getNonEmptyString(target, "baseBranch", "target"),
      headSha: getNonEmptyString(target, "headSha", "target"),
    },
    createdAt: getNonEmptyString(raw, "createdAt"),
    planHash: getNonEmptyString(raw, "planHash"),
    caps: {
      maxFiles: getNullableInteger(caps, "maxFiles", "caps", 1),
      spendUsd: getNumber(caps, "spendUsd", "caps"),
      retryCap: getInteger(caps, "retryCap", "caps"),
      fileTimeoutMs: getInteger(caps, "fileTimeoutMs", "caps", 1),
    },
    baselines: readBaselines(getObject(raw, "baselines")),
    skipped,
    files,
  };
  if (plan.planHash !== computePlanHash(files)) {
    throw new Error('Invalid "planHash": does not match the sha256 of the files array');
  }
  return plan;
}

export function loadPlan(path: string): Plan {
  return validatePlan(JSON.parse(readFileSync(path, "utf8")));
}

export type FreezeResult = "written" | "unchanged";

/** Write the plan once and make it read-only. A second write is allowed only with the same hash. */
export function freezePlan(path: string, plan: Plan): FreezeResult {
  const checked = validatePlan(plan);
  if (existsSync(path)) {
    const existing = loadPlan(path);
    if (existing.planHash !== checked.planHash) {
      throw new Error(
        `Plan ${path} is frozen with hash ${existing.planHash}; refusing to replace it with ${checked.planHash}`,
      );
    }
    return "unchanged";
  }
  mkdirSync(dirname(path), { recursive: true });
  writeJsonAtomic(path, checked);
  chmodSync(path, 0o444);
  return "written";
}
