import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Tirion's supported route for a fixed rule set on one headless run, found with `tirion --help`,
 * `tirion help permission-rules` and `tirion permissions check`: a `tirion-settings.toml` in the
 * workspace (the worktree). It never touches the operator's own settings. A workspace rule file only
 * counts when trusted, so the run sets TIRION_TRUST_WORKSPACE_PERMISSIONS=1 together with CI=true.
 * `--access-profile` was not used: `access_profiles` is not a key in `tirion config schema`.
 *
 * `access = "manual"` makes every operation without an allow rule an Ask, and `fail-on-ask` turns an
 * Ask into a failed attempt. (Under `workspace`, edits are allowed by default, so "edit only one file"
 * could not be enforced.)
 */
export const SETTINGS_FILE = "tirion-settings.toml";

export const TRUST_ENV = { TIRION_TRUST_WORKSPACE_PERMISSIONS: "1", CI: "true" } as const;

function quote(rule: string): string {
  return JSON.stringify(rule);
}

/**
 * `npm run typecheck` resolves the symlinked node_modules to the base checkout and reports false
 * TS2742 errors in a worktree, so it is denied; the only typecheck commands are the configured
 * `shift.typecheckCommands` (the target's scripts plus `--preserveSymlinks`).
 * Each typecheck rule ends in `*` so a trailing pipe such as `2>&1 | tail -20` is allowed; Tirion checks
 * each part of a chained command on its own. Reads are allowed under the worktree's absolute path (not the bare `Read(**)`, which makes Tirion print a long wildcard warning that buried real errors); the symlinked node_modules resolves outside it, so its real path
 * is allowed too (a library's `.d.ts` came back `ask` without it). Nothing else outside is allowed.
 */
/**
 * Shell reads Tirion should do with its read and search tools. A `deny` refuses that one call and the run
 * goes on; an `ask` ends the attempt (fail-on-ask); a deny beats any allow. So harmless reads are denied by
 * name (a blanket `Bash(*)` deny would also block the allowed typecheck). `head` and `tail` are not denied:
 * the allowed typecheck forms pipe into them.
 */
export const READ_SHELL_DENIES: readonly string[] = [
  "sed", "grep", "cat", "rg", "find", "ls", "awk", "wc",
  "egrep", "less", "more", "nl", "od", "xxd", "stat", "tree",
].map((name) => `Bash(${name} *)`);

export const VERIFIER_JEST_RULE = "Bash(npx jest --selectProjects *)";

export function nightRules(
  file: string,
  typecheckCommands: readonly string[],
  extraReadRoots: readonly string[] = [],
): { allow: string[]; deny: string[] } {
  return {
    allow: [
      ...extraReadRoots.map((root) => `Read(${root}/**)`),
      `Edit(${file})`,
      ...typecheckCommands.map((command) => `Bash(${command}*)`),
      VERIFIER_JEST_RULE,
      `Bash(npx eslint ${file})`,
      `Bash(npx prettier --write ${file})`,
    ],
    deny: ["Bash(npm run typecheck*)", ...READ_SHELL_DENIES, "WebFetch(*)", "WebSearch(*)", "Net(*)", "NetCommand(*)"],
  };
}

/** Tirion's `[limits]` for one file's session, from `nightLimits` in spend.ts. */
export interface LimitsSetting {
  sessionCostCapUsd: number;
  maxModelRequestsPerTurn: number;
  maxToolCallsPerTurn: number;
}

export function nightSettingsToml(
  file: string,
  typecheckCommands: readonly string[],
  extraReadRoots: readonly string[] = [],
  limits?: LimitsSetting,
): string {
  const rules = nightRules(file, typecheckCommands, extraReadRoots);
  const list = (items: string[]) => `[${items.map(quote).join(", ")}]`;
  return [
    "# Written by TypeDawn for one night run. Do not edit.",
    "[permissions]",
    'access = "manual"',
    `allow = ${list(rules.allow)}`,
    `deny = ${list(rules.deny)}`,
    ...(limits === undefined
      ? []
      : [
          "",
          "[limits]",
          `session_cost_cap_usd = ${limits.sessionCostCapUsd}`,
          `max_model_requests_per_turn = ${limits.maxModelRequestsPerTurn}`,
          `max_tool_calls_per_turn = ${limits.maxToolCallsPerTurn}`,
        ]),
    "",
  ].join("\n");
}

export function writeNightSettings(
  worktree: string,
  file: string,
  typecheckCommands: readonly string[],
  limits?: LimitsSetting,
): string {
  const path = join(worktree, SETTINGS_FILE);
  const roots: string[] = [];
  const add = (root: string) => {
    if (!roots.includes(root)) {
      roots.push(root);
    }
  };
  add(worktree);
  add(realpathSync(worktree));
  // node_modules is a symlink to the base checkout; `Read(**)` does not cover the resolved path, so
  // allow reading exactly that real directory (and nothing else outside the worktree).
  try {
    add(realpathSync(join(worktree, "node_modules")));
  } catch {
    // no node_modules in this worktree
  }
  writeFileSync(path, nightSettingsToml(file, typecheckCommands, roots, limits));
  return path;
}
