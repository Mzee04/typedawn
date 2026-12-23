import { readFileSync } from "node:fs";
import { dirname, join, normalize, posix } from "node:path";
import type { CheckContext, CheckOutcome } from "./types.ts";

const TEST_FILE = /(\.(test|spec)\.[cm]?[jt]sx?$)|(\/__tests__\/.*\.[cm]?[jt]sx?$)/;
const SPECIFIER = /(?:from\s*|require\(\s*|import\(\s*|jest\.(?:mock|requireActual|requireMock)\(\s*)["'](\.[^"']*)["']/g;

export function jestProject(file: string): "client" | "server" {
  return file.startsWith("server/") ? "server" : "client";
}

function withoutExtension(path: string): string {
  return path.replace(/\.[cm]?[jt]sx?$/, "");
}

/** True when a relative import specifier in `testPath` resolves to `target` (with or without extension or `/index`). */
export function importsFile(testPath: string, text: string, target: string): boolean {
  const wanted = withoutExtension(target);
  for (const match of text.matchAll(SPECIFIER)) {
    const resolved = posix.normalize(posix.join(posix.dirname(testPath), match[1] ?? ""));
    const bare = withoutExtension(resolved);
    if (bare === wanted || (wanted.endsWith("/index") && bare === wanted.slice(0, -"/index".length))) {
      return true;
    }
  }
  return false;
}

export interface FoundTests {
  paths: string[];
  /** `folder`, `importers` or `project` (nothing found: the whole project runs). */
  basis: string;
}

export async function findTests(context: CheckContext): Promise<FoundTests> {
  const listed = await context.exec("git", ["ls-files", "--", "client", "server"], { cwd: context.worktree });
  const tests = listed.stdout
    .split("\n")
    .filter((path) => TEST_FILE.test(path) && path.startsWith(`${jestProject(context.file)}/`));
  const folder = dirname(context.file);
  const sameFolder = tests.filter((path) => {
    const parent = posix.dirname(path);
    return parent === folder || parent === posix.join(folder, "__tests__");
  });
  const importers = tests.filter((path) => {
    if (sameFolder.includes(path)) {
      return false;
    }
    try {
      return importsFile(path, readFileSync(join(context.worktree, normalize(path)), "utf8"), context.file);
    } catch {
      return false;
    }
  });
  const paths = [...sameFolder, ...importers];
  const basis = [sameFolder.length > 0 ? "folder" : "", importers.length > 0 ? "importers" : ""].filter(Boolean).join("+");
  return { paths, basis: basis === "" ? "project" : basis };
}

interface JestAssertion {
  fullName?: string;
  title?: string;
  status: string;
  failureMessages?: string[];
}

interface JestSuite {
  name: string;
  status: string;
  message?: string;
  assertionResults?: JestAssertion[];
}

interface JestReport {
  numFailedTests?: number;
  numTotalTests?: number;
  testResults?: JestSuite[];
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;

function firstLines(text: string, count = 8): string {
  return text.replace(ANSI, "").trim().split("\n").slice(0, count).join("\n");
}

function parseJestJson(stdout: string): JestReport | null {
  const start = stdout.indexOf("{");
  if (start < 0) {
    return null;
  }
  try {
    return JSON.parse(stdout.slice(start)) as JestReport;
  } catch {
    return null;
  }
}

/** Check 4: the Jest tests in the file's folder or importing it, run in the file's project with `CI=true`. */
export async function checkTests(context: CheckContext): Promise<CheckOutcome> {
  const found = await findTests(context);
  const project = jestProject(context.file);
  const jestArgs = ["jest", "--selectProjects", project, "--json", "--maxWorkers=2", ...found.paths];
  const result = await context.exec(
    "npx",
    jestArgs,
    {
      cwd: context.worktree,
      nodeBin: context.config.targetNodeBin,
      env: { CI: "true", NODE_ENV: "test", ...context.env },
    },
  );
  const report = parseJestJson(result.stdout);
  const detail = { project, basis: found.basis, files: found.paths.join(",") || `all ${project} tests` };
  if (report === null) {
    return {
      status: "park",
      reason: "needs-human",
      messages: [`jest produced no JSON report (exit ${result.exitCode ?? "none"}): ${firstLines(`${result.stderr}${result.stdout}`, 10)}`],
      detail,
    };
  }
  const messages: string[] = [];
  for (const suite of report.testResults ?? []) {
    const failed = (suite.assertionResults ?? []).filter((assertion) => assertion.status === "failed");
    for (const assertion of failed) {
      messages.push(`${assertion.fullName ?? assertion.title ?? "test"}\n${firstLines((assertion.failureMessages ?? []).join("\n"))}`);
    }
    if (failed.length === 0 && suite.status === "failed") {
      messages.push(`${suite.name}: test suite failed to run\n${firstLines(suite.message ?? "")}`);
    }
  }
  const full = { ...detail, total: String(report.numTotalTests ?? 0), failed: String(report.numFailedTests ?? messages.length) };
  if (messages.length === 0 && result.exitCode === 0) {
    return { status: "pass", detail: full };
  }
  if (messages.length === 0) {
    messages.push(`jest exited ${result.exitCode ?? "without a code"} with no failing test in its report`);
  }
  messages.push(
    `To reproduce, run exactly this command from the worktree root, and no other jest form: \`npx ${jestArgs.join(" ")}\` (you may append \`2>&1 | head -40\` or \`2>&1 | tail -40\`).`,
  );
  return { status: "reject", messages, detail: { ...full, command: `npx ${jestArgs.join(" ")}` } };
}
