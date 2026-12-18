import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readJson, writeJsonAtomic, writeTextAtomic } from "../src/atomic.ts";
import { makeTempDir } from "./helpers.ts";

const isNumberBox = (value: unknown): value is { n: number } =>
  typeof value === "object" && value !== null && typeof (value as { n?: unknown }).n === "number";

describe("atomic", () => {
  it("writes text and leaves no temp file", () => {
    const dir = makeTempDir();
    writeTextAtomic(join(dir, "a.txt"), "hi");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("hi");
    expect(readdirSync(dir)).toEqual(["a.txt"]);
  });

  it("replaces an existing file and round-trips JSON", () => {
    const file = join(makeTempDir(), "a.json");
    writeJsonAtomic(file, { n: 1 });
    writeJsonAtomic(file, { n: 2 });
    expect(readJson(file, isNumberBox)).toEqual({ n: 2 });
  });

  it("rejects a wrong shape and bad JSON", () => {
    const file = join(makeTempDir(), "a.json");
    writeJsonAtomic(file, { n: "x" });
    expect(() => readJson(file, isNumberBox)).toThrow("expected JSON shape");
    writeTextAtomic(file, "{");
    expect(() => readJson(file, isNumberBox)).toThrow();
  });

  it("cleans up the temp file when the rename fails", () => {
    const dir = makeTempDir();
    // renaming a file over a directory fails
    expect(() => writeTextAtomic(dir, "y")).toThrow();
    expect(existsSync(`${dir}.tmp`)).toBe(false);
  });
});
