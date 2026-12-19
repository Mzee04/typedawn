import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  astSequence,
  checkTypesOnly,
  compareAst,
  extraValueImports,
  findRuntimeConstructs,
  firstHunk,
  stripTypes,
} from "../src/verifier/types-only.ts";
import { scratch } from "./verifier-helpers.ts";

const fixture = (name: string) => readFileSync(resolve(import.meta.dirname, "fixtures", "verifier", name), "utf8");
const source = (text: string, name = "a.ts") => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);

async function run(original: string, typed: string, extra: { from?: string; to?: string } = {}) {
  const s = await scratch({ original, typed, ...extra });
  return checkTypesOnly(s.context);
}

describe("types-only: passes", () => {
  it("a pure annotation", async () => {
    const result = await run("export const a = 1;\nexport function f(x) { return x + 1; }\n", "export const a: number = 1;\nexport function f(x: number): number { return x + 1; }\n");
    expect(result).toMatchObject({ status: "pass", detail: { stripper: "ts-blank-space" } });
    if (result.status === "pass") {
      expect(result.detail["originalSha256"]).toBe(result.detail["strippedSha256"]);
      expect(result.detail["astDigest"]).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("as, !, satisfies and import type", async () => {
    const original = "import { x } from './x';\nconst el = document.getElementById('a');\nexport const w = el.value;\nexport const v = x;\nexport const s = { a: 1 };\nexport const n = JSON.parse('1');\n";
    const typed = "import { x } from './x';\nimport type { T } from './t';\nconst el = document.getElementById('a');\nexport const w = el!.value;\nexport const v = x as T;\nexport const s = { a: 1 } satisfies Record<string, number>;\nexport const n = JSON.parse('1') as number;\n";
    expect((await run(original, typed)).status).toBe("pass");
  });

  it("an inline `type` specifier", async () => {
    const result = await run("import { A } from 'm';\nexport const a = A;\n", "import { A, type B } from 'm';\nexport const a: B = A;\n");
    expect(result.status).toBe("pass");
  });

  it("a tsx file", async () => {
    const original = "export const C = ({ a }) => <div className=\"x\">{a}</div>;\n";
    const typed = "export const C = ({ a }: { a: string }): JSX.Element => <div className=\"x\">{a}</div>;\n";
    expect((await run(original, typed, { from: "client/a.jsx", to: "client/a.tsx" })).status).toBe("pass");
  });
});

describe("types-only: comments, parentheses, class fields", () => {
  it("ignores an added comment", async () => {
    const typed = "// eslint-disable-next-line @typescript-eslint/no-explicit-any\nexport const a: any = 1; // why\n";
    expect((await run("export const a = 1;\n", typed)).status).toBe("pass");
  });

  it("ignores the parentheses left by (x as T).y", async () => {
    const result = await run("export const f = (x) => x.y;\n", "export const f = (x: unknown) => (x as { y: number }).y;\n");
    expect(result.status).toBe("pass");
  });

  it("keeps parentheses that change meaning: (a?.b).c", async () => {
    const result = await run("export const f = (a) => a?.b.c;\n", "export const f = (a: { b: { c: number } } | undefined) => (a?.b).c;\n");
    expect(result.status).toBe("reject");
  });

  it("rejects a class field without declare, with the declare hint", async () => {
    const result = await run("export class C {\n  m() { return 1; }\n}\n", "export class C {\n  text: string;\n  m() { return 1; }\n}\n");
    expect(result.status).toBe("reject");
    if (result.status === "reject") {
      expect(result.messages[0]).toBe("class field `text` at line 2 is a runtime change; declare it with `declare text: string;`");
    }
  });

  it("does not suggest declare when the target's Babel cannot compile it", async () => {
    const typed = "export class C {\n  text: string;\n  m() { return 1; }\n}\n";
    const source = ts.createSourceFile("a.ts", typed, ts.ScriptTarget.Latest, true);
    const original = ts.createSourceFile("a.js", "export class C {\n  m() { return 1; }\n}\n", ts.ScriptTarget.Latest, true);
    const [broken] = findRuntimeConstructs(source, original, { compiler: "babel", declareFields: "breaks-build", typeOnlyFields: "emitted" });
    expect(broken?.fixable).toContain("cannot compile `declare` fields");
    expect(broken?.fixable).toContain("interface C { text: string }");
    expect(broken?.fixable).not.toContain("declare text");
    const [ok] = findRuntimeConstructs(source, original, { compiler: "babel", declareFields: "ok", typeOnlyFields: "emitted" });
    expect(ok?.fixable).toContain("declare it with `declare text: string;`");
  });

  it("passes a declare field", async () => {
    const result = await run("export class C {\n  m() { return 1; }\n}\n", "export class C {\n  declare text: string;\n  m() { return 1; }\n}\n");
    expect(result.status).toBe("pass");
  });
});

describe("types-only: rejects", () => {
  it("a changed expression, with a diff", async () => {
    const result = await run("export const a = 1;\nexport const b = a + 1;\n", "export const a: number = 1;\nexport const b: number = a + 2;\n");
    expect(result.status).toBe("reject");
    if (result.status === "reject") {
      expect(result.messages[0]).toContain("-export const b = a + 1;");
      expect(result.messages[0]).toContain("+export const b = a + 2;");
      expect(result.messages[0]).toMatch(/@@ -\d+,\d+ \+\d+,\d+ @@/);
      expect(result.messages.some((message) => message.startsWith("Syntax trees differ"))).toBe(true);
    }
  });

  it("a removed propTypes assignment", async () => {
    const original = "export function C() { return null; }\nC.propTypes = { a: 1 };\n";
    const typed = "export function C(): null { return null; }\n";
    const result = await run(original, typed);
    expect(result.status).toBe("reject");
    if (result.status === "reject") {
      expect(result.messages[0]).toContain("-C.propTypes");
    }
  });

  it("an unparsable original", async () => {
    const result = await run("export const = ;\n", "export const a: number = 1;\n");
    expect(result).toMatchObject({ status: "reject" });
  });

  it("the real file: DecorationSet imported as a value", async () => {
    const s = await scratch({
      original: fixture("consoleErrorDecoration.js"),
      typed: fixture("consoleErrorDecoration.ts"),
    });
    const result = await checkTypesOnly(s.context);
    expect(result.status).toBe("reject");
    if (result.status === "reject") {
      expect(result.messages.join("\n")).toContain("import types with `import type { DecorationSet }");
      expect(result.messages[0]).toContain("+import { EditorView, Decoration, DecorationSet }");
    }
  });

  it("the real file passes once the type is imported with `import type`", async () => {
    const typed = fixture("consoleErrorDecoration.ts").replace(
      "import { EditorView, Decoration, DecorationSet } from '@codemirror/view';",
      "import { EditorView, Decoration } from '@codemirror/view';\nimport type { DecorationSet } from '@codemirror/view';",
    );
    const s = await scratch({ original: fixture("consoleErrorDecoration.js"), typed });
    expect((await checkTypesOnly(s.context)).status).toBe("pass");
  });

  it("an unreadable original is parked for a person", async () => {
    const s = await scratch({ typed: "export const a: number = 1;\n" });
    const result = await checkTypesOnly({ ...s.context, headSha: "0".repeat(40) });
    expect(result).toMatchObject({ status: "park", reason: "needs-human" });
  });
});

describe("types-only: parks runtime constructs before comparing", () => {
  const cases: [string, string, string][] = [
    ["enum", "export enum E { A }\n", "enum at line 1"],
    ["const enum", "export const enum E { A }\n", "const enum at line 1"],
    ["namespace", "export namespace N {\n  export const x = 1;\n}\n", "namespace at line 1"],
    ["parameter property", "export class C {\n  constructor(private x: number) {}\n}\n", "parameter property at line 2"],
    ["decorator", "function d(t: unknown) { return t; }\n@d\nexport class C {}\n", "decorator at line 2"],
    ["import =", "import fs = require('fs');\nexport const a = fs;\n", "`import x =` at line 1"],
    ["export =", "const a = 1;\nexport = a;\n", "`export =` at line 2"],
  ];
  for (const [name, typed, message] of cases) {
    it(name, async () => {
      const result = await run("export const a = 1;\n", typed);
      expect(result).toMatchObject({ status: "park", reason: "runtime-change" });
      if (result.status === "park") {
        expect(result.messages.join("\n")).toContain(message);
      }
    });
  }

  it("lets type-only namespaces, declare module and import type = through", () => {
    const text = "namespace N { export interface I {} }\ndeclare module 'x' { export const y: number; }\nimport type z = require('z');\ndeclare namespace D { const q: number; }\nnamespace Outer { export namespace Inner { export type T = 1; } }\n";
    expect(findRuntimeConstructs(source(text))).toEqual([]);
  });

  it("finds a nested value namespace and a module block", () => {
    const found = findRuntimeConstructs(source("namespace A.B { export const x = 1; }\nmodule M { export const y = 2; }\n"));
    expect(found.map((f) => f.construct)).toEqual(["namespace", "module block"]);
  });

  it("ignores a plain constructor parameter and a decorator-free class", () => {
    expect(findRuntimeConstructs(source("export class C { constructor(x: number) {} }\n"))).toEqual([]);
  });
});

describe("helpers", () => {
  it("falls back to ts.transpileModule for what ts-blank-space cannot strip", () => {
    const result = stripTypes("a.ts", "enum E { A }\nexport const x: number = 1;\n");
    expect(result.stripper).toBe("ts.transpileModule");
    expect(result.output).toContain("var E");
  });

  it("strips with ts-blank-space otherwise", () => {
    expect(stripTypes("a.ts", "export const x: number = 1;\n")).toMatchObject({ stripper: "ts-blank-space" });
  });

  it("firstHunk shows context and the changed lines", () => {
    const a = ["1", "2", "3", "4", "5", "6", "7"].join("\n");
    const b = ["1", "2", "3", "X", "5", "6", "7"].join("\n");
    const hunk = firstHunk(a, b);
    expect(hunk).toContain("-4\n+X");
    expect(hunk).toContain(" 3\n");
    expect(hunk).toContain("@@ -1,7 +1,7 @@");
  });

  it("compares syntax trees ignoring trivia and reports the first difference", () => {
    const a = source("const x = 1; // c\n");
    expect(compareAst(a, source("const   x = 1;\n")).difference).toBeNull();
    expect(compareAst(a, source("const x = 2;\n")).difference).toContain("NumericLiteral:1");
    expect(compareAst(a, source("const x = 1;\nconst y = 1;\n")).difference).toContain("EndOfFileToken");
  });

  it("includes jsx text and templates in the sequence", () => {
    const items = astSequence(source("const a = <b>  hi   there </b>; const t = `x${a}y`;\n", "a.tsx")).map((i) => i.text);
    expect(items).toContain("JsxText:hi there");
    expect(items).toContain("TemplateHead:x");
    expect(items).toContain("TemplateTail:y");
  });

  it("lists extra value imports, ignoring type-only ones", () => {
    const original = source("import { A } from 'm';\nimport D from 'd';\n", "a.js");
    const stripped = source("import { A, B } from 'm';\nimport D, { E } from 'd';\nimport type { T } from 't';\nimport * as ns from 'n';\nimport 'side';\n", "a.js");
    expect(extraValueImports(original, stripped)).toEqual([
      { name: "B", module: "m" },
      { name: "E", module: "d" },
      { name: "ns", module: "n" },
    ]);
  });
});
