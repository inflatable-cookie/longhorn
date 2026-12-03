import { cargoPackages } from "./cargo-metadata.ts";
// Checks fresh and retained-lock Git consumers at the exact working tree.
// Selected versions are evidence for the named advisories; the whole-workspace
// advisory gate remains `effigy check:advisories`.

import { MSRV } from "./msrv.ts";
import { runSync as run, sha256 } from "./proof-support.ts";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  prepareStagedWorkspace,
  rustExec,
  stagedCargoRunner,
  stagingDirectory,
  taskScratch,
} from "./rust-command.ts";

const SELECTED_VERSIONS = {
  age: "0.13.0",
  "age-core": "0.13.0",
  "crypto-bigint": "0.7.11",
  "curve25519-dalek": "5.1.0",
  "x25519-dalek": "3.0.0",
  "i18n-embed-fl": "0.10.1",
  "proc-macro-error3": "3.1.1",
} as const;
export const VULNERABLE_AGE_VERSION = "0.11.5";
const CONSUMED_CRATES = ["longhorn-config-age", "longhorn-config"] as const;

const repositoryRoot = resolveRepository(import.meta.dir);

function resolveRepository(root: string): string {
  const probe = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: root, encoding: "utf8" });
  if (probe.status !== 0) {
    throw new Error(`no git repository above ${root}`);
  }
  return probe.stdout.trim();
}

export type AttemptResult = {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly output: string;
  readonly error?: string;
};

function attempt(command: ReadonlyArray<string>, cwd: string): AttemptResult {
  const [program, ...args] = command;
  if (!program) {
    throw new Error("expected a command to run");
  }
  const result = spawnSync(program, args, {
    cwd,
    encoding: "utf8",
    env: process.env,
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
  if (result.error) {
    return {
      ok: false,
      exitCode: result.status,
      output,
      error: result.error.message,
    };
  }
  return {
    ok: result.status === 0,
    exitCode: result.status,
    output,
  };
}

/**
 * Verifies that a `--locked` failure happened specifically because Cargo
 * refused to update a stale lockfile, not from an Oxide, Git or network error.
 */
export function assertLockedRefusal(
  result: AttemptResult,
  vulnerableVersion = VULNERABLE_AGE_VERSION,
): void {
  if (result.ok) {
    throw new Error(
      `a stale lock pinning age ${vulnerableVersion} still built --locked against the repaired requirement`,
    );
  }
  if (result.error !== undefined) {
    throw new Error(`stale-lock check failed to launch: ${result.error}`);
  }
  if (!/lock file\b[\s\S]*--locked was passed to prevent this/i.test(result.output)) {
    throw new Error(
      `stale-lock check failed for an unexpected reason (exit ${String(result.exitCode)}):\n${result.output}`,
    );
  }
}

type Snapshot = { root: string; commit: string; kind: "commit" | "snapshot"; stageRoot?: string };

async function snapshotWorkingTree(): Promise<Snapshot> {
  const stageRoot = await stagingDirectory("longhorn-config-age-security-source");
  try {
    const output = run(
      [
        "bash",
        resolve(import.meta.dir, "git-snapshot.sh"),
        join(stageRoot, "source"),
        "Config age security verification snapshot",
      ],
      repositoryRoot,
    ).trim();
    const lines = output.split("\n");
    if (lines.length !== 3 || (lines[0] !== "commit" && lines[0] !== "snapshot")) {
      throw new Error(`unexpected git-snapshot output:\n${output}`);
    }
    const [kind, root, commit] = lines;
    if (!root || !commit) {
      throw new Error(`incomplete git-snapshot output:\n${output}`);
    }
    return { root, commit, kind, stageRoot };
  } catch (error) {
    await rm(stageRoot, { recursive: true, force: true });
    throw error;
  }
}

function consumerManifest(snapshot: Snapshot): string {
  const url = `file://${snapshot.root}`;
  const dependencies = CONSUMED_CRATES.map(
    (crate) => `${crate} = { git = "${url}", rev = "${snapshot.commit}" }`,
  );
  return `[package]
name = "longhorn-config-age-security-consumer"
version = "0.0.0"
edition = "2024"
rust-version = "${MSRV}"
publish = false

[workspace]

[dependencies]
${dependencies.join("\n")}
`;
}

const CONSUMER_MAIN = `use longhorn_config::Sha256Digest;
use longhorn_config_age::{AgeIdentity, AGE_V1_FORMAT_ID};

fn main() {
    let identity = AgeIdentity::generate();
    let recipient = identity.recipient().as_string();
    let digest = Sha256Digest::from_bytes(recipient.as_bytes());
    println!(
        "consumer-safe format={AGE_V1_FORMAT_ID} recipient-bytes={} digest={}",
        recipient.len(),
        digest.as_str().len()
    );
}
`;

function assertUnlockedResolution(metadata: unknown, snapshot: Snapshot): void {
  const packages = cargoPackages(metadata);
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));

  const longhorn = packages.filter(
    (pkg) =>
      pkg.name.startsWith("longhorn-") && pkg.name !== "longhorn-config-age-security-consumer",
  );
  if (longhorn.length < CONSUMED_CRATES.length + 1) {
    throw new Error(
      `expected at least ${CONSUMED_CRATES.length + 1} Longhorn packages (consumers plus transitive core), got ${longhorn.length}`,
    );
  }
  for (const pkg of longhorn) {
    if (
      pkg.source === null ||
      !(pkg.source.startsWith("git+file://") && pkg.source.endsWith(`#${snapshot.commit}`))
    ) {
      throw new Error(
        `${pkg.name} did not resolve from git at the exact snapshot commit: ${pkg.source}`,
      );
    }
  }

  for (const [name, version] of Object.entries(SELECTED_VERSIONS)) {
    const matches = packages.filter((pkg) => pkg.name === name);
    if (matches.length !== 1 || matches[0]?.version !== version) {
      throw new Error(
        `${name} must resolve exactly ${version}: ${matches.map((pkg) => pkg.version).join(", ") || "absent"}`,
      );
    }
  }
  for (const obsolete of ["proc-macro-error", "proc-macro-error2"]) {
    if (byName.has(obsolete)) {
      throw new Error(`obsolete ${obsolete} still resolves`);
    }
  }
}

async function stageConsumer(label: string, snapshot: Snapshot): Promise<string> {
  const directory = await stagingDirectory(`longhorn-config-age-security-${label}`);
  await prepareStagedWorkspace(directory);
  await writeFile(join(directory, "Cargo.toml"), consumerManifest(snapshot));
  const sourceDirectory = join(directory, "src");
  await mkdir(sourceDirectory);
  await writeFile(join(sourceDirectory, "main.rs"), CONSUMER_MAIN);
  return directory;
}

export type SecurityReceipt = {
  readonly schema: "longhorn.config-age-security-receipt.v1";
  readonly outcome: "pass";
  readonly sources: {
    readonly repository: string;
    readonly snapshot: Snapshot["kind"];
    readonly commit: string;
  };
  readonly resolution: {
    readonly selectedVersions: Readonly<Record<string, string>>;
    readonly advisoryEvidence: ReadonlyArray<string>;
    readonly gitSourceAtExactCommit: boolean;
    readonly unlockedLockfileSha256: string;
  };
  readonly staleLockProbe: {
    readonly pinnedAge: string;
    readonly lockedBuildRefused: boolean;
    readonly relockResolvedClean: boolean;
  };
  readonly consumerRustVersion: string;
  readonly stagedTemporaryRemoved: boolean;
};

export type ReceiptSummary = Omit<SecurityReceipt, "stagedTemporaryRemoved">;

/** Removes each staged workspace directory and reports whether all are absent afterward. */
export async function removeStagedDirectories(
  paths: ReadonlyArray<string | undefined>,
  remove: (path: string) => Promise<void> = (path) => rm(path, { recursive: true, force: true }),
): Promise<boolean> {
  const targets = paths.filter((path): path is string => path !== undefined);
  for (const path of targets) {
    await remove(path);
  }
  return targets.every((path) => !existsSync(path));
}

/**
 * Runs a proof step, removes its staged directories in `finally`, and derives
 * `stagedTemporaryRemoved` from the completed cleanup before emitting the receipt.
 */
export async function runWithStagedCleanup(
  execute: () => Promise<ReceiptSummary>,
  cleanupPaths: () => ReadonlyArray<string | undefined>,
  dispose: () => Promise<void> = async () => {},
): Promise<SecurityReceipt> {
  let summary: ReceiptSummary | undefined;
  let stagedTemporaryRemoved: boolean;
  try {
    summary = await execute();
  } finally {
    stagedTemporaryRemoved = await removeStagedDirectories(cleanupPaths());
    await dispose();
  }
  if (summary === undefined) {
    throw new Error("config-age security proof completed without a receipt");
  }
  return {
    ...summary,
    stagedTemporaryRemoved,
  };
}

async function main(): Promise<void> {
  let snapshot: Snapshot | undefined;
  let buildScratch: Awaited<ReturnType<typeof taskScratch>> | undefined;
  let consumerUnlocked: string | undefined;
  let consumerStale: string | undefined;

  const receipt = await runWithStagedCleanup(
    async () => {
      const currentSnapshot = await snapshotWorkingTree();
      snapshot = currentSnapshot;
      buildScratch = await taskScratch("config-age-security-consumer");

      consumerUnlocked = await stageConsumer("unlocked", currentSnapshot);
      consumerStale = await stageConsumer("stale", currentSnapshot);
      const retainedLock = await readFile(
        resolve(repositoryRoot, "fixtures/config-age-consumer/Cargo.lock"),
        "utf8",
      );
      await writeFile(
        join(consumerStale, "Cargo.lock"),
        retainedLock.replaceAll("file:///LONGHORN_OLD_SOURCE", `file://${currentSnapshot.root}`),
      );

      const unlockedStaged = await stagedCargoRunner(consumerUnlocked, {
        target: buildScratch.root,
        toolchain: MSRV,
      });
      const staleStaged = await stagedCargoRunner(consumerStale, {
        target: buildScratch.root,
        toolchain: MSRV,
      });

      // 1. Unlocked compatible resolution: the consumer's own fresh lockfile.
      run(
        rustExec(["cargo", "generate-lockfile"], {
          manifestPath: join(consumerUnlocked, "Cargo.toml"),
        }),
        consumerUnlocked,
      );
      const metadata: unknown = JSON.parse(
        run(
          rustExec(["cargo", "metadata", "--locked", "--format-version", "1"], {
            manifestPath: join(consumerUnlocked, "Cargo.toml"),
          }),
          consumerUnlocked,
        ),
      );
      assertUnlockedResolution(metadata, currentSnapshot);

      // 2. The unlocked consumer compiles --locked against that resolution, with
      //    private final Cargo outputs on external build scratch.
      run(unlockedStaged(["cargo", "check", "--locked", "--quiet"]), consumerUnlocked);

      // 3. A retained 0.11.5 lock is refused under --locked after repointing
      //    at the repaired tree; re-locking lands clean.
      const staleLock = await readFile(join(consumerStale, "Cargo.lock"), "utf8");
      if (!staleLock.includes(`name = "age"\nversion = "${VULNERABLE_AGE_VERSION}"`)) {
        throw new Error(
          `the stale lock did not pin age ${VULNERABLE_AGE_VERSION}; fixture scenario is broken`,
        );
      }
      const lockedRefusal = attempt(
        rustExec(["cargo", "check", "--locked", "--quiet"], {
          manifestPath: join(consumerStale, "Cargo.toml"),
        }),
        consumerStale,
      );
      assertLockedRefusal(lockedRefusal, VULNERABLE_AGE_VERSION);

      run(
        rustExec(["cargo", "update", "-p", "longhorn-config-age"], {
          manifestPath: join(consumerStale, "Cargo.toml"),
        }),
        consumerStale,
      );
      const relockedMetadata: unknown = JSON.parse(
        run(
          rustExec(["cargo", "metadata", "--locked", "--format-version", "1"], {
            manifestPath: join(consumerStale, "Cargo.toml"),
          }),
          consumerStale,
        ),
      );
      assertUnlockedResolution(relockedMetadata, currentSnapshot);
      run(staleStaged(["cargo", "check", "--locked", "--quiet"]), consumerStale);

      const lockSha256 = sha256(await readFile(join(consumerUnlocked, "Cargo.lock")));
      return {
        schema: "longhorn.config-age-security-receipt.v1",
        outcome: "pass",
        sources: {
          repository: repositoryRoot,
          snapshot: currentSnapshot.kind,
          commit: currentSnapshot.commit,
        },
        resolution: {
          selectedVersions: SELECTED_VERSIONS,
          advisoryEvidence: [
            `RUSTSEC-2026-0387: crypto-bigint ${SELECTED_VERSIONS["crypto-bigint"]}`,
            `RUSTSEC-2026-0620: curve25519-dalek ${SELECTED_VERSIONS["curve25519-dalek"]}`,
            "RUSTSEC-2024-0370: proc-macro-error absent",
          ],
          gitSourceAtExactCommit: true,
          unlockedLockfileSha256: lockSha256,
        },
        staleLockProbe: {
          pinnedAge: VULNERABLE_AGE_VERSION,
          lockedBuildRefused: true,
          relockResolvedClean: true,
        },
        consumerRustVersion: MSRV,
      };
    },
    () => [consumerUnlocked, consumerStale, snapshot?.stageRoot],
    async () => {
      if (buildScratch !== undefined) {
        await buildScratch.dispose();
      }
    },
  );

  console.log(JSON.stringify(receipt, null, 2));
}

if (import.meta.main) {
  await main();
}
