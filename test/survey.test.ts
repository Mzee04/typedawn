import { cpSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseShiftConfig, type ShiftConfig } from "../src/config.ts";
import { exec as realExec, type Exec, type ExecResult } from "../src/exec.ts";
import { readLedger } from "../src/ledger.ts";
import { loadPlan } from "../src/plan.ts";
import { measureSource } from "../src/surveyor/baselines.ts";
import { selectSourceFiles } from "../src/surveyor/files.ts";
import { globToRegExp } from "../src/surveyor/glob.ts";
import { collectSpecifiers, parseSource, resolveRelative } from "../src/surveyor/imports.ts";
import { parseOpenPrs } from "../src/surveyor/open-prs.ts";
import { survey } from "../src/surveyor/survey.ts";
import { makeTempDir } from "./helpers.ts";

const FIXTURE = resolve(import.meta.dirname, "fixtures/target-mini");
const INCLUDE = ["client/**", "server/**"];
const EXCLUDE = ["**/*.test.*", "**/*.spec.*", "**/__tests__/**", "**/__mocks__/**", "**/*.stories.*", "server/migrations/**", "server/scripts/**"];

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "ignore" });
}

function makeTarget(): string {
  const target = join(makeTempDir("target-"), "mini");
  cpSync(FIXTURE, target, { recursive: true });
  git(target, "init", "-q");
  git(target, "add", ".");
  git(target, "commit", "-q", "-m", "fixture");
  return target;
}

function ok(stdout = ""): ExecResult {
  return { exitCode: 0, stdout, stderr: "", timedOut: false };
}

interface StubOptions {
  prs?: Record<string, unknown[]>;
  ghFails?: boolean;
  typecheckOutput?: string;
}

function stub(options: StubOptions = {}): { exec: Exec; calls: string[] } {
  const calls: string[] = [];
  const exec: Exec = async (command, args, opts) => {
    calls.push([command, ...args].join(" "));
    if (command === "git") {
      return realExec(command, args, opts);
    }
    if (command === "gh") {
      if (options.ghFails === true) {
        return { exitCode: 1, stdout: "", stderr: "gh: not logged in", timedOut: false };
      }
      const repo = args[args.indexOf("--repo") + 1] ?? "";
      return ok(JSON.stringify(options.prs?.[repo] ?? []));
    }
    if (command === "npm") {
      return { exitCode: options.typecheckOutput === undefined ? 0 : 2, stdout: options.typecheckOutput ?? "", stderr: "", timedOut: false };
    }
    if (command === "npx") {
      writeFileSync(args[args.indexOf("--outputFile") + 1] ?? "", JSON.stringify({ numPassedTests: 7, numFailedTests: 1 }));
      return { exitCode: 1, stdout: "", stderr: "", timedOut: false };
    }
    if (command === "node") {
      return { exitCode: 0, stdout: JSON.stringify({ status: "no-babel" }), stderr: "", timedOut: false };
    }
    throw new Error(`unexpected command ${command}`);
  };
  return { exec, calls };
}

function config(target: string): ShiftConfig {
  const work = makeTempDir("work-");
  return parseShiftConfig({
    shift: {
      targetPath: target, fork: "me/fork", upstream: "up/stream", baseBranch: "develop",
      targetNodeBin: "/node18/bin", tirionBin: "/t", workRoot: work, runsDir: "runs",
      supervisorId: "s", staleAfterMs: 300000, retryCap: 2, fileTimeoutMs: 1000, nightlySpendCapUsd: 40, perFileCapUsd: 2.5, maxFiles: null,
      include: INCLUDE, exclude: EXCLUDE, typecheckCommands: [],
    },
  });
}

describe("globs and filtering", () => {
  it("matches ** and * as expected", () => {
    expect(globToRegExp("client/**").test("client/a/b.js")).toBe(true);
    expect(globToRegExp("**/*.test.*").test("client/x.test.js")).toBe(true);
    expect(globToRegExp("**/*.test.*").test("x.test.js")).toBe(true);
    expect(globToRegExp("*.js").test("a/b.js")).toBe(false);
    expect(globToRegExp("a.b").test("axb")).toBe(false);
  });

  it("keeps js and jsx candidates and drops tests, mocks and migrations", () => {
    const files = selectSourceFiles(
      ["client/a.js", "client/b.jsx", "client/c.ts", "client/d.d.ts", "client/__tests__/a.js", "client/__mocks__/m.js",
        "client/a.stories.jsx", "client/a.spec.js", "server/migrations/1.js", "server/scripts/s.js", "other/x.js", "client/c.tsx"],
      { include: INCLUDE, exclude: EXCLUDE },
    );
    expect(files.candidates).toEqual(["client/a.js", "client/b.jsx"]);
    expect(files.typed).toEqual(["client/c.ts", "client/c.tsx"]);
  });
});

describe("imports", () => {
  it("collects every import form with a string literal", () => {
    const text = `import a from "./a"; import "./side"; export * from "./re"; export { x } from "./re2";
      export const y = 1; const c = require("./c"); const d = import("./d"); require(v); import(w); require(\`./t\`);`;
    expect(collectSpecifiers(parseSource("f.jsx", text))).toEqual(["./a", "./side", "./re", "./re2", "./c", "./d"]);
  });

  it("resolves exact, then extensions in order, then index files", () => {
    const files = new Set(["a/b.js", "a/b.ts", "a/c.jsx", "a/d/index.ts", "a/d.css", "a/e.css", "up.js"]);
    expect(resolveRelative("a/x.js", "./b", files)).toBe("a/b.js");
    expect(resolveRelative("a/x.js", "./c", files)).toBe("a/c.jsx");
    expect(resolveRelative("a/x.js", "./d", files)).toBe("a/d/index.ts");
    expect(resolveRelative("a/x.js", "./e.css", files)).toBe("a/e.css");
    expect(resolveRelative("a/x.js", "../up", files)).toBe("up.js");
    expect(resolveRelative("a/x.js", "./nope", files)).toBeUndefined();
  });
});

describe("baselines", () => {
  it("counts any nodes and real suppression comments only", () => {
    const text = readFileSync(join(FIXTURE, "client/types.ts"), "utf8");
    expect(measureSource("client/types.ts", text)).toEqual({ anyCount: 3, suppressions: 1 });
    const more = "/* @ts-nocheck */\n// @ts-ignore\nconst a = 1; // @ts-ignore\n";
    expect(measureSource("x.ts", more).suppressions).toBe(3);
  });
});

describe("open pull requests", () => {
  it("maps files to the first PR url and rejects bad output", () => {
    const json = JSON.stringify([
      { number: 1, url: "u1", files: [{ path: "a.js" }, { path: "b.js" }] },
      { number: 2, url: "u2", files: [{ path: "b.js" }] },
    ]);
    expect([...parseOpenPrs(json, "r")]).toEqual([["a.js", "u1"], ["b.js", "u1"]]);
    expect(() => parseOpenPrs("nope", "r")).toThrow(/JSON/);
    expect(() => parseOpenPrs("{}", "r")).toThrow(/array/);
  });
});

describe("survey", () => {
  it("builds and freezes the plan, skipping files with open PRs", async () => {
    const target = makeTarget();
    const cfg = config(target);
    const runs = makeTempDir("runs-");
    const { exec, calls } = stub({
      prs: { "me/fork": [{ number: 1, url: "https://pr/1", files: [{ path: "client/lazy.js" }] }],
        "up/stream": [{ number: 2, url: "https://pr/2", files: [{ path: "client/cjs.js" }, { path: "client/lazy.js" }] }] },
      typecheckOutput: "a.ts(1,1): error TS2322: x\nb.ts(2,2): error TS1005: y\n",
    });
    const result = await survey({ config: cfg, night: "2026-12-18", exec, runsDir: runs, now: () => new Date("2026-12-18T01:00:00Z") });
    const plan = loadPlan(result.planPath);
    expect(result.planPath).toBe(join(runs, "2026-12-18", "plan.json"));
    expect(statSync(result.planPath).mode & 0o222).toBe(0);
    expect(plan.skipped).toEqual([
      { path: "client/cjs.js", reason: "open-pr", pr: "https://pr/2" },
      { path: "client/lazy.js", reason: "open-pr", pr: "https://pr/1" },
    ]);
    const paths = plan.files.map((file) => file.path);
    expect(paths).toEqual([
      "client/folder/index.js", "client/util.js", "client/a.js", "client/b.js",
      "client/components/Button.jsx", "client/index.jsx", "server/app.js",
    ].sort((x, y) => paths.indexOf(x) - paths.indexOf(y)));
    expect(paths).not.toContain("client/__tests__/util.js");
    expect(paths).not.toContain("server/migrations/001.js");
    const at = (path: string): number => paths.indexOf(path);
    expect(at("client/util.js")).toBeLessThan(at("client/components/Button.jsx"));
    expect(at("client/components/Button.jsx")).toBeLessThan(at("client/index.jsx"));
    expect(at("client/util.js")).toBeLessThan(at("server/app.js"));
    expect(plan.files[at("client/index.jsx")]?.imports).toEqual([
      "client/a.js", "client/b.js", "client/components/Button.jsx", "client/folder/index.js", "client/util.js",
    ]);
    expect(plan.files[at("client/index.jsx")]?.ext).toBe("jsx");
    expect(result.cycles).toEqual([["client/a.js", "client/b.js"]]);
    expect(result.warnings).toEqual([{ file: "client/index.jsx", specifier: "./missing" }]);
    expect(plan.baselines).toEqual({
      jsFiles: 9, tsFiles: 1, anyCount: 3, suppressions: 1, typedFileShare: 0.1,
      tests: { passed: 7, failed: 1 }, typecheck: { errors: 2 }, sonar: null, toolchain: { compiler: "none" },
    });
    expect(plan.target.headSha).toMatch(/^[0-9a-f]{40}$/);
    const events = readLedger(join(runs, "2026-12-18", "ledger.jsonl")).events;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "surveyed", candidates: 9, skipped: 2, planned: 7, cycles: 1, warnings: 1 });
    expect(calls.filter((call) => call.startsWith("gh "))).toHaveLength(2);
    // nothing written in the target checkout
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: target }).toString()).toBe("");
    // a second survey of the same night leaves the frozen plan alone
    const again = await survey({ config: cfg, night: "2026-12-18", exec, runsDir: runs });
    expect(again.freeze).toBe("unchanged");
  });

  it("caps the plan with maxFiles, keeping the leaves first", async () => {
    const target = makeTarget();
    const result = await survey({ config: config(target), night: "2026-12-18", exec: stub().exec, runsDir: makeTempDir("runs-"), maxFiles: 2 });
    expect(result.plan.files).toHaveLength(2);
    expect(result.plan.caps.maxFiles).toBe(2);
  });

  it("fails clearly when gh fails and writes no plan", async () => {
    const runs = makeTempDir("runs-");
    await expect(
      survey({ config: config(makeTarget()), night: "2026-12-18", exec: stub({ ghFails: true }).exec, runsDir: runs }),
    ).rejects.toThrow(/Cannot check open pull requests on me\/fork.*not logged in/);
    expect(existsSync(join(runs, "2026-12-18", "plan.json"))).toBe(false);
  });

  it("fails when the typecheck does not run at all", async () => {
    const failing = stub();
    const exec: Exec = (command, args, opts) =>
      command === "npm" ? Promise.resolve({ exitCode: 1, stdout: "", stderr: "missing script", timedOut: false }) : failing.exec(command, args, opts);
    await expect(
      survey({ config: config(makeTarget()), night: "2026-12-18", exec, runsDir: makeTempDir("runs-") }),
    ).rejects.toThrow(/typecheck did not run/);
  });
});
