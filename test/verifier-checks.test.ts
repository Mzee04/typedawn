import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ShiftConfig } from "../src/config.ts";
import { exec } from "../src/exec.ts";
import { readLedger, type CheckName } from "../src/ledger.ts";
import { formatReport, typeOne } from "../src/shift/type-one.ts";
import { checkLint } from "../src/verifier/lint.ts";
import { checkSonar } from "../src/verifier/sonar.ts";
import { checkTests, findTests, importsFile, jestProject } from "../src/verifier/tests.ts";
import { checkTsc, commandWords, parseTscErrors } from "../src/verifier/tsc.ts";
import type { CheckFn } from "../src/verifier/types.ts";
import { checkTypesOnly } from "../src/verifier/types-only.ts";
import { DEFAULT_CHECKS, needsHuman } from "../src/verifier/verdict.ts";
import { makeTempDir } from "./helpers.ts";
import { scratch } from "./verifier-helpers.ts";

const npx = (scenario: Record<string, unknown>) => ({ FAKE_NPX: JSON.stringify(scenario) });

describe("tsc", () => {
  const out = "client/a.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.\n  detail line\nclient/b.ts(1,1): error TS2304: Cannot find name 'x'.\n";
  it("parses errors with continuation lines", () => {
    const errors = parseTscErrors(out);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatchObject({ file: "client/a.ts", line: 3, code: "TS2322" });
    expect(errors[0]?.message).toContain("detail line");
    expect(commandWords("npx  tsc --noEmit")).toEqual(["npx", "tsc", "--noEmit"]);
  });

  it("passes on a clean run", async () => {
    const s = await scratch({ typed: "export const a = 1;\n", env: npx({ tsc: { out: "", code: 0 } }) });
    expect((await checkTsc(s.context)).status).toBe("pass");
  });

  it("rejects with the changed file's errors first, then new ones", async () => {
    const s = await scratch({ typed: "export const a = 1;\n", env: npx({ tsc: { out: `client/b.ts(1,1): error TS2304: Cannot find name 'x'.\n${out}`, code: 2 } }) });
    const result = await checkTsc(s.context);
    expect(result.status).toBe("reject");
    if (result.status === "reject") {
      expect(result.messages[0]).toMatch(/^client\/a\.ts:3 TS2322/);
      expect(result.messages.some((m) => m.startsWith("client/b.ts:1 TS2304"))).toBe(true);
    }
  });

  it("ignores baseline errors elsewhere (by count and by key)", async () => {
    const env = npx({ tsc: { out: "client/b.ts(1,1): error TS2304: Cannot find name 'x'.\n", code: 2 } });
    const s = await scratch({ typed: "export const a = 1;\n", env });
    expect((await checkTsc({ ...s.context, baseline: { typecheckErrors: 1 } })).status).toBe("pass");
    expect((await checkTsc({ ...s.context, baseline: { typecheckErrors: 0, typecheckKeys: new Set(["client/b.ts:TS2304"]) } })).status).toBe("pass");
    expect((await checkTsc({ ...s.context, baseline: { typecheckErrors: 0, typecheckKeys: new Set() } })).status).toBe("reject");
  });

  it("rejects a crash with no parsable errors", async () => {
    const s = await scratch({ typed: "export const a = 1;\n", env: npx({ tsc: { out: "boom", code: 1 } }) });
    const result = await checkTsc(s.context);
    expect(result).toMatchObject({ status: "reject" });
    if (result.status === "reject") {
      expect(result.messages[0]).toContain("exited 1");
    }
  });
});

describe("lint", () => {
  const report = (messages: unknown[]) => JSON.stringify([{ filePath: "x", messages }]);
  it("passes", async () => {
    const s = await scratch({ typed: "export const a = 1;\n", env: npx({ eslint: { out: report([{ ruleId: "w", severity: 1, message: "warn" }]), code: 0 } }) });
    expect(await checkLint(s.context)).toMatchObject({ status: "pass", detail: { warnings: "1" } });
  });
  it("rejects with messages", async () => {
    const s = await scratch({ typed: "export const a = 1;\n", env: npx({ eslint: { out: report([{ ruleId: "no-unused-vars", severity: 2, message: "unused", line: 2, column: 4 }]), code: 1 } }) });
    const result = await checkLint(s.context);
    expect(result).toMatchObject({ status: "reject", messages: ["client/a.ts:2:4 no-unused-vars unused"] });
  });
  it("rejects an exit code with no messages", async () => {
    const s = await scratch({ typed: "export const a = 1;\n", env: npx({ eslint: { out: report([]), code: 1 } }) });
    expect((await checkLint(s.context)).status).toBe("reject");
  });
  it("parks when eslint gives no report", async () => {
    const s = await scratch({ typed: "export const a = 1;\n", env: npx({ eslint: { out: "not json", err: "bad config", code: 2 } }) });
    expect(await checkLint(s.context)).toMatchObject({ status: "park", reason: "needs-human" });
  });
  it("parks when the report is not a list", async () => {
    const s = await scratch({ typed: "export const a = 1;\n", env: npx({ eslint: { out: "{}", code: 0 } }) });
    expect((await checkLint(s.context)).status).toBe("park");
  });
});

describe("tests", () => {
  const files = {
    "client/a.test.js": "test('a', () => {});\n",
    "client/__tests__/b.js": "test('b', () => {});\n",
    "client/other/c.test.js": "import { a } from '../a';\n",
    "client/other/d.test.js": "import { z } from '../z';\n",
    "server/s.test.js": "test('s', () => {});\n",
  };
  it("finds same-folder and importing tests in the file's project", async () => {
    const s = await scratch({ typed: "export const a = 1;\n", files });
    const found = await findTests(s.context);
    expect(found.basis).toBe("folder+importers");
    expect(found.paths.sort()).toEqual(["client/__tests__/b.js", "client/a.test.js", "client/other/c.test.js"]);
  });
  it("falls back to the project when none is found", async () => {
    const s = await scratch({ typed: "export const a = 1;\n" });
    expect(await findTests(s.context)).toEqual({ paths: [], basis: "project" });
  });
  it("resolves import specifiers", () => {
    expect(importsFile("client/x/t.js", "const a = require('../a.js')", "client/a.ts")).toBe(true);
    expect(importsFile("client/t.js", "import x from './dir'", "client/dir/index.ts")).toBe(true);
    expect(importsFile("client/t.js", "import x from 'pkg'", "client/pkg.ts")).toBe(false);
    expect(jestProject("server/a.ts")).toBe("server");
  });
  it("passes and runs with CI=true", async () => {
    const log = join(makeTempDir("log-"), "npx.jsonl");
    const s = await scratch({ typed: "export const a = 1;\n", files, env: { ...npx({ jest: { out: JSON.stringify({ numTotalTests: 2, numFailedTests: 0, testResults: [] }), code: 0 } }), FAKE_NPX_LOG: log } });
    expect(await checkTests(s.context)).toMatchObject({ status: "pass", detail: { project: "client", total: "2" } });
    const call = JSON.parse(readFileSync(log, "utf8").trim()) as { rest: string[]; ci: string };
    expect(call.ci).toBe("true");
    expect(call.rest.slice(0, 3)).toEqual(["--selectProjects", "client", "--json"]);
  });
  it("rejects with failing test names and the first lines", async () => {
    const json = { numTotalTests: 1, numFailedTests: 1, testResults: [{ name: "x", status: "failed", assertionResults: [{ fullName: "a does b", status: "failed", failureMessages: ["Error: nope\n  at line1\n  at line2"] }] }] };
    const s = await scratch({ typed: "export const a = 1;\n", env: npx({ jest: { out: `noise\n${JSON.stringify(json)}`, code: 1 } }) });
    const result = await checkTests(s.context);
    expect(result.status).toBe("reject");
    if (result.status === "reject") {
      expect(result.messages[0]).toContain("a does b");
      expect(result.messages[0]).toContain("Error: nope");
      expect(result.messages[result.messages.length - 1]).toContain("`npx jest --selectProjects client --json");
      expect(result.messages[result.messages.length - 1]).toContain("2>&1 | head -40");
    }
  });
  it("rejects a suite that failed to run, and an exit with no failures", async () => {
    const suite = { numTotalTests: 0, testResults: [{ name: "s.test.js", status: "failed", message: "Cannot find module" }] };
    const s = await scratch({ typed: "export const a = 1;\n", env: npx({ jest: { out: JSON.stringify(suite), code: 1 } }) });
    const first = await checkTests(s.context);
    expect(first.status === "reject" && first.messages[0]).toContain("failed to run");
    const t = await scratch({ typed: "export const a = 1;\n", env: npx({ jest: { out: JSON.stringify({ testResults: [] }), code: 1 } }) });
    const second = await checkTests(t.context);
    expect(second.status === "reject" && second.messages[0]).toContain("no failing test");
  });
  it("parks when jest gives no JSON", async () => {
    const s = await scratch({ typed: "export const a = 1;\n", env: npx({ jest: { out: "oops", code: 1 } }) });
    expect((await checkTests(s.context)).status).toBe("park");
    const t = await scratch({ typed: "export const a = 1;\n", env: npx({ jest: { out: "{bad", code: 1 } }) });
    expect((await checkTests(t.context)).status).toBe("park");
  });
});

describe("sonar", () => {
  it("is skipped without a token", async () => {
    const s = await scratch({ typed: "export const a = 1;\n" });
    expect(await checkSonar(s.context)).toEqual({ status: "skipped", reason: "no-sonar-token" });
    expect(await checkSonar({ ...s.context, sonar: { token: "" } })).toMatchObject({ status: "skipped" });
    expect(await checkSonar({ ...s.context, sonar: { token: "t" } })).toMatchObject({ status: "skipped", reason: "sonar-fetch-not-implemented" });
  });
  it("keeps issues on changed lines and rejects at or above the threshold", async () => {
    const s = await scratch({ typed: "export const a = 1;\n" });
    const issues = [
      { rule: "r1", line: 1, severity: "MAJOR", message: "m1" },
      { rule: "r2", line: 9, severity: "BLOCKER", message: "elsewhere" },
      { rule: "r3", line: 1, severity: "MINOR", message: "minor" },
    ];
    const result = await checkSonar({ ...s.context, sonar: { token: "t", fetchIssues: async () => issues, changedLines: new Set([1]) } });
    expect(result).toMatchObject({ status: "reject", messages: ["client/a.ts:1 MAJOR r1 m1"] });
    const clean = await checkSonar({ ...s.context, sonar: { token: "t", fetchIssues: async () => issues, rejectSeverities: ["info"] } });
    expect(clean.status).toBe("pass");
  });
});

// ---- the retry loop, with a fake Converter ----

const TYPECHECK = ["npx tsc --noEmit --preserveSymlinks -p ./client/tsconfig.json"];

async function repo(dir: string): Promise<string> {
  const target = join(dir, "target");
  mkdirSync(join(target, "client"), { recursive: true });
  writeFileSync(join(target, "client", "a.js"), "export const a = 1;\nexport const b = a + 1;\n");
  writeFileSync(join(target, ".gitignore"), "node_modules\n");
  const run = (args: string[]) => exec("git", args, { cwd: target });
  await run(["init", "-q", "-b", "main"]);
  await run(["add", "-A"]);
  await run(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"]);
  return (await run(["rev-parse", "HEAD"])).stdout.trim();
}

const GOOD = "export const a: number = 1;\nexport const b: number = a + 1;\n";
const BAD = "export const a: number = 1;\nexport const b: number = a + 2;\n";

async function loop(attempts: string[], checkOverrides: Partial<Record<CheckName, CheckFn>> = {}, finalText = "", spendUsd = 0) {
  const dir = makeTempDir("loop-");
  const sha = await repo(dir);
  const config: ShiftConfig = {
    targetPath: join(dir, "target"), fork: "f", upstream: "u", baseBranch: "main", targetNodeBin: "/nonexistent",
    tirionBin: "unused", workRoot: join(dir, "work"), runsDir: "runs", supervisorId: "s", staleAfterMs: 1,
    retryCap: 2, fileTimeoutMs: 1000, nightlySpendCapUsd: 40, perFileCapUsd: 2.5, maxFiles: null, include: [], exclude: [], typecheckCommands: TYPECHECK, startAt: "22:30",
  };
  const seen: { attempt: number; rejection: string | undefined; sessionId: string | null }[] = [];
  const pass: CheckFn = async () => ({ status: "pass", detail: {} });
  const report = await typeOne({
    config, root: dir, night: "dev-2026-12-19-t", file: "client/a.js", headSha: sha,
    workers: {
      checks: { ...DEFAULT_CHECKS, tsc: pass, lint: pass, tests: pass, ...checkOverrides },
      convert: (prepared, context) => async (input) => {
        seen.push({ attempt: input.attempt, rejection: input.rejection, sessionId: input.sessionId });
        if (spendUsd > 0) {
          context.ledger.append({ type: "spend", file: prepared.to, sessionId: "sess_1", attempt: input.attempt, usd: spendUsd, coveredUsd: 0, inputTokens: 1, outputTokens: 1, nightTotalUsd: spendUsd, capUsd: 40 });
        }
        writeFileSync(join(prepared.worktree, prepared.to), attempts[Math.min(input.attempt, attempts.length) - 1] ?? "");
        return { ok: true, sessionId: "sess_1", subagentSessionId: "sub", costUsd: 0.5, coveredUsd: 0, finalText, status: "completed" };
      },
    },
  });
  const ledger = readLedger(join(dir, "test", ".tmp", "dev-runs", "dev-2026-12-19-t", "ledger.jsonl")).events;
  return { report, seen, ledger, dir };
}

describe("retry loop", () => {
  it("accepts on the first attempt, commits, and skips sonar", async () => {
    const { report, ledger, dir } = await loop([GOOD]);
    expect(report).toMatchObject({ verdict: "accepted", attempts: 1, costUsd: 0.5 });
    expect(ledger.map((e) => e.type)).toEqual(["started", "renamed", "proof", "check_skipped", "proof", "proof", "proof", "check_skipped", "accepted"]);
    const log = await exec("git", ["log", "--format=%s%n%b", "-2"], { cwd: join(dir, "work", "dev-2026-12-19-t", "client__a") });
    expect(log.stdout).toContain("TypeDawn: add types to client/a.ts");
    expect(log.stdout).toContain("Tirion session: sess_1");
    expect(formatReport(report)).toContain("verdict:  accepted");
  });

  it("rejects on attempt 1, resumes the same session with the exact messages, accepts on attempt 2", async () => {
    const { report, seen, ledger } = await loop([BAD, GOOD]);
    expect(report).toMatchObject({ verdict: "accepted", attempts: 2, costUsd: 1 });
    expect(seen[1]).toMatchObject({ attempt: 2, sessionId: "sess_1" });
    expect(seen[1]?.rejection).toContain("Check types-only rejected the file");
    expect(seen[1]?.rejection).toContain("+export const b = a + 2;");
    expect(ledger.map((e) => e.type).filter((t) => ["rejected", "retry", "accepted"].includes(t))).toEqual(["rejected", "retry", "accepted"]);
    expect(report.rejections).toHaveLength(1);
    expect(formatReport(report)).toContain("attempt 1 rejected by types-only");
  });

  it("parks retry-cap after three rejections", async () => {
    const { report, seen, ledger } = await loop([BAD]);
    expect(report).toMatchObject({ verdict: "parked", parkReason: "retry-cap", attempts: 3 });
    expect(seen).toHaveLength(3);
    expect(ledger.filter((e) => e.type === "rejected")).toHaveLength(3);
    expect(ledger.filter((e) => e.type === "retry")).toHaveLength(2);
    expect(ledger[ledger.length - 1]).toMatchObject({ type: "parked", reason: "retry-cap" });
  });

  it("parks spend-cap after attempt 1 when the file has reached its per-file cap, without a retry", async () => {
    const { report, seen, ledger } = await loop([BAD, GOOD], {}, "", 2.5);
    expect(report).toMatchObject({ verdict: "parked", parkReason: "spend-cap", attempts: 1 });
    expect(seen).toHaveLength(1);
    expect(ledger.filter((e) => e.type === "retry")).toHaveLength(0);
    expect(ledger[ledger.length - 1]).toMatchObject({ type: "parked", reason: "spend-cap" });
  });

  it("retries while the file is under its per-file cap", async () => {
    const { report, seen } = await loop([BAD, GOOD], {}, "", 1);
    expect(report).toMatchObject({ verdict: "accepted", attempts: 2 });
    expect(seen).toHaveLength(2);
  });

  it("parks runtime-change at once, without a retry", async () => {
    const { report, seen } = await loop(["export enum E { A }\n"]);
    expect(report).toMatchObject({ verdict: "parked", parkReason: "runtime-change", attempts: 1 });
    expect(seen).toHaveLength(1);
  });

  it("parks needs-human, with Tirion's reason, without spending a retry", async () => {
    const { report, seen, ledger } = await loop([GOOD], {}, "NEEDS-HUMAN: the class needs a field initializer.");
    expect(report).toMatchObject({ verdict: "parked", parkReason: "needs-human", attempts: 1 });
    expect(seen).toHaveLength(1);
    expect(ledger.filter((e) => e.type === "retry")).toHaveLength(0);
    expect(ledger[ledger.length - 1]).toMatchObject({ type: "parked", reason: "needs-human", detail: "the class needs a field initializer." });
    expect(needsHuman("done, NEEDS-HUMAN: later")).toBeNull();
    expect(needsHuman("NEEDS-HUMAN:")).toContain("no reason");
  });

  it("carries the exact jest command in the retry message", async () => {
    let calls = 0;
    const tests: CheckFn = async () =>
      ++calls === 1
        ? { status: "reject", messages: ["a fails", "To reproduce, run exactly this command: `npx jest --selectProjects client --json client/a.test.js`"], detail: {} }
        : { status: "pass", detail: {} };
    const { seen } = await loop([GOOD], { tests });
    expect(seen[1]?.rejection).toContain("npx jest --selectProjects client --json client/a.test.js");
  });

  it("accepts an untouched file as a rename-only conversion", async () => {
    const { report, seen, ledger } = await loop(["export const a = 1;\nexport const b = a + 1;\n"]);
    expect(report).toMatchObject({ verdict: "accepted", attempts: 1, renameOnly: true });
    expect(seen).toHaveLength(1);
    expect(ledger.filter((e) => e.type === "accepted")).toMatchObject([{ renameOnly: true }]);
    expect(formatReport(report)).toContain("(rename only)");
  });

  it("a later check's reject goes back to Tirion too (tsc)", async () => {
    let calls = 0;
    const tsc: CheckFn = async () => (++calls === 1 ? { status: "reject", messages: ["client/a.ts:1 TS2322 bad"], detail: {} } : { status: "pass", detail: {} });
    const { report, seen } = await loop([GOOD], { tsc });
    expect(report.attempts).toBe(2);
    expect(seen[1]?.rejection).toContain("TS2322 bad");
  });
});

describe("type-one failure handling", () => {
  it("parks when Tirion fails", async () => {
    const dir = makeTempDir("loop-");
    const sha = await repo(dir);
    const config = { targetPath: join(dir, "target"), fork: "f", upstream: "u", baseBranch: "main", targetNodeBin: "", tirionBin: "x", workRoot: join(dir, "work"), runsDir: "runs", supervisorId: "s", staleAfterMs: 1, retryCap: 2, fileTimeoutMs: 1000, nightlySpendCapUsd: 1, perFileCapUsd: 2.5, maxFiles: null, include: [], exclude: [], typecheckCommands: TYPECHECK, startAt: "22:30" } satisfies ShiftConfig;
    const report = await typeOne({
      config, root: dir, night: "dev-2026-12-19-u", file: "client/a.js", headSha: sha,
      workers: { convert: () => async () => ({ ok: false, reason: "tirion-timeout", detail: "slow", sessionId: null, subagentSessionId: null, status: null }) },
    });
    expect(report).toMatchObject({ verdict: "parked", parkReason: "tirion-timeout" });
    expect(formatReport(report)).toContain("(tirion-timeout)");
  });
  async function refusals(plan: ("refused" | "ok")[]) {
    const dir = makeTempDir("loop-");
    const sha = await repo(dir);
    const config = { targetPath: join(dir, "target"), fork: "f", upstream: "u", baseBranch: "main", targetNodeBin: "", tirionBin: "x", workRoot: join(dir, "work"), runsDir: "runs", supervisorId: "s", staleAfterMs: 1, retryCap: 2, fileTimeoutMs: 1000, nightlySpendCapUsd: 1, perFileCapUsd: 2.5, maxFiles: null, include: [], exclude: [], typecheckCommands: TYPECHECK, startAt: "22:30" } satisfies ShiftConfig;
    const seen: { attempt: number; rejection: string | undefined; sessionId: string | null }[] = [];
    const report = await typeOne({
      config, root: dir, night: "dev-2026-12-19-v", file: "client/a.js", headSha: sha,
      workers: {
        checks: { ...DEFAULT_CHECKS, tsc: async () => ({ status: "pass", detail: {} }), lint: async () => ({ status: "pass", detail: {} }), tests: async () => ({ status: "pass", detail: {} }) },
        convert: (prepared, context) => async (input) => {
          seen.push({ attempt: input.attempt, rejection: input.rejection, sessionId: input.sessionId });
          if ((plan[Math.min(input.attempt, plan.length) - 1] ?? "ok") === "refused") {
            context.ledger.append({ type: "permission_refused", file: prepared.to, attempt: input.attempt, tool: "shell", target: "grep node_modules" });
            return { ok: false, reason: "permission-refused", detail: "permission: shell, grep node_modules", sessionId: "sess_1", subagentSessionId: "sub", status: "failed" };
          }
          writeFileSync(join(prepared.worktree, prepared.to), GOOD);
          return { ok: true, sessionId: "sess_1", subagentSessionId: "sub", costUsd: 0.1, coveredUsd: 0, finalText: "", status: "completed" };
        },
      },
    });
    return { report, seen, ledger: readLedger(join(dir, "test", ".tmp", "dev-runs", "dev-2026-12-19-v", "ledger.jsonl")).events };
  }

  it("resumes the session after a refused shell command and accepts on the retry", async () => {
    const { report, seen, ledger } = await refusals(["refused", "ok"]);
    expect(report).toMatchObject({ verdict: "accepted", attempts: 2 });
    expect(seen[1]).toMatchObject({ attempt: 2, sessionId: "sess_1" });
    expect(seen[1]?.rejection).toContain("was refused");
    expect(seen[1]?.rejection).toContain("no shell reads or searches");
    expect(seen[1]?.rejection).toContain("your own read tool");
    expect(seen[1]?.rejection).toContain("only shell commands allowed are the check commands");
    expect(ledger.filter((e) => e.type === "permission_refused")).toHaveLength(1);
    expect(ledger.filter((e) => e.type === "retry")).toHaveLength(1);
  });

  it("parks permission-refused when the refusals use up the retry cap", async () => {
    const { report, seen, ledger } = await refusals(["refused"]);
    expect(report).toMatchObject({ verdict: "parked", parkReason: "permission-refused", attempts: 3 });
    expect(seen).toHaveLength(3);
    expect(ledger.filter((e) => e.type === "retry")).toHaveLength(2);
    expect(ledger[ledger.length - 1]).toMatchObject({ type: "parked", reason: "permission-refused" });
  });

  it("types-only is first in the default order", () => {
    expect(DEFAULT_CHECKS["types-only"]).toBe(checkTypesOnly);
  });
});
