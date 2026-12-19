import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Exec } from "./exec.ts";

/** What the target's own compiler does with class fields; recorded in the plan by the Surveyor. */
export type Toolchain =
  | { compiler: "none" }
  | {
      compiler: "babel";
      declareFields: "breaks-build" | "ok";
      typeOnlyFields: "emitted" | "erased";
    };

export const NO_TOOLCHAIN: Toolchain = { compiler: "none" };

export type BabelResult =
  | { status: "ok"; output: string }
  | { status: "error"; message: string }
  | { status: "no-babel" };

/** Runs in the target's folder with its Node, so `@babel/core` and `.babelrc` are the target's own. */
const SCRIPT = `
const { createRequire } = require("node:module");
const fs = require("node:fs");
let babel;
try {
  babel = createRequire(process.cwd() + "/")("@babel/core");
} catch {
  console.log(JSON.stringify({ status: "no-babel" }));
  process.exit(0);
}
const [, filename, envName] = process.argv;
const code = process.env.TYPEDAWN_CODE ?? fs.readFileSync(filename, "utf8");
try {
  const result = babel.transformSync(code, {
    filename,
    cwd: process.cwd(),
    ...(envName ? { envName } : {}),
  });
  console.log(JSON.stringify({ status: "ok", output: result?.code ?? "" }));
} catch (error) {
  console.log(JSON.stringify({ status: "error", message: String(error && error.message ? error.message : error) }));
}
`;

export interface BabelRun {
  exec: Exec;
  /** The folder holding the target's `node_modules` and `.babelrc` (the checkout or a worktree). */
  cwd: string;
  nodeBin: string;
  /** Path of the file, relative to `cwd`; decides which `.babelrc` and overrides apply. */
  filename: string;
  /** Compile this text instead of reading `filename`. */
  code?: string;
  envName?: string;
  env?: Record<string, string>;
}

export async function compileWithBabel(run: BabelRun): Promise<BabelResult> {
  const result = await run.exec(
    "node",
    ["-e", SCRIPT, run.filename, run.envName ?? ""],
    {
      cwd: run.cwd,
      nodeBin: run.nodeBin,
      timeoutMs: 120_000,
      env: {
        ...run.env,
        ...(run.code === undefined ? {} : { TYPEDAWN_CODE: run.code }),
      },
    },
  );
  const line = result.stdout.trim().split("\n").pop() ?? "";
  try {
    const value = JSON.parse(line) as BabelResult;
    if (
      value.status === "ok" ||
      value.status === "error" ||
      value.status === "no-babel"
    ) {
      return value;
    }
  } catch {
    // fall through
  }
  return {
    status: "error",
    message: `babel did not run: ${(result.stderr || result.stdout).trim().split("\n").slice(-3).join(" ")}`,
  };
}

/** The `env` names the target's `.babelrc` defines (for example `test`, `production`); none means one default compile. */
export function babelEnvs(root: string): (string | undefined)[] {
  for (const name of [".babelrc", ".babelrc.json"]) {
    const path = join(root, name);
    if (!existsSync(path)) {
      continue;
    }
    try {
      const value: unknown = JSON.parse(readFileSync(path, "utf8"));
      const env =
        typeof value === "object" && value !== null
          ? (value as { env?: unknown }).env
          : undefined;
      if (
        typeof env === "object" &&
        env !== null &&
        Object.keys(env).length > 0
      ) {
        return Object.keys(env);
      }
    } catch {
      // an unreadable config is left to Babel itself to report
    }
    return [undefined];
  }
  return [undefined];
}

export function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

/** Compiles two small probes with the target's Babel in each env it defines. */
export async function probeToolchain(input: {
  exec: Exec;
  targetPath: string;
  nodeBin: string;
  /** A folder under the target (for example `client`) so the probe file picks up the right `.babelrc`. */
  folder: string;
}): Promise<Toolchain> {
  const filename = `${input.folder === "" ? "." : input.folder}/__typedawn_probe__.ts`;
  const run = (code: string, envName: string | undefined) =>
    compileWithBabel({
      exec: input.exec,
      cwd: input.targetPath,
      nodeBin: input.nodeBin,
      filename,
      code,
      ...(envName === undefined ? {} : { envName }),
    });
  let declareBreaks = false;
  let typeOnlyEmitted = false;
  for (const envName of babelEnvs(input.targetPath)) {
    const declared = await run(
      "class Probe { declare text: string; }\n",
      envName,
    );
    if (declared.status === "no-babel") {
      return NO_TOOLCHAIN;
    }
    declareBreaks ||= declared.status === "error";
    const plain = await run("class Probe { text: string; }\n", envName);
    // A probe that does not compile at all proves nothing about erasure: count it as emitted.
    typeOnlyEmitted ||=
      plain.status === "error" ||
      (plain.status === "ok" && /\btext\b/.test(plain.output));
  }
  return {
    compiler: "babel",
    declareFields: declareBreaks ? "breaks-build" : "ok",
    typeOnlyFields: typeOnlyEmitted ? "emitted" : "erased",
  };
}
