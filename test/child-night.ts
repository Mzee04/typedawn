// Child for the night tests: a real `runNight` with the fake converter that hangs on one slug, with signal handlers on.
import { nightOptions, runNight } from "./night-helpers.ts";

const [dir, target, work, night, hangOn] = process.argv.slice(2);
if (dir === undefined || target === undefined || work === undefined || night === undefined) {
  throw new Error("usage: child-night.ts <dir> <target> <work> <night> [hangSlug]");
}
await runNight({ ...nightOptions(dir, target, work, night, hangOn), signals: true });
