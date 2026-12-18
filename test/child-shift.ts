// Child process for the kill test: runs a 4-file shift whose file tool hangs on one slug.
import { makeShiftPlan, runShift, shiftSetup } from "./shift-helpers.ts";

const [dir, hangOn] = process.argv.slice(2);
if (dir === undefined) {
  throw new Error("usage: child-shift.ts <dir> [hangSlug]");
}
const { effectsFile: _effects, ...options } = shiftSetup(dir, makeShiftPlan(), hangOn);
await runShift(options);
