import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface DemoFixture {
  dir: string;
  target: string;
  /** `node`, `npx` and `gh` stand-ins; put first on PATH. */
  bin: string;
  work: string;
  config: string;
}

const FILES: Record<string, string> = {
  "client/a.js": "export function add(x, y) {\n  return x + y;\n}\n",
  "client/b.js": "import { add } from \"./a\";\n\nexport function inc(x) {\n  return add(x, 1);\n}\n",
  "client/c.js": "import { inc } from \"./b\";\n\nexport function twice(x) {\n  return inc(inc(x));\n}\n",
  "client/d.js": "export function name(user) {\n  return user.name;\n}\n",
  "client/__tests__/a.test.js": "import { add } from \"../a\";\n\ntest(\"add\", () => {\n  expect(add(1, 2)).toBe(3);\n});\n",
  "package.json": JSON.stringify({ name: "demo-target", private: true, scripts: { typecheck: "node typecheck.mjs" } }, null, 2) + "\n",
  // The fixture's own typecheck: every relative import of a source file must resolve to a file in the tree.
  "typecheck.mjs": [
    'import { existsSync, readdirSync, readFileSync } from "node:fs";',
    'import { join } from "node:path";',
    "let bad = 0;",
    'for (const name of readdirSync("client").filter((n) => /\\.(js|ts)$/.test(n))) {',
    '  for (const match of readFileSync(join("client", name), "utf8").matchAll(/from "\\.\\/([^"]+)"/g)) {',
    '    if (!existsSync(join("client", `${match[1]}.js`)) && !existsSync(join("client", `${match[1]}.ts`))) {',
    "      console.error(`client/${name}: cannot find module ./${match[1]}`);",
    "      bad += 1;",
    "    }",
    "  }",
    "}",
    "process.exit(bad === 0 ? 0 : 1);",
    "",
  ].join("\n"),
};

const FAKE_NPX = `#!/usr/bin/env node
// Stand-in for npx: jest reports one passing test, eslint finds nothing.
const fs = process.getBuiltinModule("node:fs");
const [tool, ...rest] = process.argv.slice(2);
if (tool === "jest") {
  const report = JSON.stringify({ numPassedTests: 1, numFailedTests: 0, testResults: [] });
  const out = rest.indexOf("--outputFile");
  if (out !== -1) fs.writeFileSync(rest[out + 1], report);
  process.stdout.write(report);
} else if (tool === "eslint") {
  process.stdout.write("[]");
}
`;

const FAKE_GH = `#!/usr/bin/env node
// Stand-in for gh: no open pull requests anywhere.
process.stdout.write("[]");
`;

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=demo", "-c", "user.email=demo@example.invalid", ...args], { cwd, stdio: "ignore" });
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** A tiny target repo, its own typecheck command and the stand-in tools; no network, keys or Tirion needed. */
export function buildDemoFixture(dir: string, tirionBin = "/nonexistent/tirion"): DemoFixture {
  const target = join(dir, "target");
  const bin = join(dir, "bin");
  const work = join(dir, "work");
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, join(bin, "node"));
  for (const [name, text] of [["npx", FAKE_NPX], ["gh", FAKE_GH]] as const) {
    write(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  }
  for (const [path, text] of Object.entries(FILES)) {
    write(join(target, path), text);
  }
  git(target, "init", "-q", "-b", "main");
  git(target, "add", ".");
  git(target, "commit", "-q", "-m", "demo fixture");
  const config = join(dir, "config.json");
  write(
    config,
    JSON.stringify(
      {
        shift: {
          targetPath: target,
          fork: "demo/fork",
          upstream: "demo/upstream",
          baseBranch: "main",
          targetNodeBin: bin,
          tirionBin,
          workRoot: work,
          runsDir: "runs",
          supervisorId: "typedawn-converter",
          staleAfterMs: 300000,
          retryCap: 2,
          fileTimeoutMs: 900000,
          nightlySpendCapUsd: 40,
          perFileCapUsd: 2.5,
          maxFiles: null,
          typecheckCommands: ["node typecheck.mjs"],
          include: ["client/**"],
          exclude: ["**/__tests__/**"],
        },
      },
      null,
      2,
    ) + "\n",
  );
  return { dir, target, bin, work, config };
}
