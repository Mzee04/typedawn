import type { Exec } from "../exec.ts";
import { getArray, getNonEmptyString, isObject } from "../validate.ts";

/** Map from file path to the URL of the first open pull request that touches it. */
export type OpenPrFiles = Map<string, string>;

export function parseOpenPrs(json: string, repo: string): OpenPrFiles {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error(`gh pr list for ${repo} did not return JSON`);
  }
  if (!Array.isArray(raw)) {
    throw new Error(`gh pr list for ${repo} did not return a JSON array`);
  }
  const touched: OpenPrFiles = new Map();
  for (const pr of raw as unknown[]) {
    if (!isObject(pr)) {
      throw new Error(`gh pr list for ${repo} returned a non-object entry`);
    }
    const url = getNonEmptyString(pr, "url", `pr of ${repo}`);
    for (const file of getArray(pr, "files", `pr ${url}`)) {
      if (!isObject(file) || typeof file["path"] !== "string") {
        throw new Error(`gh pr list for ${repo} returned a file entry without a path`);
      }
      if (!touched.has(file["path"])) {
        touched.set(file["path"], url);
      }
    }
  }
  return touched;
}

export async function listOpenPrFiles(exec: Exec, repos: readonly string[], cwd?: string): Promise<OpenPrFiles> {
  const merged: OpenPrFiles = new Map();
  for (const repo of repos) {
    const args = ["pr", "list", "--repo", repo, "--state", "open", "--limit", "500", "--json", "number,url,files"];
    const result = await exec("gh", args, { cwd, timeoutMs: 120_000 });
    if (result.exitCode !== 0) {
      const why = result.timedOut ? "timed out" : result.stderr.trim() || `exit ${result.exitCode}`;
      throw new Error(`Cannot check open pull requests on ${repo} (gh pr list failed: ${why}); refusing to survey without it`);
    }
    for (const [path, url] of parseOpenPrs(result.stdout, repo)) {
      if (!merged.has(path)) {
        merged.set(path, url);
      }
    }
  }
  return merged;
}
