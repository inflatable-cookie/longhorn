import { describe, expect, test } from "bun:test";

import { packageContentProblems } from "./verify-package-contents.ts";

const manifest = {
  types: "./dist/index.d.ts",
  exports: {
    ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
    "./state": { types: "./dist/state.svelte.d.ts", default: "./dist/state.svelte.js" },
    "./package.json": "./package.json",
  },
};
const sources = ["index.ts", "state.svelte.ts", "View.svelte"];
const complete = [
  "LICENSE",
  "README.md",
  "package.json",
  "dist/index.js",
  "dist/index.d.ts",
  "dist/state.svelte.js",
  "dist/state.svelte.d.ts",
  "dist/View.svelte",
  "dist/View.svelte.d.ts",
];

describe("published tarball contents", () => {
  test("accepts a complete build", () => {
    expect(packageContentProblems(manifest, complete, sources)).toEqual([]);
  });

  test("refuses raw TypeScript and shipped sources", () => {
    expect(packageContentProblems(manifest, [...complete, "src/state.svelte.ts"], sources)).toEqual(
      [
        "ships raw TypeScript: src/state.svelte.ts",
        "ships a file outside dist/: src/state.svelte.ts",
      ],
    );
    expect(packageContentProblems(manifest, [...complete, "dist/left.ts"], sources)).toEqual([
      "ships raw TypeScript: dist/left.ts",
    ]);
  });

  test("refuses a tarball packed without a build", () => {
    const unbuilt = ["LICENSE", "README.md", "package.json"];
    expect(packageContentProblems(manifest, unbuilt, sources)).toContain(
      "is missing export target ./dist/state.svelte.js",
    );
  });

  test("refuses a partial build that no export names", () => {
    const entries = complete.filter((entry) => entry !== "dist/View.svelte");
    expect(packageContentProblems(manifest, entries, sources)).toEqual([
      "is missing built file dist/View.svelte",
    ]);
  });

  test("refuses a missing licence and an empty export map", () => {
    expect(packageContentProblems({}, ["README.md", "package.json"], [])).toEqual([
      "is missing LICENSE",
      "declares no export targets",
    ]);
  });
});
