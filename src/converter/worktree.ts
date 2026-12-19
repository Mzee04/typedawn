import { appendFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, lstatSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { Exec } from "../exec.ts";
import type { Ledger } from "../ledger.ts";
import { workPaths } from "../paths.ts";
import { SETTINGS_FILE } from "./night-rules.ts";

const IDENTITY = ["-c", "user.name=TypeDawn", "-c", "user.email=typedawn@users.noreply.github.com"];

export function typedPath(path: string): string {
  if (path.endsWith(".jsx")) {
    return `${path.slice(0, -4)}.tsx`;
  }
  if (path.endsWith(".js")) {
    return `${path.slice(0, -3)}.ts`;
  }
  throw new Error(`Cannot rename ${path}: only .js and .jsx files are converted`);
}

export interface PrepareWorktreeOptions {
  exec: Exec;
  targetPath: string;
  workRoot: string;
  night: string;
  slug: string;
  /** The `.js`/`.jsx` path, relative to the target. */
  file: string;
  headSha: string;
  attempt?: number;
  ledger?: Ledger;
}

export interface PreparedWorktree {
  worktree: string;
  branch: string;
  from: string;
  to: string;
  commit: string;
  redo: boolean;
}

async function git(exec: Exec, cwd: string, args: string[]): Promise<string> {
  const result = await exec("git", args, { cwd });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

async function excludeLocally(exec: Exec, worktree: string, lines: string[]): Promise<void> {
  const raw = (await git(exec, worktree, ["rev-parse", "--git-path", "info/exclude"])).trim();
  const path = isAbsolute(raw) ? raw : resolve(worktree, raw);
  mkdirSync(dirname(path), { recursive: true });
  const present = existsSync(path) ? readFileSync(path, "utf8").split("\n") : [];
  const missing = lines.filter((line) => !present.includes(line));
  if (missing.length > 0) {
    appendFileSync(path, `${missing.join("\n")}\n`);
  }
}

function linkNodeModules(targetPath: string, worktree: string): void {
  const source = join(targetPath, "node_modules");
  const link = join(worktree, "node_modules");
  const linked = (() => {
    try {
      lstatSync(link);
      return true;
    } catch {
      return false;
    }
  })();
  if (existsSync(source) && !linked) {
    symlinkSync(source, link);
  }
}

export async function prepareWorktree(options: PrepareWorktreeOptions): Promise<PreparedWorktree> {
  const { exec, targetPath, headSha } = options;
  const { worktree, branch } = workPaths(options.workRoot, options.night, options.slug);
  const redo = existsSync(worktree);
  if (redo) {
    await git(exec, worktree, ["reset", "--hard", headSha]);
    await git(exec, worktree, ["clean", "-fdx", "-e", "node_modules"]);
  } else {
    mkdirSync(dirname(worktree), { recursive: true });
    await git(exec, targetPath, ["worktree", "prune"]);
    await git(exec, targetPath, ["worktree", "add", "-B", branch, worktree, headSha]);
  }
  linkNodeModules(targetPath, worktree);
  await excludeLocally(exec, worktree, ["/node_modules", `/${SETTINGS_FILE}`]);
  options.ledger?.append({
    type: "started",
    file: options.file,
    attempt: options.attempt ?? 1,
    worktree,
    branch,
  });
  const to = typedPath(options.file);
  await git(exec, worktree, ["mv", options.file, to]);
  await git(exec, worktree, [
    ...IDENTITY,
    "commit",
    "-m",
    `TypeDawn: rename ${options.file} to ${to} (no content change)`,
  ]);
  const status = (await git(exec, worktree, ["diff", "-M100%", "--name-status", "HEAD~1", "HEAD"])).trim();
  if (status !== `R100\t${options.file}\t${to}`) {
    throw new Error(`Rename commit for ${options.file} is not a pure R100 rename: ${JSON.stringify(status)}`);
  }
  const commit = (await git(exec, worktree, ["rev-parse", "HEAD"])).trim();
  options.ledger?.append({ type: "renamed", file: options.file, from: options.file, to, commit });
  return { worktree, branch, from: options.file, to, commit, redo };
}
