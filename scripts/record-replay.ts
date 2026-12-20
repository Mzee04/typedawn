// Operator script (real Tirion, a few minutes, spends plan quota): runs the Converter on one demo fixture file and
// saves that Tirion subagent session in the plain store ci/replay/subagent-sessions.json, then records its id in
// ci/replay/sessions.json as `baseline` or `candidate`. Usage: node scripts/record-replay.ts --baseline|--candidate
import { mkdirSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { writeJsonAtomic } from "../src/atomic.ts";
import { loadShiftConfig } from "../src/config.ts";
import { buildTaskText } from "../src/converter/prompt.ts";
import { writeNightSettings } from "../src/converter/night-rules.ts";
import { runTirion } from "../src/converter/tirion.ts";
import { prepareWorktree } from "../src/converter/worktree.ts";
import { buildDemoFixture } from "../src/demo/fixture.ts";
import { exec } from "../src/exec.ts";
import { Ledger } from "../src/ledger.ts";
import { devRunPaths } from "../src/paths.ts";
import { usePlainStores } from "../src/plain-stores.ts";

const { values } = parseArgs({ options: { baseline: { type: "boolean" }, candidate: { type: "boolean" } }, strict: true });
if (values.baseline === values.candidate) {
  throw new Error("usage: node scripts/record-replay.ts --baseline | --candidate");
}
const role = values.baseline === true ? "baseline" : "candidate";
usePlainStores();
const root = resolve(import.meta.dirname, "..");
const replayDir = join(root, "ci", "replay");
mkdirSync(replayDir, { recursive: true });
const scratch = join(root, "test", ".tmp", "record-replay");
rmSync(scratch, { recursive: true, force: true });
mkdirSync(scratch, { recursive: true });
const own = loadShiftConfig(resolve(root, "typedawn.config.json"));
const fixture = buildDemoFixture(scratch, own.tirionBin);
const config = loadShiftConfig(fixture.config);
const night = `dev-${new Date().toISOString().slice(0, 10)}-replay-${role}`;
const paths = { ...devRunPaths(root, night), subagentSessions: join(replayDir, "subagent-sessions.json") };
rmSync(paths.nightDir, { recursive: true, force: true });
const ledger = new Ledger(paths.ledger, night);
const file = "client/b.js";
const headSha = (await exec("git", ["rev-parse", "HEAD"], { cwd: fixture.target })).stdout.trim();
const slug = "client__b";
const prepared = await prepareWorktree({ exec, targetPath: config.targetPath, workRoot: config.workRoot, night, slug, file, headSha, ledger });
writeNightSettings(prepared.worktree, prepared.to, config.typecheckCommands);
const result = await runTirion({
  config, paths, ledger, file: prepared.to, worktree: prepared.worktree, attempt: 1,
  taskText: buildTaskText({ file: prepared.to, typecheckCommands: config.typecheckCommands }),
  env: { PATH: `${fixture.bin}:${process.env["PATH"] ?? ""}` },
});
if (!result.ok || result.subagentSessionId === null) {
  throw new Error(`Tirion did not finish the fixture file: ${result.ok ? "no subagent session" : result.detail}`);
}
const sessionsFile = join(replayDir, "sessions.json");
const existing: Record<string, unknown> = existsSync(sessionsFile) ? JSON.parse(readFileSync(sessionsFile, "utf8")) : {};
writeJsonAtomic(sessionsFile, { ...existing, [role]: result.subagentSessionId });
console.log(`recorded ${role} session ${result.subagentSessionId} in ${replayDir}`);
