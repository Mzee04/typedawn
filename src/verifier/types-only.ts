import type { Toolchain } from "../toolchain.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as prettier from "prettier";
import { blankSourceFile } from "ts-blank-space";
import ts from "typescript";
import type { CheckContext, CheckOutcome } from "./types.ts";

export type Stripper = "ts-blank-space" | "ts.transpileModule";

export interface RuntimeConstruct {
  construct: string;
  line: number;
  /** Set when Tirion can fix it: the construct is rejected with this message instead of parking the file. */
  fixable?: string;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function scriptKindOf(path: string): ts.ScriptKind {
  if (path.endsWith(".tsx")) {
    return ts.ScriptKind.TSX;
  }
  if (path.endsWith(".ts")) {
    return ts.ScriptKind.TS;
  }
  return path.endsWith(".jsx") ? ts.ScriptKind.JSX : ts.ScriptKind.JS;
}

function parse(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKindOf(path));
}

function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

/** A namespace emits code unless it holds only types (or is ambient). */
function emitsValues(node: ts.ModuleDeclaration): boolean {
  if (node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword) === true) {
    return false;
  }
  const body = node.body;
  if (body === undefined) {
    return false;
  }
  if (ts.isModuleDeclaration(body)) {
    return emitsValues(body);
  }
  if (!ts.isModuleBlock(body)) {
    return false;
  }
  return body.statements.some((statement) => {
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
      return false;
    }
    return !ts.isModuleDeclaration(statement) || emitsValues(statement);
  });
}

const PARAMETER_PROPERTY_MODIFIERS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.PublicKeyword,
  ts.SyntaxKind.PrivateKeyword,
  ts.SyntaxKind.ProtectedKeyword,
  ts.SyntaxKind.ReadonlyKeyword,
  ts.SyntaxKind.OverrideKeyword,
]);

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) ?? false);
}

function className(node: ts.PropertyDeclaration, source: ts.SourceFile): string {
  const parent = node.parent;
  return ts.isClassLike(parent) && parent.name !== undefined ? parent.name.getText(source) : "ClassName";
}

/** Names of the class fields the file declares (a JavaScript class field is real code, so it may stay). */
function classFieldNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyDeclaration(node)) {
      names.add(node.name.getText(source));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/**
 * Constructs that emit runtime code when the types are stripped. They are refused before any comparison.
 * A class field without `declare` that the original did not have is fixable (`fixable` holds the message).
 */
export function findRuntimeConstructs(
  source: ts.SourceFile,
  original?: ts.SourceFile,
  toolchain?: Toolchain,
): RuntimeConstruct[] {
  const found: RuntimeConstruct[] = [];
  const known = original === undefined ? new Set<string>() : classFieldNames(original);
  const add = (construct: string, node: ts.Node, fixable?: string) =>
    found.push({ construct, line: lineOf(source, node), ...(fixable === undefined ? {} : { fixable }) });
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyDeclaration(node) && !hasModifier(node, ts.SyntaxKind.DeclareKeyword) && !known.has(node.name.getText(source))) {
      const name = node.name.getText(source);
      const type = node.type?.getText(source) ?? "<type>";
      add(
        `class field \`${name}\``,
        node,
        toolchain?.compiler === "babel" && toolchain.declareFields === "breaks-build"
          ? `class field \`${name}\` at line ${lineOf(source, node)} is a runtime change, and this target's Babel cannot compile \`declare\` fields: remove the field declaration and type it by merging an interface of the same name with the class (\`interface ${className(node, source)} { ${name}: ${type} }\`), with \`// eslint-disable-next-line\` comments for the ESLint rules that complain`
          : `class field \`${name}\` at line ${lineOf(source, node)} is a runtime change; declare it with \`declare ${name}: ${type};\``,
      );
    } else if (ts.isEnumDeclaration(node)) {
      add(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Const ? "const enum" : "enum", node);
    } else if (ts.isModuleDeclaration(node) && !ts.isModuleDeclaration(node.parent) && emitsValues(node)) {
      add(node.flags & ts.NodeFlags.Namespace ? "namespace" : "module block", node);
    } else if (ts.isParameter(node) && node.modifiers?.some((m) => PARAMETER_PROPERTY_MODIFIERS.has(m.kind)) === true) {
      add("parameter property", node);
    } else if (ts.canHaveDecorators(node) && (ts.getDecorators(node)?.length ?? 0) > 0) {
      add("decorator", node);
    } else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly) {
      add("`import x =`", node);
    } else if (ts.isExportAssignment(node) && node.isExportEquals === true) {
      add("`export =`", node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found.sort((a, b) => a.line - b.line);
}

/** Blanks the types with ts-blank-space; falls back to `ts.transpileModule` for a file it cannot handle. */
export function stripTypes(path: string, text: string): { output: string; stripper: Stripper } {
  let unsupported = false;
  const output = blankSourceFile(parse(path, text), () => {
    unsupported = true;
  });
  if (!unsupported) {
    return { output, stripper: "ts-blank-space" };
  }
  const transpiled = ts.transpileModule(text, {
    fileName: path,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.Preserve,
      verbatimModuleSyntax: true,
    },
  });
  return { output: transpiled.outputText, stripper: "ts.transpileModule" };
}

/** Replaces every comment with spaces (newlines stay), so comments never count as code. */
export function blankComments(path: string, text: string): string {
  const source = parse(path, text);
  const ranges = new Map<number, number>();
  const collect = (comments: ts.CommentRange[] | undefined) => {
    for (const comment of comments ?? []) {
      ranges.set(comment.pos, comment.end);
    }
  };
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.JsxText) {
      return;
    }
    collect(ts.getLeadingCommentRanges(text, node.getFullStart()));
    collect(ts.getTrailingCommentRanges(text, node.getEnd()));
    for (const child of node.getChildren(source)) {
      visit(child);
    }
  };
  visit(source);
  let result = text;
  for (const [pos, end] of [...ranges].sort((a, b) => b[0] - a[0])) {
    result = result.slice(0, pos) + result.slice(pos, end).replace(/[^\n]/g, " ") + result.slice(end);
  }
  return result;
}

export async function formatJs(text: string, configPath: string): Promise<string> {
  const config = (await prettier.resolveConfig(configPath)) ?? {};
  const formatted = await prettier.format(blankComments(configPath, text), { ...config, parser: "babel" });
  // Blanking a type-only line leaves an empty line behind; blank lines are not code.
  return formatted.split("\n").filter((line) => line.trim() !== "").join("\n");
}

/** The first differing hunk as a unified diff with a few lines of context (long hunks are cut). */
export function firstHunk(original: string, stripped: string, context = 3, maxLines = 30): string {
  const a = original.split("\n");
  const b = stripped.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const from = Math.max(0, start - context);
  const before = a.slice(from, start);
  const removed = a.slice(start, Math.min(endA, start + maxLines));
  const added = b.slice(start, Math.min(endB, start + maxLines));
  const after = a.slice(endA, endA + context);
  const body = [
    ...before.map((line) => ` ${line}`),
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
    ...after.map((line) => ` ${line}`),
  ];
  const header = `@@ -${from + 1},${before.length + (endA - start) + after.length} +${from + 1},${before.length + (endB - start) + after.length} @@`;
  return ["--- original (formatted)", "+++ typed, types stripped (formatted)", header, ...body].join("\n");
}

interface AstItem {
  text: string;
  line: number;
}

/** Node kinds plus identifier and literal texts, in order; trivia is not part of the tree. */
export function astSequence(source: ts.SourceFile): AstItem[] {
  const items: AstItem[] = [];
  const visit = (node: ts.Node): void => {
    let text = ts.SyntaxKind[node.kind] ?? String(node.kind);
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      text = `Identifier:${node.text}`;
    } else if (ts.isStringLiteral(node)) {
      text = `StringLiteral:${node.text}`;
    } else if (ts.isNumericLiteral(node)) {
      text = `NumericLiteral:${node.text}`;
    } else if (ts.isNoSubstitutionTemplateLiteral(node)) {
      text = `TemplateLiteral:${node.text}`;
    } else if (ts.isTemplateHead(node)) {
      text = `TemplateHead:${node.text}`;
    } else if (ts.isTemplateMiddle(node)) {
      text = `TemplateMiddle:${node.text}`;
    } else if (ts.isTemplateTail(node)) {
      text = `TemplateTail:${node.text}`;
    } else if (node.kind === ts.SyntaxKind.JsxText) {
      text += `:${(node as ts.JsxText).text.replace(/\s+/g, " ").trim()}`;
    }
    items.push({ text, line: lineOf(source, node) });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return items;
}

export function compareAst(original: ts.SourceFile, stripped: ts.SourceFile): { digest: string; difference: string | null } {
  const left = astSequence(original);
  const right = astSequence(stripped);
  const digest = sha256(right.map((item) => item.text).join("\n"));
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a?.text !== b?.text) {
      return {
        digest,
        difference: `Syntax trees differ at node ${index + 1}: original has ${a?.text ?? "(end)"} (line ${a?.line ?? "?"}), typed file with types stripped has ${b?.text ?? "(end)"} (line ${b?.line ?? "?"})`,
      };
    }
  }
  return { digest, difference: null };
}

function importedNames(source: ts.SourceFile): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      continue;
    }
    const clause = statement.importClause;
    const names: string[] = [];
    if (clause !== undefined && !clause.isTypeOnly) {
      if (clause.name !== undefined) {
        names.push(clause.name.text);
      }
      if (clause.namedBindings !== undefined && ts.isNamespaceImport(clause.namedBindings)) {
        names.push(clause.namedBindings.name.text);
      }
      if (clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) {
          if (!element.isTypeOnly) {
            names.push(element.name.text);
          }
        }
      }
    }
    const module = statement.moduleSpecifier.text;
    result.set(module, [...(result.get(module) ?? []), ...names]);
  }
  return result;
}

/** Names the typed file imports as values that the original did not import: types in a value import. */
export function extraValueImports(original: ts.SourceFile, stripped: ts.SourceFile): { name: string; module: string }[] {
  const before = importedNames(original);
  const extra: { name: string; module: string }[] = [];
  for (const [module, names] of importedNames(stripped)) {
    const known = new Set(before.get(module) ?? []);
    extra.push(...names.filter((name) => !known.has(name)).map((name) => ({ name, module })));
  }
  return extra;
}

/** Check 1: the typed file, with its types stripped, must be the original JavaScript. */
export async function checkTypesOnly(context: CheckContext): Promise<CheckOutcome> {
  const typed = readFileSync(join(context.worktree, context.file), "utf8");
  const show = await context.exec("git", ["show", `${context.headSha}:${context.originalPath}`], {
    cwd: context.worktree,
  });
  if (show.exitCode !== 0) {
    return {
      status: "park",
      reason: "needs-human",
      messages: [`Could not read the original ${context.originalPath} at ${context.headSha}: ${show.stderr.trim()}`],
      detail: {},
    };
  }
  const original = show.stdout;
  const typedSource = parse(context.file, typed);
  const found = findRuntimeConstructs(typedSource, parse(context.originalPath, original), context.toolchain);
  const fixable = found.filter((c) => c.fixable !== undefined);
  const constructs = found.filter((c) => c.fixable === undefined);
  if (constructs.length > 0) {
    return {
      status: "park",
      reason: "runtime-change",
      messages: constructs.map((c) => `${c.construct} at line ${c.line} emits runtime code; types-only conversion cannot contain it`),
      detail: { constructs: constructs.map((c) => `${c.construct}@${c.line}`).join(", ") },
    };
  }
  const { output, stripper } = stripTypes(context.file, typed);
  const configPath = join(context.worktree, context.originalPath);
  let formattedOriginal: string;
  let formattedStripped: string;
  try {
    formattedOriginal = await formatJs(original, configPath);
    formattedStripped = await formatJs(output, configPath);
  } catch (error) {
    return {
      status: "reject",
      messages: [`The stripped file or the original could not be parsed: ${error instanceof Error ? error.message : String(error)}`],
      detail: { stripper },
    };
  }
  if (fixable.length > 0) {
    return {
      status: "reject",
      messages: fixable.map((c) => c.fixable ?? ""),
      detail: { constructs: fixable.map((c) => `${c.construct}@${c.line}`).join(", ") },
    };
  }
  const originalSource = parse(context.originalPath, original);
  const strippedSource = parse(context.originalPath, output);
  // Trees are compared after Prettier: it drops redundant parentheses and keeps those that change meaning.
  const ast = compareAst(parse(context.originalPath, formattedOriginal), parse(context.originalPath, formattedStripped));
  const detail = {
    stripper,
    originalSha256: sha256(formattedOriginal),
    strippedSha256: sha256(formattedStripped),
    astDigest: ast.digest,
  };
  const messages: string[] = [];
  if (formattedOriginal !== formattedStripped) {
    messages.push(
      `Removing the types does not give back the original JavaScript. First difference:\n${firstHunk(formattedOriginal, formattedStripped)}`,
    );
  }
  if (ast.difference !== null) {
    messages.push(ast.difference);
  }
  for (const extra of extraValueImports(originalSource, strippedSource)) {
    messages.push(
      `\`${extra.name}\` is imported as a value from "${extra.module}" but the original did not import it: import types with \`import type { ${extra.name} } from "${extra.module}"\`.`,
    );
  }
  return messages.length === 0 ? { status: "pass", detail } : { status: "reject", messages, detail };
}
