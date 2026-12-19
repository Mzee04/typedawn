import { babelEnvs, compileWithBabel, firstLine } from "../toolchain.ts";
import type { CheckContext, CheckOutcome } from "./types.ts";

export const DECLARE_EXPLANATION =
  "this target's Babel cannot compile `declare` fields: write no class field declarations; merge an interface of the same name with the class instead";

/** Check 2: the typed file must compile with the target's own Babel in every env its `.babelrc` defines. */
export async function checkCompile(
  context: CheckContext,
): Promise<CheckOutcome> {
  if (
    context.toolchain === undefined ||
    context.toolchain.compiler !== "babel"
  ) {
    return { status: "skipped", reason: "the target has no Babel" };
  }
  const envs = babelEnvs(context.worktree);
  for (const envName of envs) {
    const result = await compileWithBabel({
      exec: context.exec,
      cwd: context.worktree,
      nodeBin: context.config.targetNodeBin,
      filename: context.file,
      ...(envName === undefined ? {} : { envName }),
      ...(context.env === undefined ? {} : { env: context.env }),
    });
    if (result.status === "no-babel") {
      return { status: "skipped", reason: "the target has no Babel" };
    }
    if (result.status === "error") {
      const label = envName ?? "default";
      const messages = [
        `The target's Babel (env ${label}) cannot compile ${context.file}: ${firstLine(result.message)}`,
      ];
      if (/'declare' fields/.test(result.message)) {
        messages.push(DECLARE_EXPLANATION);
      }
      return {
        status: "reject",
        messages,
        detail: { env: label, error: firstLine(result.message) },
      };
    }
  }
  return {
    status: "pass",
    detail: { envs: envs.map((e) => e ?? "default").join(",") },
  };
}
