import { resolve } from "node:path";
import { runReplayCheck } from "../src/ci-replay.ts";
import { exec } from "../src/exec.ts";

const outcome = await runReplayCheck({ dir: resolve(import.meta.dirname, "..", "ci", "replay"), exec, log: (line) => console.log(line) });
process.exitCode = outcome === "failed" ? 1 : 0;
