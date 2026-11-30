// Pack every npm package and check the tarball is the published form: compiled
// output only, every export target present, and nothing missing from the build.
//
// Packing runs each package's `prepack`, so this proves the pack route itself
// builds. It starts by deleting `dist`, so stale output cannot satisfy it.

import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { PACKAGE_DIRECTORIES, builtFilesFor, exportTargets } from "./package-layout.ts";
import { readPackageManifest } from "./proof-json.ts";
import { run } from "./proof-support.ts";

const ROOT_FILES = ["LICENSE", "README.md", "package.json"];

/**
 * Everything wrong with one tarball. `entries` are its files relative to
 * `package/`; `sources` are the package's files relative to `src/`.
 */
export function packageContentProblems(
  manifest: { readonly types?: unknown; readonly exports?: unknown },
  entries: ReadonlyArray<string>,
  sources: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const shipped = new Set(entries);
  const problems: Array<string> = [];
  for (const entry of entries) {
    if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) {
      problems.push(`ships raw TypeScript: ${entry}`);
    }
    if (!entry.startsWith("dist/") && !ROOT_FILES.includes(entry)) {
      problems.push(`ships a file outside dist/: ${entry}`);
    }
  }
  for (const required of ROOT_FILES) {
    if (!shipped.has(required)) {
      problems.push(`is missing ${required}`);
    }
  }
  const targets = exportTargets(manifest);
  if (targets.length === 0) {
    problems.push("declares no export targets");
  }
  for (const target of targets) {
    if (!shipped.has(target.replace(/^\.\//, ""))) {
      problems.push(`is missing export target ${target}`);
    }
  }
  for (const built of sources.flatMap(builtFilesFor)) {
    if (!shipped.has(`dist/${built}`)) {
      problems.push(`is missing built file dist/${built}`);
    }
  }
  return [...new Set(problems)];
}

async function verify(): Promise<void> {
  const repoRoot = resolve(import.meta.dir, "..");
  const destination = await mkdtemp(join(tmpdir(), "longhorn-package-contents-"));
  try {
    for (const directory of PACKAGE_DIRECTORIES) {
      await rm(join(repoRoot, "packages", directory, "dist"), { recursive: true, force: true });
    }
    const report = [];
    for (const directory of PACKAGE_DIRECTORIES) {
      const packageRoot = join(repoRoot, "packages", directory);
      const manifest = readPackageManifest(
        await readFile(join(packageRoot, "package.json"), "utf8"),
      );
      await run(["bun", "pm", "pack", "--quiet", "--destination", destination], packageRoot);
      const tarball = join(
        destination,
        `${manifest.name.replace("@", "").replace("/", "-")}-${manifest.version}.tgz`,
      );
      const entries = (await run(["tar", "-tzf", tarball], destination))
        .split("\n")
        .filter((line) => line.length > 0 && !line.endsWith("/"))
        .map((line) => line.replace(/^package\//, ""));
      const packed = readPackageManifest(
        await run(["tar", "-xOzf", tarball, "package/package.json"], destination),
      );
      const sourceRoot = join(packageRoot, "src");
      const sources = (await readdir(sourceRoot, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name).slice(sourceRoot.length + 1));
      const problems = packageContentProblems(packed, entries, sources);
      if (problems.length > 0) {
        throw new Error(`${manifest.name} tarball ${problems.join("\n  ")}`);
      }
      report.push({
        name: manifest.name,
        files: entries.length,
        exportTargets: exportTargets(packed).length,
      });
    }
    console.log(
      JSON.stringify(
        { schema: "longhorn.package-contents.v1", outcome: "pass", packages: report },
        null,
        2,
      ),
    );
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await verify();
}
