import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyConsumerIsolation } from "./verify-consumer-isolation.ts";

test("rejects common sibling path and environment forms and fails on unreadable roots", async () => {
  const root = await mkdtemp(join(tmpdir(), "isolation-"));
  try {
    for (const dir of ["crates", "packages", "scripts", "examples", "prototypes", "fixtures"]) {
      await mkdir(join(root, dir));
    }
    const path = join(root, "scripts", "sample.ts");
    const up = "..";
    const other = "other";
    for (const source of [
      `const x = Bun.env.${"OTHER"}_REPO;`,
      `const x = join(repositoryRoot, "${up}/${other}");`,
      `const x = join(root, "${up}", "${other}");`,
      `const x = "/${"Volumes"}/Work/${"projects"}/${other}/src";`,
    ]) {
      await writeFile(path, source);
      await expect(verifyConsumerIsolation(root)).rejects.toThrow();
    }
    for (const source of [
      'const x = "/Volumes/Work/projects/poodle/src/module.ts";',
      'const x = "/Volumes/Work/projects/longhorn/src/module.ts";',
      'const x = "/Volumes/Stash/scratch/nucleus/run";',
    ]) {
      await writeFile(path, source);
      await expect(verifyConsumerIsolation(root)).resolves.toMatchObject({ outcome: "pass" });
    }
    await rm(path);
    await rm(join(root, "fixtures"), { recursive: true });
    await expect(verifyConsumerIsolation(root)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
