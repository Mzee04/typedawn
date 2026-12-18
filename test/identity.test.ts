import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkIdentityFiles,
  compareIdentity,
  extractIdentityBlock,
  parseConfig,
  readConfig,
  type Identity,
} from "../src/identity.ts";

const expected: Identity = {
  name: "TypeDawn",
  tagline: "Typed by Morning",
  track: "Night Shift",
  description: "A description.",
};

function block(lines: string[]): string {
  return ["# Title", "<!-- identity:start -->", ...lines, "<!-- identity:end -->", ""].join("\n");
}

const goodLines = [
  "**Name:** TypeDawn",
  "**Tagline:** Typed by Morning",
  "**Track:** Night Shift",
  "**Description:** A description.",
];

describe("compareIdentity", () => {
  it("accepts matching files", () => {
    expect(compareIdentity("README.md", block(goodLines), expected)).toEqual([]);
  });

  it.each([
    ["name", 0, "**Name:** Typedawn"],
    ["tagline", 1, "**Tagline:** Typed by morning"],
    ["track", 2, "**Track:** Night shift"],
    ["description", 3, "**Description:** A description"],
  ])("flags a wrong %s", (field, index, line) => {
    const result = compareIdentity("README.md", block(goodLines.with(index, line)), expected);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ file: "README.md", field, reason: "wrong-value" });
  });

  it("flags a trailing space", () => {
    const lines = goodLines.with(0, "**Name:** TypeDawn ");
    expect(compareIdentity("README.md", block(lines), expected)).toEqual([
      { file: "README.md", field: "name", expected: "TypeDawn", actual: "TypeDawn ", reason: "wrong-value" },
    ]);
  });

  it("flags a missing block", () => {
    const result = compareIdentity("README.md", "# nothing here", expected);
    expect(result).toHaveLength(4);
    expect(result.every((m) => m.reason === "missing-block" && m.actual === undefined)).toBe(true);
  });

  it("flags an unterminated block", () => {
    const result = compareIdentity("README.md", "<!-- identity:start -->\n**Name:** TypeDawn", expected);
    expect(result.map((m) => m.reason)).toEqual(Array(4).fill("missing-block"));
  });

  it("flags a missing field", () => {
    const result = compareIdentity("README.md", block(goodLines.slice(0, 3)), expected);
    expect(result).toEqual([
      { file: "README.md", field: "description", expected: "A description.", actual: undefined, reason: "missing-field" },
    ]);
  });

  it("flags a duplicated field", () => {
    const result = compareIdentity("README.md", block([...goodLines, "**Track:** Night Shift"]), expected);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ field: "track", reason: "duplicate-field" });
  });
});

describe("extractIdentityBlock", () => {
  it("returns the text between the markers", () => {
    expect(extractIdentityBlock("a<!-- identity:start -->x<!-- identity:end -->b")).toBe("x");
  });
});

describe("config and files", () => {
  const configJson = JSON.stringify({ ...expected, identityFiles: ["a.md", "b.md"] });

  it("parses a valid config", () => {
    expect(parseConfig(configJson)).toEqual({ identity: expected, identityFiles: ["a.md", "b.md"] });
  });

  it.each([
    ["a non-object", "42"],
    ["null", "null"],
    ["a non-string field", JSON.stringify({ ...expected, name: 1, identityFiles: [] })],
    ["bad identityFiles", JSON.stringify({ ...expected, identityFiles: "a.md" })],
  ])("rejects %s", (_label, json) => {
    expect(() => parseConfig(json)).toThrow();
  });

  it("reports a second identity file that differs", () => {
    const dir = mkdtempSync(join(tmpdir(), "typedawn-"));
    writeFileSync(join(dir, "a.md"), block(goodLines));
    writeFileSync(join(dir, "b.md"), block(goodLines.with(1, "**Tagline:** Other")));
    writeFileSync(join(dir, "config.json"), configJson);
    const result = checkIdentityFiles(dir, readConfig(join(dir, "config.json")));
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ file: "b.md", field: "tagline", actual: "Other" });
  });
});
