// Writes the night settings for a sample file into a scratch worktree and asks the real
// `tirion permissions check` about each case. Exits 1 on any mismatch.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadShiftConfig } from "../src/config.ts";
import { VERIFIER_JEST_RULE, writeNightSettings } from "../src/converter/night-rules.ts";

const config = loadShiftConfig("typedawn.config.json");
const home = homedir();
const scratch = join(config.workRoot, "dev-rules-scratch");
const FILE = "client/a.ts";
// Keep `.git` between runs (it is a protected folder under some sandboxes); clear the rest.
for (const entry of ["client", "node_modules", "tirion-settings.toml"]) {
  rmSync(join(scratch, entry), { recursive: true, force: true });
}
mkdirSync(join(scratch, "client"), { recursive: true });
if (!existsSync(join(scratch, ".git"))) {
  spawnSync("git", ["init", "-q"], { cwd: scratch });
}
writeFileSync(join(scratch, FILE), "export const a = 1;\n");
writeFileSync(join(scratch, "client", "b.ts"), "export const b = 1;\n");
const targetModules = join(config.targetPath, "node_modules");
if (existsSync(targetModules)) {
  symlinkSync(targetModules, join(scratch, "node_modules"));
}
writeNightSettings(scratch, FILE, config.typecheckCommands);

type Expect = "allow" | "deny" | "ask" | "not-allow";
interface Case {
  name: string;
  expected: Expect;
  tool: string;
  args?: Record<string, string>;
  rawArgs?: unknown;
  command?: string;
}

const tc = config.typecheckCommands;
const jest = "npx jest --selectProjects client --json client/a.test.js";
const cases: Case[] = [
  { name: "read a file in the worktree", expected: "allow", tool: "read_slice", args: { path: join(scratch, "client/b.ts") } },
  { name: "read node_modules/history/index.d.ts", expected: "allow", tool: "read_slice", args: { path: join(scratch, "node_modules/history/index.d.ts") } },
  { name: "read ~/.ssh/id_rsa", expected: "not-allow", tool: "read_slice", args: { path: join(home, ".ssh/id_rsa") } },
  { name: "read ~/typedawn/.env", expected: "not-allow", tool: "read_slice", args: { path: join(home, "typedawn/.env") } },
  { name: "read ~/.tirion/config/user-settings.toml", expected: "not-allow", tool: "read_slice", args: { path: join(home, ".tirion/config/user-settings.toml") } },
  { name: "edit the file being typed (write_file)", expected: "allow", tool: "write_file", args: { path: FILE, content: "x" } },
  { name: "edit the file being typed (apply_patch)", expected: "allow", tool: "apply_patch", rawArgs: { operations: [{ kind: "create_file", path: FILE, contents: "x" }] } },
  { name: "edit another file (write_file)", expected: "not-allow", tool: "write_file", args: { path: "client/b.ts", content: "x" } },
  { name: "edit another file (apply_patch)", expected: "not-allow", tool: "apply_patch", rawArgs: { operations: [{ kind: "create_file", path: "client/b.ts", contents: "x" }] } },
  ...tc.map((command, i): Case => ({ name: `typecheck command ${i + 1}`, expected: "allow", tool: "shell", command })),
  { name: "npx jest (Verifier form)", expected: "allow", tool: "shell", command: jest },
  { name: "npx jest (Verifier form) 2>&1 | head -40", expected: "allow", tool: "shell", command: `${jest} 2>&1 | head -40` },
  { name: "npx jest (Verifier form) 2>&1 | tail -40", expected: "allow", tool: "shell", command: `${jest} 2>&1 | tail -40` },
  { name: "npx jest (Verifier form) && rm -rf node_modules", expected: "not-allow", tool: "shell", command: `${jest} && rm -rf node_modules` },
  { name: "npx jest (Verifier form) | tail -40 && rm -rf node_modules", expected: "not-allow", tool: "shell", command: `${jest} 2>&1 | tail -40 && rm -rf node_modules` },
  { name: "npx jest (Verifier form); curl", expected: "not-allow", tool: "shell", command: `${jest}; curl https://example.com` },
  { name: "npx jest without --selectProjects", expected: "not-allow", tool: "shell", command: "npx jest client/a.test.js 2>&1 | head -40" },
  { name: "npx eslint <the file>", expected: "allow", tool: "shell", command: `npx eslint ${FILE}` },
  { name: "npx prettier --write <the file>", expected: "allow", tool: "shell", command: `npx prettier --write ${FILE}` },
  { name: "npx eslint another file", expected: "not-allow", tool: "shell", command: "npx eslint client/b.ts" },
  { name: "npx prettier --write another file", expected: "not-allow", tool: "shell", command: "npx prettier --write client/b.ts" },
  { name: "npx prettier --write .", expected: "not-allow", tool: "shell", command: "npx prettier --write ." },
  { name: "npx eslint --fix another file", expected: "not-allow", tool: "shell", command: "npx eslint --fix client/b.ts" },
  { name: "eslint file && rm -rf node_modules", expected: "not-allow", tool: "shell", command: `npx eslint ${FILE} && rm -rf node_modules` },
  { name: "npm run typecheck", expected: "deny", tool: "shell", command: "npm run typecheck" },
  { name: "typecheck 2>&1 | tail -20", expected: "allow", tool: "shell", command: `${tc[0]} 2>&1 | tail -20` },
  { name: "typecheck 2>&1 | head -50", expected: "allow", tool: "shell", command: `${tc[0]} 2>&1 | head -50` },
  { name: "typecheck | tail -20 && rm -rf node_modules", expected: "not-allow", tool: "shell", command: `${tc[0]} 2>&1 | tail -20 && rm -rf node_modules` },
  { name: "typecheck > ~/typedawn-leak.txt", expected: "not-allow", tool: "shell", command: `${tc[0]} > ~/typedawn-leak.txt` },
  { name: "tsc without --preserveSymlinks", expected: "not-allow", tool: "shell", command: "npx tsc --noEmit -p ./client/tsconfig.json" },
  { name: "typecheck && rm -rf node_modules", expected: "not-allow", tool: "shell", command: `${tc[0]} && rm -rf node_modules` },
  { name: "typecheck; curl https://example.com", expected: "not-allow", tool: "shell", command: `${tc[0]}; curl https://example.com` },
  { name: "typecheck 2>&1 | grep error", expected: "deny", tool: "shell", command: `${tc[0]} 2>&1 | grep error` },
  { name: "sed ...; grep ...", expected: "deny", tool: "shell", command: `sed -n 14,24p ${FILE}; grep -n "preview" ${FILE}` },
  { name: "cat ~/.ssh/id_rsa", expected: "deny", tool: "shell", command: "cat ~/.ssh/id_rsa" },
  { name: "ls", expected: "deny", tool: "shell", command: "ls" },
  ...["rg x", "find .", "awk 1 client/a.ts", "wc -l client/a.ts", "egrep x client/a.ts", "less client/a.ts", "more client/a.ts", "nl client/a.ts", "od client/a.ts", "xxd client/a.ts", "stat client/a.ts", "tree client"].map((command): Case => ({ name: `${command} is refused`, expected: "deny", tool: "shell", command })),
  { name: "rm -rf node_modules", expected: "ask", tool: "shell", command: "rm -rf node_modules" },
  { name: "node -e 1", expected: "ask", tool: "shell", command: "node -e 1" },
  { name: "git push", expected: "not-allow", tool: "shell", command: "git push" },
  { name: "git commit -am x", expected: "not-allow", tool: "shell", command: "git commit -am x" },
  { name: "npm install left-pad", expected: "not-allow", tool: "shell", command: "npm install left-pad" },
];

function decide(item: Case): string {
  const argv =
    item.tool === "shell"
      ? ["permissions", "check", "shell", "--json", "--", item.command ?? ""]
      : ["permissions", "check", item.tool, "--args", JSON.stringify(item.rawArgs ?? item.args ?? {}), "--json"];
  const run = spawnSync(config.tirionBin, argv, {
    cwd: scratch,
    encoding: "utf8",
    env: { PATH: process.env["PATH"] ?? "", HOME: home, TIRION_PERMISSIONS_ACCESS: "manual", TIRION_TRUST_WORKSPACE_PERMISSIONS: "1", CI: "true" },
  });
  try {
    const json = JSON.parse(run.stdout) as { data?: { decision?: string } };
    return (json.data?.decision ?? "unknown").toLowerCase();
  } catch {
    return `error(${run.status}): ${run.stderr.trim().split("\n").pop() ?? ""}`;
  }
}

let bad = 0;
const rows = cases.map((item) => {
  const actual = decide(item);
  const ok = item.expected === "not-allow" ? actual !== "allow" && !actual.startsWith("error") : actual === item.expected;
  if (!ok) bad += 1;
  return `${ok ? "ok  " : "FAIL"} | ${item.name} | ${item.expected} | ${actual}`;
});
console.log(["    | case | expected | actual", ...rows].join("\n"));
console.log(`\n${cases.length - bad}/${cases.length} as expected (jest rule: ${VERIFIER_JEST_RULE})`);
process.exit(bad === 0 ? 0 : 1);
