// The published form of the npm packages: `src/` compiles into `dist/`, and the
// export maps name only `dist/` files. Shared by the build, the tarball check,
// the package boundary suites and the API reference. Pure: importing it does
// nothing.

import ts from "typescript";

/** Package directories, in build order. */
export const PACKAGE_DIRECTORIES = [
  "longhorn",
  "longhorn-tauri",
  "longhorn-poodle-svelte",
] as const;

export type PackageDirectory = (typeof PACKAGE_DIRECTORIES)[number];

/** Packages whose declarations must exist before this one can build. */
const BUILD_DEPENDENCIES: Record<PackageDirectory, ReadonlyArray<PackageDirectory>> = {
  longhorn: [],
  "longhorn-tauri": ["longhorn"],
  "longhorn-poodle-svelte": ["longhorn"],
};

/** The requested packages and everything they need, in build order. */
export function buildPlan(
  requested: ReadonlyArray<PackageDirectory>,
): ReadonlyArray<PackageDirectory> {
  const wanted = new Set(requested.flatMap((name) => [...BUILD_DEPENDENCIES[name], name]));
  return PACKAGE_DIRECTORIES.filter((name) => wanted.has(name));
}

/** The source file a published `./dist/…` export target is compiled from. */
export function sourceForTarget(target: string): string {
  if (target === "./package.json") {
    return target;
  }
  if (!target.startsWith("./dist/") || target.includes("../") || !/(\.d\.ts|\.js)$/.test(target)) {
    throw new Error(`export target ${target} is not built output under ./dist/`);
  }
  return target.replace(/^\.\/dist\//, "./src/").replace(/(\.d\.ts|\.js)$/, ".ts");
}

/** Every file an export map (and the `types` field) names. */
export function exportTargets(manifest: {
  readonly types?: unknown;
  readonly exports?: unknown;
}): ReadonlyArray<string> {
  const targets = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      targets.add(value);
    } else if (value !== null && typeof value === "object") {
      for (const entry of Object.values(value)) {
        visit(entry);
      }
    }
  };
  visit(manifest.types);
  visit(manifest.exports);
  return [...targets].sort();
}

/** Files the build must produce for one `src/` file, relative to `src/`. */
export function builtFilesFor(source: string): ReadonlyArray<string> {
  if (source.endsWith(".d.ts")) {
    return [source];
  }
  if (source.endsWith(".ts")) {
    const stem = source.slice(0, -".ts".length);
    return [`${stem}.js`, `${stem}.d.ts`];
  }
  if (source.endsWith(".svelte")) {
    return [source, `${source}.d.ts`];
  }
  return [];
}

type Specifier = { readonly start: number; readonly end: number; readonly value: string };

/** Module specifiers of a TypeScript or JavaScript module, with their spans. */
function moduleSpecifiers(fileName: string, text: string): ReadonlyArray<Specifier> {
  const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const found: Array<Specifier> = [];
  const add = (node: ts.Node | undefined): void => {
    if (node !== undefined && ts.isStringLiteralLike(node)) {
      // Spans cover the text between the quotes.
      found.push({ start: node.getStart(file) + 1, end: node.getEnd() - 1, value: node.text });
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      add(node.moduleSpecifier);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node.arguments[0]);
    } else if (ts.isModuleDeclaration(node)) {
      add(node.name);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/**
 * Point a declaration file's relative `.ts` specifiers at the `.js` files that
 * ship. `rewriteRelativeImportExtensions` rewrites emitted JavaScript only.
 */
export function rewriteDeclarationSpecifiers(fileName: string, text: string): string {
  let result = text;
  // Last first, so earlier spans stay valid.
  for (const { start, end, value } of [...moduleSpecifiers(fileName, text)].reverse()) {
    if (value.startsWith(".") && value.endsWith(".ts") && !value.endsWith(".d.ts")) {
      result = `${result.slice(0, start)}${value.slice(0, -".ts".length)}.js${result.slice(end)}`;
    }
  }
  return result;
}

/**
 * Relative specifiers in built output that name no shipped file. `files` holds
 * paths relative to the output root, with `/` separators.
 */
export function unresolvedSpecifiers(
  files: ReadonlySet<string>,
  path: string,
  text: string,
): ReadonlyArray<string> {
  const declaration = path.endsWith(".d.ts");
  const modules = path.endsWith(".svelte")
    ? [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1] ?? "")
    : [text];
  const problems: Array<string> = [];
  for (const module of modules) {
    for (const { value } of moduleSpecifiers(path.replace(/\.svelte$/, ".ts"), module)) {
      if (!value.startsWith(".")) {
        continue;
      }
      const target = new URL(value, `file:///${path}`).pathname.slice(1);
      // A declaration may import a module that ships only types.
      const candidates = declaration
        ? [target, `${target}.d.ts`, target.replace(/\.js$/, ".d.ts")]
        : [target];
      const rawTypeScript = value.endsWith(".ts") && !value.endsWith(".d.ts");
      if (rawTypeScript || !candidates.some((candidate) => files.has(candidate))) {
        problems.push(value);
      }
    }
  }
  return problems;
}
