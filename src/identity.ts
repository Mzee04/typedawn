import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const IDENTITY_FIELDS = ["name", "tagline", "track", "description"] as const;

export type IdentityField = (typeof IDENTITY_FIELDS)[number];
export type Identity = Record<IdentityField, string>;

export interface IdentityConfig {
  identity: Identity;
  identityFiles: string[];
}

export type MismatchReason = "missing-block" | "missing-field" | "duplicate-field" | "wrong-value";

export interface Mismatch {
  file: string;
  field: IdentityField;
  expected: string;
  actual: string | undefined;
  reason: MismatchReason;
}

const BLOCK_START = "<!-- identity:start -->";
const BLOCK_END = "<!-- identity:end -->";

function labelOf(field: IdentityField): string {
  return `**${field.charAt(0).toUpperCase()}${field.slice(1)}:** `;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function parseConfig(json: string): IdentityConfig {
  const raw: unknown = JSON.parse(json);
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Config must be a JSON object");
  }
  const record = raw as Record<string, unknown>;
  const identity = {} as Identity;
  for (const field of IDENTITY_FIELDS) {
    const value = record[field];
    if (typeof value !== "string") {
      throw new Error(`Config field "${field}" must be a string`);
    }
    identity[field] = value;
  }
  const identityFiles = record["identityFiles"];
  if (!isStringArray(identityFiles)) {
    throw new Error('Config field "identityFiles" must be an array of strings');
  }
  return { identity, identityFiles };
}

export function readConfig(path: string): IdentityConfig {
  return parseConfig(readFileSync(path, "utf8"));
}

export function extractIdentityBlock(markdown: string): string | undefined {
  const start = markdown.indexOf(BLOCK_START);
  if (start === -1) {
    return undefined;
  }
  const bodyStart = start + BLOCK_START.length;
  const end = markdown.indexOf(BLOCK_END, bodyStart);
  if (end === -1) {
    return undefined;
  }
  return markdown.slice(bodyStart, end);
}

export function compareIdentity(file: string, markdown: string, expected: Identity): Mismatch[] {
  const block = extractIdentityBlock(markdown);
  if (block === undefined) {
    return IDENTITY_FIELDS.map((field) => ({
      file,
      field,
      expected: expected[field],
      actual: undefined,
      reason: "missing-block",
    }));
  }
  const lines = block.split("\n");
  const mismatches: Mismatch[] = [];
  for (const field of IDENTITY_FIELDS) {
    const label = labelOf(field);
    const values = lines
      .filter((line) => line.startsWith(label))
      .map((line) => line.slice(label.length));
    const [first] = values;
    const base = { file, field, expected: expected[field] };
    if (first === undefined) {
      mismatches.push({ ...base, actual: undefined, reason: "missing-field" });
    } else if (values.length > 1) {
      mismatches.push({ ...base, actual: values.join(" | "), reason: "duplicate-field" });
    } else if (first !== expected[field]) {
      mismatches.push({ ...base, actual: first, reason: "wrong-value" });
    }
  }
  return mismatches;
}

export function checkIdentityFiles(rootDir: string, config: IdentityConfig): Mismatch[] {
  return config.identityFiles.flatMap((file) =>
    compareIdentity(file, readFileSync(resolve(rootDir, file), "utf8"), config.identity),
  );
}
