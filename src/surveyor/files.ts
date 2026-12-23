import type { Exec } from "../exec.ts";
import { matchesAny } from "./glob.ts";

export interface SourceFiles {
  /** Every file tracked by git, for resolving imports. */
  tracked: string[];
  /** `.js`/`.jsx` files that match include and not exclude. */
  candidates: string[];
  /** `.ts`/`.tsx` source files (not `.d.ts`) under the same filters. */
  typed: string[];
}

export interface FileFilters {
  include: readonly string[];
  exclude: readonly string[];
}

export async function listTrackedFiles(exec: Exec, targetPath: string): Promise<string[]> {
  const result = await exec("git", ["ls-files", "-z"], { cwd: targetPath, timeoutMs: 60_000 });
  if (result.exitCode !== 0) {
    throw new Error(`git ls-files failed in ${targetPath}: ${result.stderr.trim() || `exit ${result.exitCode}`}`);
  }
  return result.stdout.split("\0").filter((path) => path !== "").sort((a, b) => a.localeCompare(b));
}

export function selectSourceFiles(tracked: readonly string[], filters: FileFilters): SourceFiles {
  const wanted = tracked.filter(
    (path) => matchesAny(path, filters.include) && !matchesAny(path, filters.exclude),
  );
  return {
    tracked: [...tracked],
    candidates: wanted.filter((path) => /\.jsx?$/.test(path)),
    typed: wanted.filter((path) => /\.tsx?$/.test(path) && !path.endsWith(".d.ts")),
  };
}

export async function listSourceFiles(exec: Exec, targetPath: string, filters: FileFilters): Promise<SourceFiles> {
  return selectSourceFiles(await listTrackedFiles(exec, targetPath), filters);
}
