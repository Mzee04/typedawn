// Runs the Converter once on one file: pure rename, then Tirion under the night rules. No Verifier.
// One-off runs only: the night id must start with `dev-` and everything is written under
// test/.tmp/dev-runs/, never runs/.
import { loadShiftConfig } from "../src/config.ts";
import { exec } from "../src/exec.ts";
import { Ledger } from "../src/ledger.ts";
import { assertDevNightId, devRunPaths } from "../src/paths.ts";
import { writeNightSettings } from "../src/converter/night-rules.ts";
import { buildTaskText } from "../src/converter/prompt.ts";
import { runTirion } from "../src/converter/tirion.ts";
import { prepareWorktree } from "../src/converter/worktree.ts";

const [night, file, headSha, confine] = process.argv.slice(2);
if (night === undefined || file === undefined || headSha === undefined) {
  throw new Error("usage: convert-one.ts <dev-night> <file.js> <headSha> [off|auto|required]");
}
assertDevNightId(night);
const config = loadShiftConfig("typedawn.config.json");
const paths = devRunPaths(process.cwd(), night);
const ledger = new Ledger(paths.ledger, night);
const slug = file.replace(/\.[^.]+$/, "").split("/").join("__");
const wt = await prepareWorktree({ exec, targetPath: config.targetPath, workRoot: config.workRoot, night, slug, file, headSha, ledger });
writeNightSettings(wt.worktree, wt.to, config.typecheckCommands);
const result = await runTirion({
  config, paths, ledger, file: wt.to, worktree: wt.worktree, attempt: 1,
  taskText: buildTaskText({ file: wt.to, typecheckCommands: config.typecheckCommands }),
  ...(confine === undefined ? {} : { confineShell: confine as "off" | "auto" | "required" }),
});
console.log(JSON.stringify({ worktree: wt.worktree, ledger: paths.ledger, result }, null, 2));
