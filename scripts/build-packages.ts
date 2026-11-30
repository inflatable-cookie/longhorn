// Build the publishable form of the npm packages into `packages/<name>/dist`:
// compiled JavaScript, `.svelte.js` rune modules, `.svelte` components and
// `.d.ts` declarations.
//
//   bun scripts/build-packages.ts                  all packages
//   bun scripts/build-packages.ts longhorn-tauri   one package and what it needs
//
// Each package's `prepack` runs this, so every `npm pack`, `bun pm pack` and
// publish ships fresh output. Output is staged beside `dist` and moved into
// place only after it checks out: a failed build never leaves a partial `dist`.

import { readFile, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  PACKAGE_DIRECTORIES,
  buildPlan,
  builtFilesFor,
  rewriteDeclarationSpecifiers,
  unresolvedSpecifiers,
} from "./package-layout.ts";
import type { PackageDirectory } from "./package-layout.ts";

const repoRoot = resolve(import.meta.dir, "..");

const requested = process.argv.slice(2).map((argument) => {
  const name = PACKAGE_DIRECTORIES.find((directory) => directory === argument);
  if (!name) {
    throw new Error(
      `unknown package ${argument}; expected one of ${PACKAGE_DIRECTORIES.join(", ")}`,
    );
  }
  return name;
});

for (const name of buildPlan(requested.length > 0 ? requested : PACKAGE_DIRECTORIES)) {
  await buildPackage(name);
}

async function buildPackage(name: PackageDirectory): Promise<void> {
  const packageRoot = join(repoRoot, "packages", name);
  const staging = `.build-${process.pid}`;
  const stagingRoot = join(packageRoot, staging);
  await rm(stagingRoot, { recursive: true, force: true });
  try {
    const sources = await listFiles(join(packageRoot, "src"));
    if (sources.some((path) => path.endsWith(".svelte"))) {
      await runTool(packageRoot, [
        "svelte-package",
        "--input",
        "src",
        "--output",
        staging,
        "--tsconfig",
        "tsconfig.build.json",
      ]);
      // svelte-package leaves its own staging tree behind.
      await rm(join(packageRoot, ".svelte-kit", "__package__"), { recursive: true, force: true });
      await rmdir(join(packageRoot, ".svelte-kit")).catch(() => {});
    } else {
      await runTool(packageRoot, ["tsc", "--project", "tsconfig.build.json", "--outDir", staging]);
    }

    const built = new Set(await listFiles(stagingRoot));
    const missing = sources.flatMap(builtFilesFor).filter((path) => !built.has(path));
    if (missing.length > 0) {
      throw new Error(`${name} build omitted ${missing.join(", ")}`);
    }
    const broken: Array<string> = [];
    for (const path of built) {
      if (!/(\.js|\.d\.ts|\.svelte)$/.test(path)) {
        continue;
      }
      const file = join(stagingRoot, path);
      let text = await readFile(file, "utf8");
      if (path.endsWith(".d.ts")) {
        text = rewriteDeclarationSpecifiers(path, text);
        await writeFile(file, text);
      }
      broken.push(
        ...unresolvedSpecifiers(built, path, text).map((value) => `${path} imports ${value}`),
      );
    }
    if (broken.length > 0) {
      throw new Error(`${name} build has unresolved imports:\n${broken.join("\n")}`);
    }

    const output = join(packageRoot, "dist");
    await rm(output, { recursive: true, force: true });
    await rename(stagingRoot, output);
    console.error(`built packages/${name}/dist (${built.size} files)`);
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
}

/** Run a locked workspace tool. Its output goes to stderr: pack callers read
 * stdout for the tarball name. */
async function runTool(cwd: string, command: ReadonlyArray<string>): Promise<void> {
  const [tool, ...args] = command;
  const child = Bun.spawn([join(repoRoot, "node_modules", ".bin", tool ?? ""), ...args], {
    cwd,
    stdout: 2,
    stderr: "inherit",
  });
  const code = await child.exited;
  if (code !== 0) {
    throw new Error(`${command.join(" ")} failed in ${cwd} with exit code ${code}`);
  }
}

async function listFiles(root: string): Promise<Array<string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .sort();
}
