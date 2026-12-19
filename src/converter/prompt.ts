/** The one short fixed `--prompt`; the real task arrives on stdin. */
export const INSTRUCTION = "Type the file described below. Follow the rules in it exactly.";

import type { Toolchain } from "../toolchain.ts";

export interface TaskTextOptions {
  /** The target's compiler behaviour from the plan; decides the class-field rule. */
  toolchain?: Toolchain;
  /** The file to type, at its new `.ts`/`.tsx` path, relative to the worktree. */
  file: string;
  /** `shift.typecheckCommands`: the only way to typecheck in the worktree. */
  typecheckCommands: readonly string[];
  /** The exact rejection from the Verifier, on a retry. */
  rejection?: string;
}

export function buildTaskText(options: TaskTextOptions): string {
  const lines = [
    `File to type: ${options.file}`,
    "",
    "It was just renamed from JavaScript to TypeScript with no content change. Add real types.",
    "",
    "Rules:",
    "- Types only. Do not change runtime behaviour.",
    "- No enums, namespaces, parameter properties, decorators or `import =`.",
    "- No `any` unless there is no honest type; then add a short comment saying why.",
    "- No `@ts-nocheck` and no `@ts-ignore`.",
    "- Import types with `import type { X } from '...'` (or `import { type X }`), never in a value import: the Verifier strips the types and compares with the original JavaScript, and a type imported as a value counts as a runtime change.",
    ...classFieldRule(options.file, options.toolchain),
    "- If the file cannot be typed without changing runtime code, change nothing and start your final answer with `NEEDS-HUMAN:` followed by the reason.",
    `- Format with Prettier, then run ESLint on your file before you finish: \`npx prettier --write ${options.file}\` then \`npx eslint ${options.file}\`, for this one file only. Run them as separate commands, exactly as written.`,
    `- Edit only ${options.file}. Touch no other file.`,
    "- Read and search files with your read and search tools. The shell is only for the commands listed here; other shell commands are refused, and some end your attempt.",
    "- Check your work with these commands, run from the worktree root, and no other typecheck command:",
    ...options.typecheckCommands.map((command) => `  - \`${command}\``),
    "- Run the typecheck commands exactly as written above. You may add `2>&1 | tail -20` or `2>&1 | head -50` after one, nothing else.",
    "- Do not run `npm run typecheck`: in this worktree it reports false errors.",
  ];
  if (options.rejection !== undefined) {
    lines.push("", "Your previous attempt was rejected. The exact rejection:", "", options.rejection);
  }
  return `${lines.join("\n")}\n`;
}

/** The class-field rule, stated from what the target's own compiler does. */
export function classFieldRule(file: string, toolchain: Toolchain | undefined): string[] {
  if (toolchain?.compiler === "babel" && toolchain.declareFields === "breaks-build") {
    const name = file.replace(/^.*\//, "").replace(/\.[^.]+$/, "");
    return [
      "- This target's Babel cannot compile `declare` fields, and a plain class field declaration is a runtime change. Write no class field declarations at all, neither plain nor `declare`.",
      `- To type properties assigned in a constructor, merge an interface of the same name with the class: \`interface ${name} { text: string }\` right above the class. Add \`// eslint-disable-next-line <rule>\` comments for the specific ESLint rules that complain (comments are not code).`,
    ];
  }
  return [
    "- Declare class fields with `declare`: `declare name: string;`. A class field without `declare` initializes on construction, which is a runtime change.",
  ];
}
