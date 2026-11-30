import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import ts from "typescript";

import {
  PACKAGE_DIRECTORIES,
  buildPlan,
  builtFilesFor,
  rewriteDeclarationSpecifiers,
  sourceForTarget,
  unresolvedSpecifiers,
} from "./package-layout.ts";
import { readPackageManifest, requireRecord, requireString } from "./proof-json.ts";

const repoRoot = resolve(import.meta.dir, "..");

function compilerOptions(directory: string): ts.CompilerOptions {
  const config = join(repoRoot, "packages", directory, "tsconfig.json");
  const read = ts.readConfigFile(config, (path) => ts.sys.readFile(path));
  return ts.parseJsonConfigFileContent(read.config, ts.sys, resolve(config, ".."), {}, config)
    .options;
}

// The export maps name `dist/`, so in-repo resolution rests on tsconfig paths.
// A subpath they miss would resolve to whatever `dist/` happens to hold.
describe("workspace source resolution", () => {
  for (const directory of PACKAGE_DIRECTORIES) {
    const manifest = readPackageManifest(
      readFileSync(join(repoRoot, "packages", directory, "package.json"), "utf8"),
    );
    test(`${manifest.name} exports resolve to their sources`, () => {
      const subpaths = Object.entries(manifest.exports ?? {}).filter(
        ([subpath]) => subpath !== "./package.json",
      );
      expect(subpaths.length).toBeGreaterThan(0);
      for (const [subpath, conditions] of subpaths) {
        const specifier = `${manifest.name}${subpath.slice(1)}`;
        const target = requireString(
          requireRecord(conditions, subpath).default,
          `${specifier} default target`,
        );
        const source = join(repoRoot, "packages", directory, sourceForTarget(target));
        // Every package resolves its siblings and itself from its own config.
        for (const importer of PACKAGE_DIRECTORIES) {
          const containing = join(repoRoot, "packages", importer, "src", "importer.ts");
          expect(
            ts.resolveModuleName(specifier, containing, compilerOptions(importer), ts.sys)
              .resolvedModule?.resolvedFileName,
          ).toBe(source);
          expect(Bun.resolveSync(specifier, join(repoRoot, "packages", importer, "src"))).toBe(
            source,
          );
        }
      }
    });
  }
});

describe("build plan", () => {
  test("builds dependencies first and only once", () => {
    expect(buildPlan(["longhorn-poodle-svelte", "longhorn-tauri"])).toEqual([
      "longhorn",
      "longhorn-tauri",
      "longhorn-poodle-svelte",
    ]);
    expect(buildPlan(["longhorn"])).toEqual(["longhorn"]);
  });
});

describe("built output", () => {
  test("rune modules stay .svelte.js", () => {
    expect(builtFilesFor("bindings/layout.svelte.ts")).toEqual([
      "bindings/layout.svelte.js",
      "bindings/layout.svelte.d.ts",
    ]);
    expect(sourceForTarget("./dist/bindings/layout.svelte.d.ts")).toBe(
      "./src/bindings/layout.svelte.ts",
    );
    expect(() => sourceForTarget("./src/bindings/layout.svelte.ts")).toThrow("not built output");
  });

  test("declaration specifiers point at shipped JavaScript", () => {
    const source = [
      'import type { A } from "./a.ts";',
      'export * from "../b.svelte.ts";',
      'export type C = import("./c.ts").C;',
      'import type { D } from "@scope/pkg/d.ts";',
      "export declare const text: './not-a-specifier.ts';",
    ].join("\n");
    expect(rewriteDeclarationSpecifiers("x.d.ts", source)).toBe(
      [
        'import type { A } from "./a.js";',
        'export * from "../b.svelte.js";',
        'export type C = import("./c.js").C;',
        'import type { D } from "@scope/pkg/d.ts";',
        "export declare const text: './not-a-specifier.ts';",
      ].join("\n"),
    );
  });

  test("reports raw and missing relative imports", () => {
    const files = new Set(["a/index.js", "a/kept.js", "a/typed.d.ts", "a/View.svelte"]);
    expect(
      unresolvedSpecifiers(
        files,
        "a/index.js",
        'import "./kept.js"; import "./gone.js"; import "./kept.ts"; import "svelte";',
      ),
    ).toEqual(["./gone.js", "./kept.ts"]);
    expect(unresolvedSpecifiers(files, "a/index.d.ts", 'export * from "./typed.js";')).toEqual([]);
    expect(
      unresolvedSpecifiers(
        files,
        "a/View.svelte",
        '<script lang="ts">\n  import x from "./gone.js";\n</script>',
      ),
    ).toEqual(["./gone.js"]);
  });
});
