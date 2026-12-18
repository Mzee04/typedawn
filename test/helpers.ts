import { mkdirSync, mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";

const TMP_ROOT = resolve(import.meta.dirname, ".tmp");

export function makeTempDir(prefix = "t-"): string {
  mkdirSync(TMP_ROOT, { recursive: true });
  return mkdtempSync(join(TMP_ROOT, prefix));
}
