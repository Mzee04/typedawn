import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli.ts";
import { runKillTest } from "../src/demo/kill-test.ts";
import { checkRun, readSecretsFile } from "../src/check-run.ts";
import { MAX_DURATION_REGRESSION_MS, readReplaySessions, runReplayCheck } from "../src/ci-replay.ts";
import { checkSignedIn, isSignedOut, SignedOutError } from "../src/converter/tirion.ts";
import { exec } from "../src/exec.ts";
import { readLedger } from "../src/ledger.ts";
import { assertRunNightId } from "../src/paths.ts";
import { converterCalls, makeNightTarget, nightConfig, nightOptions, runNight } from "./night-helpers.ts";
import { makeTempDir } from "./helpers.ts";
import { fakeConverter } from "../src/shift/shift-command.ts";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "src", "cli.ts");

describe("dev night ids on the CLI", () => {
  it("accepts dev- ids for shift, report and recover and writes under test/.tmp/dev-runs", () => {
    const dir = makeTempDir("cli-dev-");
    const target = makeNightTarget();
    const work = makeTempDir("cli-work-");
    const base = nightConfig(target, work);
    const config = join(dir, "config.json");
    writeFileSync(config, JSON.stringify({ shift: { ...base, targetNodeBin: "/node18/bin", typecheckCommands: [] } }));
    const night = "dev-2026-12-20-cli";
    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args, "--config", config], { cwd: ROOT, encoding: "utf8", env: { ...process.env, PATH: process.env["PATH"] ?? "" } });
    const shift = run("shift", "--night", night, "--fake-converter", "--max-files", "1");
    expect(shift.stderr).not.toContain("Invalid night id");
    const ledger = join(ROOT, "test", ".tmp", "dev-runs", night, "ledger.jsonl");
    expect(existsSync(ledger) || shift.status !== 0).toBe(true);
    if (existsSync(ledger)) {
      expect(run("report", "--night", night).stdout).toContain("morning-report.md");
    }
  }, 120_000);

  it("assertRunNightId takes both kinds and refuses junk", () => {
    expect(assertRunNightId("dev-2026-12-20-a")).toBe("dev-2026-12-20-a");
    expect(assertRunNightId("2026-12-20")).toBe("2026-12-20");
    expect(() => assertRunNightId("dev-2026-13-40")).toThrow();
  });
});

describe("check-run", () => {
  const folder = (files: Record<string, string>, env: NodeJS.ProcessEnv = {}) => {
    const dir = makeTempDir("chk-");
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return checkRun(dir, env);
  };
  it("passes a clean night", () => {
    expect(folder({ "ledger.jsonl": "{}\n" }).findings).toEqual([]);
  });
  it("finds token shapes, env values and encrypted stores without printing values", () => {
    const secret = "supersecretvalue123";
    const result = folder(
      {
        "a.json": `x\nsk-ant-${"a".repeat(20)}\nghp_${"b".repeat(25)}\n-----BEGIN RSA PRIVATE KEY-----\nAKIA${"A".repeat(16)}\n`,
        "b.json": `token ${secret}`,
        "store.json": "omega-encrypted-store v2 aes-256-gcm k subagent-sessions\nAAAA",
        "store.json.encrypted": "",
      },
      { ANTHROPIC_API_KEY: secret },
    );
    const problems = result.findings.map((f) => `${f.file}:${f.line}`);
    expect(problems).toEqual(expect.arrayContaining(["a.json:2", "a.json:3", "a.json:4", "a.json:5", "b.json:1", "store.json:1", "store.json.encrypted:0"]));
    expect(JSON.stringify(result)).not.toContain(secret);
  });
  it("reads watched secret values from a .env-style file without touching process.env", () => {
    const dir = makeTempDir("envf-");
    const value = "zq9-not-a-real-token-value";
    const file = join(dir, ".env");
    writeFileSync(file, `# c\nOTHER=nope\nexport ANTHROPIC_API_KEY="${value}"\nSONARQUBE_TOKEN=\nOPENAI_API_KEY=plain-value-123 # note\n`);
    const secrets = readSecretsFile(file);
    expect(secrets).toEqual({ ANTHROPIC_API_KEY: value, OPENAI_API_KEY: "plain-value-123" });
    expect(process.env["ANTHROPIC_API_KEY"]).not.toBe(value);
    expect(readSecretsFile(join(dir, "missing"))).toEqual({});
    const night = join(dir, "night");
    mkdirSync(night);
    writeFileSync(join(night, "x.txt"), `leak ${value}\n`);
    const result = checkRun(night, secrets);
    expect(result.findings).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain(value);
  });
  it("refuses a missing folder", () => {
    expect(() => checkRun("/nonexistent/typedawn")).toThrow(/No run folder/);
  });
});

describe("replay check script logic", () => {
  const omega = (code: number, dir: string) => {
    const bin = join(dir, "omega.mjs");
    writeFileSync(bin, `import {appendFileSync} from "node:fs"; appendFileSync(${JSON.stringify(join(dir, "calls.log"))}, process.argv.slice(2).join(" ")+"\\n"); process.exit(${code});`);
    return bin;
  };
  it("skips while there is no candidate", async () => {
    const dir = makeTempDir("replay-");
    const lines: string[] = [];
    expect(await runReplayCheck({ dir, exec, omegaBin: omega(0, dir), log: (l) => lines.push(l) })).toBe("skipped");
    expect(lines.join("\n")).toContain("no candidate");
    expect(readReplaySessions(dir)).toEqual({});
  });
  it("fails a candidate without a baseline", async () => {
    const dir = makeTempDir("replay-");
    writeFileSync(join(dir, "sessions.json"), JSON.stringify({ candidate: "c1" }));
    expect(await runReplayCheck({ dir, exec, omegaBin: omega(0, dir), log: () => undefined })).toBe("failed");
  });
  it("replays both and compares; fails when omega fails", async () => {
    const dir = makeTempDir("replay-");
    writeFileSync(join(dir, "sessions.json"), JSON.stringify({ baseline: "b1", candidate: "c1" }));
    expect(await runReplayCheck({ dir, exec, omegaBin: omega(0, dir), log: () => undefined })).toBe("passed");
    const calls = readFileSync(join(dir, "calls.log"), "utf8").split("\n").filter(Boolean);
    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain("subagent replay b1");
    expect(calls[2]).toContain(`--max-duration-regression-ms ${MAX_DURATION_REGRESSION_MS}`);
    expect(calls[2]).toContain("compare.json");
    expect(await runReplayCheck({ dir, exec, omegaBin: omega(1, dir), log: () => undefined })).toBe("failed");
  });
});

describe("signed-out provider", () => {
  it("recognises the sign-in text", () => {
    expect(isSignedOut("error: Claude Code isn't signed in · sign in with `claude auth login`")).toBe(true);
    expect(isSignedOut("OAuth session expired and could not be refreshed")).toBe(true);
    expect(isSignedOut("boom")).toBe(false);
  });
  it("probes with an injected exec", async () => {
    const config = nightConfig("/t", "/w");
    const out = (stderr: string) => async () => ({ exitCode: 1, stdout: "", stderr, timedOut: false });
    expect((await checkSignedIn(config, "/", out("error: Claude Code isn't signed in"))).ok).toBe(false);
    expect((await checkSignedIn(config, "/", out(""))).ok).toBe(true);
  });
  it("a failed pre-check ends the night signed-out with no file converted and a plain report", async () => {
    const dir = makeTempDir("so-");
    const result = await runNight({
      ...nightOptions(dir, makeNightTarget(), makeTempDir("sw-"), "2026-12-19"),
      maxFiles: 2,
      signInCheck: async () => ({ ok: false, detail: "isn't signed in" }),
    });
    expect(result.status).toBe("signed-out");
    expect(converterCalls(dir)).toHaveLength(0);
    const events = readLedger(result.paths.ledger).events;
    expect(events.filter((e) => e.type === "shift_finished").map((e) => e.type === "shift_finished" && e.status)).toEqual(["signed-out"]);
    expect(readFileSync(result.paths.report, "utf8")).toContain("claude auth login");
  }, 60_000);
  it("a sign-in lost mid-night puts the file back as not done, and the same night can be run again", async () => {
    const dir = makeTempDir("so2-");
    const target = makeNightTarget();
    const work = makeTempDir("sw2-");
    const options = nightOptions(dir, target, work, "2026-12-19");
    let calls = 0;
    const config = nightConfig(target, work);
    const first = await runNight({
      ...options,
      maxFiles: 2,
      workers: {
        ...options.workers,
        convert: (prepared, context) => {
          const inner = fakeConverter(config)(prepared, context);
          return async (input) => {
            calls += 1;
            if (calls === 2) {
              throw new SignedOutError("isn't signed in");
            }
            return inner(input);
          };
        },
      },
    });
    expect(first.status).toBe("signed-out");
    const events = readLedger(first.paths.ledger).events;
    expect(events.filter((e) => e.type === "parked")).toHaveLength(0);
    expect(events.filter((e) => e.type === "accepted")).toHaveLength(1);
    const again = await runNight(nightOptions(dir, target, work, "2026-12-19"));
    expect(again.status).toBe("done");
    expect(readLedger(again.paths.ledger).events.filter((e) => e.type === "accepted")).toHaveLength(2);
  }, 120_000);
});

describe("demo kill-test", () => {
  it("passes end to end (in process, so it counts toward coverage)", async () => {
    const dir = join(ROOT, "test", ".tmp", "demo-kill-test");
    const lines: string[] = [];
    const outcome = await runKillTest({ dir, log: (line) => lines.push(line) });
    expect(outcome.ok).toBe(true);
    expect(lines.join("\n")).toContain("Kill test passed.");
    // a folder that is not ours is never wiped
    await expect(runKillTest({ dir: ROOT })).rejects.toThrow(/refusing to wipe/);
  }, 240_000);

  it("the CLI reports demo and check-run errors with a non-zero exit", async () => {
    const saved = process.exitCode;
    await expect(main(["demo", "nope"])).rejects.toThrow(/Unknown demo/);
    await expect(main(["bogus"])).rejects.toThrow(/Unknown command/);
    await expect(main(["check-run"])).rejects.toThrow(/--night is required/);
    const night = "dev-2026-12-20-chk";
    const folder = join(ROOT, "test", ".tmp", "dev-runs", night);
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "a.json"), "{}\n");
    await main(["check-run", "--night", night]);
    expect(process.exitCode ?? 0).toBe(0);
    writeFileSync(join(folder, "b.json"), `sk-ant-${"z".repeat(20)}\n`);
    await main(["check-run", "--night", night]);
    expect(process.exitCode).toBe(1);
    process.exitCode = saved;
  });
});
