// Runs the real Converter (Tirion) plus the Verifier end to end on one file, with a `dev-` night id.
// One-off runs only: everything is written under test/.tmp/dev-runs/, never runs/.
// usage: node scripts/type-one.ts <dev-night> <file.js> [headSha] [baselineTypecheckErrors]
// SONARQUBE_TOKEN is read if set (the Sonar check is skipped without it).
import { loadShiftConfig } from "../src/config.ts";
import { exec } from "../src/exec.ts";
import { probeToolchain } from "../src/toolchain.ts";
import { formatReport, typeOne } from "../src/shift/type-one.ts";

const [night, file, sha, baseline] = process.argv.slice(2);
if (night === undefined || file === undefined) {
  throw new Error("usage: type-one.ts <dev-night> <file.js> [headSha] [baselineTypecheckErrors]");
}
const config = loadShiftConfig("typedawn.config.json");
const headSha = sha ?? (await exec("git", ["rev-parse", "HEAD"], { cwd: config.targetPath })).stdout.trim();
const toolchain = await probeToolchain({
  exec,
  targetPath: config.targetPath,
  nodeBin: config.targetNodeBin,
  folder: file.includes("/") ? file.slice(0, file.indexOf("/")) : "client",
});
process.stdout.write(`toolchain ${JSON.stringify(toolchain)}\n`);
const report = await typeOne({
  toolchain,
  config,
  root: process.cwd(),
  night,
  file,
  headSha,
  ...(baseline === undefined ? {} : { baselineErrors: Number(baseline) }),
  workers: { sonar: { token: process.env["SONARQUBE_TOKEN"] } },
});
process.stdout.write(formatReport(report));
process.exitCode = report.verdict === "accepted" ? 0 : 1;
