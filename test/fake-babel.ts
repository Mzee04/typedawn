import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const FAKE_CORE = `
const fs = require("node:fs");
const path = require("node:path");
exports.transformSync = (code, opts) => {
  const rc = JSON.parse(fs.readFileSync(path.join(opts.cwd, ".babelrc"), "utf8"));
  const config = { ...rc, ...((rc.env ?? {})[opts.envName] ?? {}) };
  if (/\\bdeclare\\s+\\w+\\s*:/.test(code) && !config.allowDeclareFields) {
    throw new Error(opts.filename + ": TypeScript 'declare' fields must first be transformed by @babel/plugin-transform-typescript.\\n  1 | code frame");
  }
  let out = code.replace(/declare\\s+\\w+\\s*:[^;]*;/g, "");
  out = out.replace(/\\b(\\w+)\\s*:\\s*\\w+;/g, config.emitTypeOnlyFields ? "this.$1 = void 0;" : "");
  return { code: out };
};
`;

/** Writes a stand-in `@babel/core` and a `.babelrc` into `dir`; the fake reads the config to decide what it does. */
export function writeFakeBabel(dir: string, babelrc: Record<string, unknown> | null): void {
  const core = join(dir, "node_modules", "@babel", "core", "index.js");
  mkdirSync(dirname(core), { recursive: true });
  writeFileSync(core, FAKE_CORE);
  if (babelrc !== null) {
    writeFileSync(join(dir, ".babelrc"), JSON.stringify(babelrc));
  }
}
