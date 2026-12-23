import { readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";

export function scriptKindFor(path: string): ts.ScriptKind {
  if (path.endsWith(".tsx") || path.endsWith(".jsx")) {
    return path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.JSX;
  }
  return path.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
}

export function parseSource(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKindFor(path));
}

/** Module specifiers from static imports, re-exports, `require("x")` and `import("x")`. */
export function collectSpecifiers(source: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      found.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node)) {
      const first = node.arguments[0];
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      if ((isRequire || isImport) && first !== undefined && ts.isStringLiteral(first)) {
        found.push(first.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const EXTENSIONS = [".js", ".jsx", ".ts", ".tsx"];

/** Exact file, then with an extension, then `/index.*`. Undefined when nothing matches. */
export function resolveRelative(from: string, specifier: string, files: ReadonlySet<string>): string | undefined {
  const base = posix.normalize(posix.join(posix.dirname(from), specifier)).replace(/\/$/, "");
  const attempts = [base, ...EXTENSIONS.map((ext) => base + ext), ...EXTENSIONS.map((ext) => `${base}/index${ext}`)];
  return attempts.find((attempt) => files.has(attempt));
}

export interface ImportWarning {
  file: string;
  specifier: string;
}

export interface ImportScan {
  /** Per candidate: the candidate files it imports (sorted, no self edges). */
  graph: Map<string, string[]>;
  warnings: ImportWarning[];
}

export function scanImports(
  targetPath: string,
  candidates: readonly string[],
  tracked: readonly string[],
  read: (path: string) => string = (path) => readFileSync(`${targetPath}/${path}`, "utf8"),
): ImportScan {
  const trackedSet = new Set(tracked);
  const candidateSet = new Set(candidates);
  const graph = new Map<string, string[]>();
  const warnings: ImportWarning[] = [];
  for (const file of candidates) {
    const edges = new Set<string>();
    for (const specifier of collectSpecifiers(parseSource(file, read(file)))) {
      if (!specifier.startsWith(".")) {
        continue;
      }
      const resolved = resolveRelative(file, specifier, trackedSet);
      if (resolved === undefined) {
        warnings.push({ file, specifier });
      } else if (candidateSet.has(resolved) && resolved !== file) {
        edges.add(resolved);
      }
    }
    graph.set(file, [...edges].sort((a, b) => a.localeCompare(b)));
  }
  return { graph, warnings };
}
