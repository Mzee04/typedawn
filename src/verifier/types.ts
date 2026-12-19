import type { ShiftConfig } from "../config.ts";
import type { Exec } from "../exec.ts";
import type { CheckName, ParkReason } from "../ledger.ts";
import type { PlanFile } from "../plan.ts";
import type { Toolchain } from "../toolchain.ts";

/** What one check decided. `detail` goes into the `proof` ledger event. */
export type CheckOutcome =
  | { status: "pass"; detail: Record<string, string> }
  | { status: "skipped"; reason: string }
  | { status: "reject"; messages: string[]; detail: Record<string, string> }
  | { status: "park"; reason: ParkReason; messages: string[]; detail: Record<string, string> };

export type CheckFn = (context: CheckContext) => Promise<CheckOutcome>;

export interface CheckContext {
  exec: Exec;
  config: Pick<ShiftConfig, "targetNodeBin" | "typecheckCommands">;
  /** The worktree root. */
  worktree: string;
  /** The renamed, typed file (`.ts`/`.tsx`), relative to the worktree. */
  file: string;
  /** The original `.js`/`.jsx` path. */
  originalPath: string;
  /** The base commit the original JavaScript is read from. */
  headSha: string;
  planFile: PlanFile;
  /** Errors the target had before tonight; only errors beyond these reject. */
  baseline: { typecheckErrors: number; typecheckKeys?: ReadonlySet<string> };
  /** Extra environment for every spawned tool (tests). */
  env?: Record<string, string>;
  sonar?: SonarSettings;
  /** What the target's own compiler does (from the plan); absent means unknown. */
  toolchain?: Toolchain;
}

export interface SonarIssue {
  rule: string;
  line: number;
  severity: string;
  message: string;
}

export interface SonarSettings {
  token?: string | undefined;
  /** Fills in the issues once a token exists. Called with the typed file's path. */
  fetchIssues?: (file: string) => Promise<SonarIssue[]>;
  /** Lines changed against the base; issues elsewhere are ignored. Null means all lines. */
  changedLines?: ReadonlySet<number> | null;
  /** Severities at or above which a finding rejects. */
  rejectSeverities?: readonly string[];
}

export const CHECK_ORDER: readonly CheckName[] = ["types-only", "compile", "tsc", "lint", "tests", "sonar"];
