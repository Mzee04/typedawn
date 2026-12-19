import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { exec } from "../src/exec.ts";
import type { CheckContext } from "../src/verifier/types.ts";
import { makeTempDir } from "./helpers.ts";

export const FAKE_BIN = resolve(import.meta.dirname, "fake-bin");

export interface Scratch {
  dir: string;
  sha: string;
  context: CheckContext;
}

/** A git repo whose HEAD holds `files` (the originals), plus `typed` written on top as the Converter would. */
export async function scratch(
  options: { original?: string; typed?: string; from?: string; to?: string; files?: Record<string, string>; typecheck?: string[]; env?: Record<string, string> } = {},
): Promise<Scratch> {
  const from = options.from ?? "client/a.js";
  const to = options.to ?? "client/a.ts";
  const dir = makeTempDir("ver-");
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  write(from, options.original ?? "export const a = 1;\n");
  for (const [path, text] of Object.entries(options.files ?? {})) {
    write(path, text);
  }
  const git = (args: string[]) => exec("git", args, { cwd: dir });
  await git(["init", "-q", "-b", "main"]);
  await git(["add", "-A"]);
  await git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"]);
  const sha = (await git(["rev-parse", "HEAD"])).stdout.trim();
  await git(["mv", from, to]);
  if (options.typed !== undefined) {
    write(to, options.typed);
  }
  const context: CheckContext = {
    exec,
    config: { targetNodeBin: FAKE_BIN, typecheckCommands: options.typecheck ?? ["npx tsc --noEmit -p ./client/tsconfig.json"] },
    worktree: dir,
    file: to,
    originalPath: from,
    headSha: sha,
    planFile: { index: 0, path: from, slug: "client__a", folder: "client", ext: from.endsWith("x") ? "jsx" : "js", imports: [], order: 0 },
    baseline: { typecheckErrors: 0 },
    ...(options.env === undefined ? {} : { env: options.env }),
  };
  return { dir, sha, context };
}
