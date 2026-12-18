import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkIdentityFiles, readConfig } from "../src/identity.ts";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = process.argv[2] ?? resolve(rootDir, "typedawn.config.json");
const config = readConfig(configPath);
const mismatches = checkIdentityFiles(dirname(resolve(configPath)), config);

for (const { file, field, expected, actual, reason } of mismatches) {
  console.error(
    `${file}: ${field} ${reason}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
}

if (mismatches.length > 0) {
  process.exit(1);
}
console.log(`Identity OK in ${config.identityFiles.length} file(s).`);
