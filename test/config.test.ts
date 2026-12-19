import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { expandHome, loadShiftConfig, parseShiftConfig } from "../src/config.ts";
import { makeTempDir } from "./helpers.ts";

const shift = {
  targetPath: "~/t",
  fork: "a/b",
  upstream: "c/d",
  baseBranch: "develop",
  targetNodeBin: "~/node/bin",
  tirionBin: "~/.local/bin/tirion",
  workRoot: "~/work",
  runsDir: "runs",
  supervisorId: "sup",
  retryCap: 2,
  fileTimeoutMs: 900000,
  nightlySpendCapUsd: 40,
  maxFiles: null,
  include: ["client/**"],
  exclude: ["**/__tests__/**"],
  typecheckCommands: ["npx tsc --noEmit --preserveSymlinks -p ./client/tsconfig.json"],
};

describe("config", () => {
  it("expands a leading tilde only", () => {
    expect(expandHome("~", "/h")).toBe("/h");
    expect(expandHome("~/x", "/h")).toBe("/h/x");
    expect(expandHome("a/~/x", "/h")).toBe("a/~/x");
    expect(expandHome("~x", "/h")).toBe("~x");
  });

  it("parses and expands paths", () => {
    const config = parseShiftConfig({ shift }, "/h");
    expect(config.targetPath).toBe("/h/t");
    expect(config.tirionBin).toBe("/h/.local/bin/tirion");
    expect(config.workRoot).toBe("/h/work");
    expect(config.maxFiles).toBeNull();
    expect(parseShiftConfig({ shift: { ...shift, maxFiles: 3 } }, "/h").maxFiles).toBe(3);
    expect(config.perFileCapUsd).toBe(2.5);
    expect(parseShiftConfig({ shift: { ...shift, perFileCapUsd: 1.25 } }, "/h").perFileCapUsd).toBe(1.25);
  });

  it("rejects a non-object and a missing shift", () => {
    expect(() => parseShiftConfig([])).toThrow("JSON object");
    expect(() => parseShiftConfig({})).toThrow('"shift"');
  });

  it.each([
    ["targetPath", ""],
    ["fork", 1],
    ["retryCap", -1],
    ["fileTimeoutMs", 0],
    ["nightlySpendCapUsd", "40"],
    ["perFileCapUsd", 0],
    ["perFileCapUsd", "2"],
    ["maxFiles", 0],
    ["runsDir", undefined],
  ])("names the bad field %s", (key, value) => {
    expect(() => parseShiftConfig({ shift: { ...shift, [key]: value } })).toThrow(`shift.${key}`);
  });

  it("loads from a file", () => {
    const file = join(makeTempDir(), "c.json");
    writeFileSync(file, JSON.stringify({ shift }));
    expect(loadShiftConfig(file, "/h").workRoot).toBe("/h/work");
  });
});
