import type { CheckContext, CheckOutcome, SonarIssue } from "./types.ts";

export const DEFAULT_REJECT_SEVERITIES = ["BLOCKER", "CRITICAL", "MAJOR"];

/**
 * Check 5. While `SONARQUBE_TOKEN` is not set the check is skipped (the verdict records `check_skipped`).
 * Once a token exists, give `sonar.fetchIssues` the typed file's issues; those on changed lines are kept
 * and a finding at or above a reject severity rejects the file.
 */
export async function checkSonar(context: CheckContext): Promise<CheckOutcome & { issues?: SonarIssue[] }> {
  const settings = context.sonar ?? {};
  if (settings.token === undefined || settings.token === "") {
    return { status: "skipped", reason: "no-sonar-token" };
  }
  if (settings.fetchIssues === undefined) {
    return { status: "skipped", reason: "sonar-fetch-not-implemented" };
  }
  const changed = settings.changedLines ?? null;
  const issues = (await settings.fetchIssues(context.file)).filter((issue) => changed === null || changed.has(issue.line));
  const reject = new Set((settings.rejectSeverities ?? DEFAULT_REJECT_SEVERITIES).map((severity) => severity.toUpperCase()));
  const blocking = issues.filter((issue) => reject.has(issue.severity.toUpperCase()));
  const detail = { issues: String(issues.length), blocking: String(blocking.length) };
  if (blocking.length === 0) {
    return { status: "pass", detail, issues };
  }
  return {
    status: "reject",
    messages: blocking.map((issue) => `${context.file}:${issue.line} ${issue.severity} ${issue.rule} ${issue.message}`),
    detail,
    issues,
  };
}
