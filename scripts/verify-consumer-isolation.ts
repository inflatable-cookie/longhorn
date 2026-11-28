import { requireValue } from "./proof-support.ts";
// Fails when Longhorn code gains direct knowledge of another repository.
//
// The structural checks cover projects/ and /Volumes/ checkout paths, joins
// from known root variables, and *_REPO environment overrides. Other ways of
// constructing paths need separate review; this is not a full code parser.
//
// Consumer *names* are deliberately not checked. A test graph shaped like a
// real application, or an example named for the topology it exercises, is
// vocabulary. What is not allowed is a path, because a proof that reads a
// second repository can only be green when both repositories are
// simultaneously in one particular state.
//
// No consumer is named here, so a consumer arriving or leaving never requires
// editing this file — which is the failure the previous arrangement had, where
// a hardcoded inventory was edited because one consumer had been renamed.
//
// Twenty-three verifiers violating this were deleted on 2026-08-10, along with
// the twenty-one frozen receipts they asserted against.

import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

const defaultRepoRoot = resolve(import.meta.dir, "..");

const ALLOWED_EXTERNAL_FIXTURES = new Set([
  "scripts/verify-agent-tool-dispatch-source-consumer.ts",
]);

/**
 * Sibling repositories Longhorn depends on, rather than applications that
 * depend on Longhorn. Poodle is projected into by the binding tier, so the
 * artifact proofs legitimately read it.
 *
 * Adding an entry should be argued for. The value of a short list is that
 * growing it is visible in review.
 */
const DEPENDENCIES = new Set(["poodle", "poodle-specs"]);

/** This repository, which is not a sibling of itself. */
const SELF = "longhorn";

const SKIPPED = new Set([
  "node_modules",
  ".git",
  "target",
  "dist",
  "build",
  ".svelte-kit",
  ".vite",
]);
const SCANNED = ["crates", "packages", "scripts", "examples", "prototypes", "fixtures"];
const EXTENSIONS = new Set([".ts", ".tsx", ".svelte", ".rs", ".json", ".toml", ".sh"]);

type Finding = { file: string; line: number; detail: string; text: string };
export async function verifyConsumerIsolation(repoRoot = defaultRepoRoot) {
  const findings: Array<Finding> = [];

  for (const directory of SCANNED) {
    await scan(join(repoRoot, directory));
  }

  if (findings.length > 0) {
    const lines = findings.map(
      ({ file, line, detail, text }) => `  ${file}:${line} ${detail} — ${text}`,
    );
    throw new Error(
      `Longhorn keeps no code with direct knowledge of another repository.\n\n${lines.join("\n")}\n\n` +
        "A name is vocabulary and is fine; a path is not. If the repository is a\n" +
        "dependency rather than a consumer, add it to DEPENDENCIES in this file.",
    );
  }

  return {
    schema: "longhorn.consumer-isolation.v1",
    outcome: "pass",
    scanned: SCANNED,
    dependencies: [...DEPENDENCIES],
  };

  async function scan(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIPPED.has(entry.name)) {
        continue;
      }
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        await scan(path);
        continue;
      }
      const extension = entry.name.slice(entry.name.lastIndexOf("."));
      if (!EXTENSIONS.has(extension)) {
        continue;
      }
      // this file quotes the patterns it forbids
      if (path === import.meta.path) {
        continue;
      }

      inspect(relative(repoRoot, path), await readFile(path, "utf8"));
    }
  }

  function inspect(file: string, source: string): void {
    if (ALLOWED_EXTERNAL_FIXTURES.has(file)) {
      return;
    }
    record(file, source, /(?:process|Bun)\.env\.([A-Z0-9_]+)_REPO\b/g, (match) =>
      DEPENDENCIES.has(requireValue(match[1], "match[1]").toLowerCase().replaceAll("_", "-"))
        ? null
        : "takes a sibling-repository environment override",
    );

    // Checkouts under projects/ or a volume: classify the checkout name,
    // not the final source-directory segment. Volume scratch is not a checkout.
    record(file, source, /\bprojects\/([a-z0-9-]+)\//g, (match) =>
      match[1] === SELF || DEPENDENCIES.has(requireValue(match[1], "checkout"))
        ? null
        : "hardcodes a path into another checkout",
    );
    record(file, source, /\/Volumes\/[^/\s"'`]+\/([^\s"'`]+)/g, (match) => {
      const segments = requireValue(match[1], "volume path").split("/");
      const root = segments[0];
      if (root === "scratch") {
        return null;
      }
      const checkout = root === "projects" || root === "worktrees" ? segments[1] : root;
      return checkout === SELF || (checkout !== undefined && DEPENDENCIES.has(checkout))
        ? null
        : "hardcodes a path into another checkout";
    });

    record(
      file,
      source,
      /\b(?:resolve|join)\(\s*(?:repoRoot|longhornRoot|repositoryRoot|root)\s*,\s*["'`]\.\.(?:\/|["'`]\s*,\s*["'`])([a-z0-9-]+)/g,
      (match) =>
        DEPENDENCIES.has(requireValue(match[1], "match[1]")) ? null : "resolves a sibling checkout",
    );
  }

  function record(
    file: string,
    source: string,
    pattern: RegExp,
    classify: (match: RegExpExecArray) => string | null,
  ): void {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source)) !== null) {
      const detail = classify(match);
      if (detail === null) {
        continue;
      }
      findings.push({
        file,
        line: source.slice(0, match.index).split("\n").length,
        detail,
        text: match[0].trim(),
      });
    }
  }
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await verifyConsumerIsolation(), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
