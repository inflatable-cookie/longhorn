import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { workspaceDependencies } from "./workspace-dependencies.ts";

// The artifact proofs build staged Cargo workspaces offline, from the root
// Cargo.lock they copy in. A dependency pin a proof writes by hand can name a
// version the lock never resolved: `base64 = "0.22.1"` outlived #223's move to
// 0.23, and a cold CARGO_HOME failed `--offline` on it in ci:rehearse. These
// checks keep every staged pin on the root manifest and on the root lock.

const repositoryRoot = resolve(import.meta.dir, "..");

// Every name a staged proof takes from the helper.
const STAGED_NAMES = ["base64", "proptest", "serde", "serde_json", "tauri", "ts-rs"];

test("the staged base64 pin is the root manifest's line", async () => {
  const root = await readFile(join(repositoryRoot, "Cargo.toml"), "utf8");
  const rootLine = /^base64 = "[^"]+"$/m.exec(root)?.[0] ?? "";
  expect(rootLine).not.toBe("");
  expect(workspaceDependencies(["base64"])).toBe(rootLine);
});

test("no proof script writes a dependency pin by hand", async () => {
  // A bare `name = "x.y"` or `name = "x.y.z"` line in a generated manifest is a
  // hand-written pin. The dotted form excludes `resolver = "2"` and
  // `edition = "2024"`; `version` and `rust-version` are package metadata.
  const pin = /^\s*([A-Za-z0-9_-]+) = "[=^~]?\d+\.\d+(?:\.\d+)?"\s*$/gm;
  const found: Array<string> = [];
  const entries = await readdir(import.meta.dir, { recursive: true });
  for (const path of entries) {
    if (!path.endsWith(".ts") || path.endsWith(".test.ts")) {
      continue;
    }
    const source = await readFile(join(import.meta.dir, path), "utf8");
    for (const match of source.matchAll(pin)) {
      if (match[1] !== "version" && match[1] !== "rust-version") {
        found.push(`${path}: ${match[0].trim()}`);
      }
    }
  }
  expect(found).toEqual([]);
});

test("every staged pin is satisfied by the root Cargo.lock", async () => {
  const lock = await readFile(join(repositoryRoot, "Cargo.lock"), "utf8");
  const locked = new Map<string, Array<string>>();
  for (const match of lock.matchAll(/name = "([^"]+)"\nversion = "([^"]+)"/g)) {
    const [, name, version] = match;
    locked.set(name ?? "", [...(locked.get(name ?? "") ?? []), version ?? ""]);
  }

  const unsatisfied: Array<string> = [];
  for (const name of STAGED_NAMES) {
    const line = workspaceDependencies([name]);
    const requirement = /^[\w-]+ = (?:"([^"]+)"|\{.*?version = "([^"]+)")/.exec(line);
    const req = requirement?.[1] ?? requirement?.[2];
    if (!req) {
      unsatisfied.push(`${name}: no version requirement in "${line}"`);
      continue;
    }
    const versions = locked.get(name) ?? [];
    if (!versions.some((version) => satisfiesCaret(req, version))) {
      unsatisfied.push(`${name} ${req}: Cargo.lock has ${versions.join(", ") || "no entry"}`);
    }
  }
  expect(unsatisfied).toEqual([]);
});

// Cargo's default caret rule for a bare requirement like "0.23.1" or "1":
// the locked version must be at least the requirement and share its leftmost
// non-zero component.
function satisfiesCaret(requirement: string, version: string): boolean {
  const want = semver(requirement);
  const have = semver(version);
  if (requirement.startsWith("=")) {
    return compare(have, want) === 0;
  }
  if (compare(have, want) < 0) {
    return false;
  }
  if (want[0] > 0) {
    return have[0] === want[0];
  }
  if (want[1] > 0) {
    return have[0] === 0 && have[1] === want[1];
  }
  return have[0] === 0 && have[1] === 0 && have[2] === want[2];
}

function semver(text: string): [number, number, number] {
  const [core = "0"] = text.replace(/^[=^~]/, "").split(/[-+]/, 1);
  const [major = 0, minor = 0, patch = 0] = core.split(".").map(Number);
  return [major, minor, patch];
}

function compare(left: [number, number, number], right: [number, number, number]): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}
