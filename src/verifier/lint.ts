import type { CheckContext, CheckOutcome } from "./types.ts";

interface EslintMessage {
  ruleId: string | null;
  severity: number;
  message: string;
  line?: number;
  column?: number;
}

interface EslintFileResult {
  filePath: string;
  messages: EslintMessage[];
}

function parseEslintJson(stdout: string): EslintFileResult[] | null {
  try {
    const value: unknown = JSON.parse(stdout);
    return Array.isArray(value) ? (value as EslintFileResult[]) : null;
  } catch {
    return null;
  }
}

/** Check 3: the target's ESLint on the changed file only (its own CI runs `npm run lint`). */
export async function checkLint(context: CheckContext): Promise<CheckOutcome> {
  const result = await context.exec("npx", ["eslint", "--format", "json", context.file], {
    cwd: context.worktree,
    nodeBin: context.config.targetNodeBin,
    ...(context.env === undefined ? {} : { env: context.env }),
  });
  const parsed = parseEslintJson(result.stdout);
  if (parsed === null) {
    // ESLint itself failed (bad config, crash): not a fault in the typed file.
    return {
      status: "park",
      reason: "needs-human",
      messages: [`eslint produced no report (exit ${result.exitCode ?? "none"}): ${`${result.stderr}${result.stdout}`.trim().split("\n").slice(-10).join("\n")}`],
      detail: { exitCode: String(result.exitCode) },
    };
  }
  const problems = parsed.flatMap((entry) => entry.messages);
  const errors = problems.filter((message) => message.severity >= 2);
  const detail = { errors: String(errors.length), warnings: String(problems.length - errors.length) };
  if (errors.length === 0 && result.exitCode === 0) {
    return { status: "pass", detail };
  }
  const messages = errors.map(
    (message) => `${context.file}:${message.line ?? 0}:${message.column ?? 0} ${message.ruleId ?? "parse-error"} ${message.message}`,
  );
  if (messages.length === 0) {
    messages.push(`eslint exited ${result.exitCode ?? "without a code"} with no error messages`);
  }
  return { status: "reject", messages, detail };
}
