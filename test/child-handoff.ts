// Child for the crash test: a handoff shift that hangs inside file 3 after its delegation is claimed.
import { handoffSetup, runShift } from "./handoff-helpers.ts";
import { makeShiftPlan } from "./shift-helpers.ts";

const [dir, hangOn] = process.argv.slice(2);
if (dir === undefined) {
  throw new Error("usage: child-handoff.ts <dir> [hangSlug]");
}
const { effectsFile: _e, mailbox: _m, ...options } = handoffSetup(dir, makeShiftPlan(), hangOn);
await runShift(options);
