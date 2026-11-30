import { readFile, readdir, stat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { URL as NodeURL, fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { sourceForTarget } from "../../../scripts/package-layout.ts";

// Node's URL, not the global: the happy-dom environment shadows `URL` with a
// window implementation that resolves a file-scheme base against the page
// location, which would send every path here to http://localhost.
const packageRoot = fileURLToPath(new NodeURL("../", import.meta.url));
const repositoryRoot = resolve(packageRoot, "../..");

const POODLE = "@inflatable-cookie/poodle-svelte";

type Manifest = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

function manifest(root: string): Manifest {
  return JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as Manifest;
}

const rootManifest = manifest(repositoryRoot);
const packageManifest = manifest(packageRoot);

function workspaceVersion(): string {
  // Read Cargo.toml here. `scripts/longhorn-version.ts` is the shared
  // reader, but this suite runs under happy-dom, which shadows `URL` and
  // cannot evaluate that module.
  const cargo = readFileSync(resolve(repositoryRoot, "Cargo.toml"), "utf8");
  const match = /\[workspace\.package\][^[]*?^version = "([^"]+)"/m.exec(cargo);
  if (!match?.[1]) {
    throw new Error("workspace.package.version not found in Cargo.toml");
  }
  return match[1];
}

async function sourceFiles(dir: string): Promise<Array<string>> {
  const entries = await readdir(dir);
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(dir, entry);
      if ((await stat(path)).isDirectory()) {
        return sourceFiles(path);
      }
      return /\.(ts|svelte)$/.test(entry) ? [path] : [];
    }),
  );
  return nested.flat();
}

describe("@inflatable-cookie/longhorn-poodle-svelte package boundary", () => {
  it("peers on the published ranges and keeps Poodle optional", async () => {
    const metadata = JSON.parse(await readFile(resolve(packageRoot, "package.json"), "utf8"));
    expect(metadata.dependencies).toBeUndefined();
    expect(metadata.peerDependencies).toEqual({
      "@inflatable-cookie/longhorn": workspaceVersion(),
      "@inflatable-cookie/poodle-core": ">=0.5.0 <0.6",
      "@inflatable-cookie/poodle-svelte": ">=0.5.0 <0.6",
      svelte: ">=5.56.8 <6",
    });
    expect(metadata.peerDependenciesMeta).toEqual({
      "@inflatable-cookie/poodle-core": { optional: true },
      "@inflatable-cookie/poodle-svelte": { optional: true },
    });
  });

  it("has a source for every export target", async () => {
    const metadata = JSON.parse(await readFile(resolve(packageRoot, "package.json"), "utf8"));
    const exports = metadata.exports as Record<string, string | Record<string, string>>;
    for (const target of Object.values(exports)) {
      const paths = typeof target === "string" ? [target] : Object.values(target);
      for (const path of paths) {
        // Targets name built output; `check:packages` proves the tarball.
        await expect(stat(resolve(packageRoot, sourceForTarget(path)))).resolves.toBeDefined();
      }
    }
  });

  // The projection tier consumes the framework, but only across its published
  // surface. A relative path into the sibling package would defeat the split.
  it("reaches the framework only through its public specifiers", async () => {
    const files = await sourceFiles(resolve(packageRoot, "src"));
    const offenders: Array<string> = [];
    for (const file of files) {
      const text = await readFile(file, "utf8");
      if (/from "\.\.\/\.\.\/longhorn\//.test(text)) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });

  // Contract 012: Poodle is consumed as one public package, never by reaching
  // past its root into component source.
  it("consumes Poodle only at its package root", async () => {
    const files = await sourceFiles(resolve(packageRoot, "src"));
    const offenders: Array<string> = [];
    for (const file of files) {
      const text = await readFile(file, "utf8");
      if (
        text.includes("@inflatable-cookie/poodle-svelte/") ||
        text.includes("/components/src/") ||
        text.includes("/Users/")
      ) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });

  // Contract 013: a binding composes Poodle primitives and carries no CSS. A
  // `<style>` block in this package is a layout decision made on the wrong
  // side of the boundary (g02.020 stage 3).
  it("ships no <style> blocks", async () => {
    const files = await sourceFiles(resolve(packageRoot, "src"));
    const offenders: Array<string> = [];
    for (const file of files) {
      const text = await readFile(file, "utf8");
      if (/<style[\s>]/.test(text)) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });

  // Poodle must be *declared* as a published version, never as a path into a
  // checkout beside this one. A package that ships a path dependency is
  // uninstallable for everyone who is not the author.
  //
  // This has been wrong twice, both times by inspecting the wrong thing.
  // First it realpath'd `../poodle/packages/svelte/components` to compare
  // against, which named a path outside the repository and so passed only
  // where Poodle sat as a sibling -- the first CI run failed here with ENOENT,
  // on the very test meant to forbid depending on sibling source. Then it
  // asserted the install resolved under `node_modules`, which is false the
  // moment anyone runs the sanctioned `effigy deps link bun ../poodle`.
  //
  // Both mistook the developer's node_modules for the published contract. The
  // manifest is the contract: `effigy deps link` leaves it byte-for-byte
  // unchanged by design, so linking Poodle to work against an unreleased
  // version is invisible here, exactly as it should be.
  it("declares Poodle by published version, not by path", () => {
    const pathProtocol = /^(file|link|portal|workspace):/;
    const declarations = [
      [
        "workspace dependency",
        // A devDependency at the root: the packages take Poodle as an optional
        // peer, and the root installs it to build and test against.
        rootManifest.dependencies?.[POODLE] ?? rootManifest.devDependencies?.[POODLE],
      ],
      ["peer", packageManifest.peerDependencies?.[POODLE]],
    ] as const;

    for (const [kind, spec] of declarations) {
      expect(spec, `${POODLE} is not declared as a ${kind}`).toBeDefined();
      expect(
        pathProtocol.test(spec as string),
        `${POODLE} ${kind} is a path reference: ${spec}`,
      ).toBe(false);
    }
  });

  // Contract 012, ruling 2026-09-27: the adapter peers on a Poodle range, but
  // Longhorn's own dev install stays pinned to one exact release -- the range
  // floor. A root pin that drifts off the floor would test a release the
  // published declaration does not require and quietly retire the floor end
  // of the proof matrix.
  it("pins the workspace dev install to the Poodle peer floor", () => {
    const floor = /^>=(\d+\.\d+\.\d+) </.exec(
      packageManifest.peerDependencies?.[POODLE] as string,
    )?.[1];
    expect(floor, "Poodle peer is not the `>=x.y.z <N` shape").toBeDefined();
    const pin = rootManifest.dependencies?.[POODLE] ?? rootManifest.devDependencies?.[POODLE];
    expect(pin).toBe(floor);
  });
});
