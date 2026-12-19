// Child process for the spend kill test: a 3-file shift whose file tool logs a `spend` event for f2 and then hangs.
import { makeShiftPlan, runShift, shiftSetup } from "./shift-helpers.ts";
import { spendFileTool } from "./spend-file-tool.ts";

const [dir, hang] = process.argv.slice(2);
if (dir === undefined) {
  throw new Error("usage: child-spend-shift.ts <dir> [hang]");
}
const { effectsFile: _effects, ...options } = shiftSetup(dir, makeShiftPlan(3));
await runShift({ ...options, fileTool: spendFileTool(options.ledger, hang === "hang") });
