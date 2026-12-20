import type { FileFacts } from "./facts.ts";

export const usd = (value: number): string => `$${value.toFixed(4)}`;
export const percent = (share: number): string => `${(share * 100).toFixed(1)}%`;

export function duration(totalMs: number): string {
  const seconds = Math.round(totalMs / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return minutes > 0 ? `${minutes}m ${rest}s` : `${rest}s`;
}

export const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** "types-only, compile, tsc, lint and tests passed on every file; sonar skipped (no-sonar-token)". */
export function proofSummary(files: readonly FileFacts[]): string {
  const checks = ["types-only", "compile", "tsc", "lint", "tests", "sonar"] as const;
  const passed = checks.filter((check) => files.length > 0 && files.every((file) => file.proofs.some((proof) => proof.check === check && proof.ok)));
  const skipped = checks
    .filter((check) => !passed.includes(check))
    .flatMap((check) => {
      const reasons = new Set(files.flatMap((file) => file.skipped.filter((item) => item.check === check).map((item) => item.reason)));
      return reasons.size === 0 ? [] : [`${check} skipped (${[...reasons].join("; ")})`];
    });
  const head = passed.length === 0 ? "no check recorded a pass" : `${passed.join(", ")} passed on every file`;
  return skipped.length === 0 ? head : `${head}; ${skipped.join("; ")}`;
}
