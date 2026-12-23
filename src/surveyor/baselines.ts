import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import type { Exec } from "../exec.ts";
import type { Plan } from "../plan.ts";
import { getInteger, isObject } from "../validate.ts";
import { probeToolchain } from "../toolchain.ts";
import { parseSource } from "./imports.ts";

export type Baselines = Plan["baselines"];

export interface SourceStats {
  anyCount: number;
  suppressions: number;
}

const SUPPRESSION = /@ts-(?:expect-error|ignore|nocheck)\b/;

/** Counts `any` keyword type nodes and suppression comments in one TypeScript source text. */
export function measureSource(path: string, text: string): SourceStats {
  const source = parseSource(path, text);
  let anyCount = 0;
  const seen = new Set<number>();
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      anyCount += 1;
    }
    if (node.getChildCount(source) === 0) {
      const ranges = [
        ...(ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []),
        ...(ts.getTrailingCommentRanges(text, node.getFullStart()) ?? []),
      ];
      for (const range of ranges) {
        if (!seen.has(range.pos) && SUPPRESSION.test(text.slice(range.pos, range.end))) {
          seen.add(range.pos);
        }
      }
    }
    node.getChildren(source).forEach(visit);
  };
  visit(source);
  return { anyCount, suppressions: seen.size };
}

export function typedFileShare(jsFiles: number, tsFiles: number): number {
  const total = jsFiles + tsFiles;
  return total === 0 ? 0 : tsFiles / total;
}

export function countTypeErrors(output: string): number {
  return output.split("\n").filter((line) => /\berror TS\d+:/.test(line)).length;
}

export interface BaselineInput {
  exec: Exec;
  targetPath: string;
  nodeBin: string;
  /** Folder under the work root where the jest report goes. */
  scratchDir: string;
  jsFiles: number;
  /** A folder of the target (for example `client`) the toolchain probes are compiled under. */
  probeFolder?: string;
  typedFiles: readonly string[];
}

async function measureTypecheck(input: BaselineInput): Promise<{ errors: number }> {
  const result = await input.exec("npm", ["run", "typecheck"], {
    cwd: input.targetPath,
    nodeBin: input.nodeBin,
    timeoutMs: 1_800_000,
  });
  const errors = countTypeErrors(`${result.stdout}\n${result.stderr}`);
  if (result.exitCode !== 0 && errors === 0) {
    const why = result.timedOut ? "timed out" : result.stderr.trim().slice(-300) || `exit ${result.exitCode}`;
    throw new Error(`The target's typecheck did not run (${why})`);
  }
  return { errors };
}

async function measureTests(input: BaselineInput): Promise<{ passed: number; failed: number }> {
  mkdirSync(input.scratchDir, { recursive: true });
  const report = join(input.scratchDir, "jest-client.json");
  const result = await input.exec(
    "npx",
    ["jest", "--selectProjects", "client", "--json", "--maxWorkers=2", "--outputFile", report],
    { cwd: input.targetPath, nodeBin: input.nodeBin, env: { NODE_ENV: "test", CI: "true" }, timeoutMs: 1_800_000 },
  );
  if (!existsSync(report)) {
    const why = result.timedOut ? "timed out" : result.stderr.trim().slice(-300) || `exit ${result.exitCode}`;
    throw new Error(`The target's client tests wrote no report (${why})`);
  }
  const raw: unknown = JSON.parse(readFileSync(report, "utf8"));
  if (!isObject(raw)) {
    throw new Error(`Jest report ${report} is not a JSON object`);
  }
  return {
    passed: getInteger(raw, "numPassedTests", "jest report"),
    failed: getInteger(raw, "numFailedTests", "jest report"),
  };
}

export async function collectBaselines(input: BaselineInput): Promise<Baselines> {
  let anyCount = 0;
  let suppressions = 0;
  for (const file of input.typedFiles) {
    const stats = measureSource(file, readFileSync(join(input.targetPath, file), "utf8"));
    anyCount += stats.anyCount;
    suppressions += stats.suppressions;
  }
  const typecheck = await measureTypecheck(input);
  const tests = await measureTests(input);
  const toolchain = await probeToolchain({
    exec: input.exec,
    targetPath: input.targetPath,
    nodeBin: input.nodeBin,
    folder: input.probeFolder ?? "client",
  });
  return {
    jsFiles: input.jsFiles,
    tsFiles: input.typedFiles.length,
    anyCount,
    suppressions,
    typedFileShare: typedFileShare(input.jsFiles, input.typedFiles.length),
    tests,
    typecheck,
    sonar: null,
    toolchain,
  };
}
