import { afterEach, describe, expect, test } from "bun:test";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  libraryArchives,
  prepareStagedWorkspace,
  privateCargoCommand,
  rustCommand,
  rustExec,
  scratchRefusal,
  stagedCargoRunner,
  taskScratch,
} from "./rust-command.ts";
import type { BootVolume } from "./rust-command.ts";

const helper = fileURLToPath(new URL("./rust-command.sh", import.meta.url));
const privateHelper = fileURLToPath(new URL("./private-cargo.sh", import.meta.url));
const temporaryDirectories: Array<string> = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

/**
 * Fake tools that record the tool name, every argument and the environment the
 * switch point handed them. No real Cargo or Oxide runs in these tests.
 */
async function sandbox(tools: Array<string>) {
  const root = await mkdtemp(join(tmpdir(), "longhorn-rust-command-"));
  temporaryDirectories.push(root);
  const bin = join(root, "bin");
  await mkdir(bin);
  const capture = join(root, "invocation");

  for (const tool of tools) {
    const path = join(bin, tool);
    await writeFile(
      path,
      `#!/bin/sh
{
  printf 'tool=%s\\n' "${tool}"
  for argument in "$@"; do printf 'arg=%s\\n' "$argument"; done
  printf 'env=RUSTUP_TOOLCHAIN=%s\\n' "\${RUSTUP_TOOLCHAIN-<unset>}"
  printf 'env=CARGO_TARGET_DIR=%s\\n' "\${CARGO_TARGET_DIR-<unset>}"
  printf 'env=CARGO_BUILD_BUILD_DIR=%s\\n' "\${CARGO_BUILD_BUILD_DIR-<unset>}"
} > "$RUST_COMMAND_CAPTURE"
exit "\${FAKE_TOOL_EXIT:-0}"
`,
    );
    await chmod(path, 0o755);
  }

  return { bin, capture };
}

/**
 * Fake Oxide that records its own environment and then runs the tool after
 * `--`, plus a fake Cargo for that tool. This is how the placement rule is
 * exercised end to end: the outer lease and the inner Cargo each report the
 * Cargo output variables they saw.
 */
async function passthroughSandbox() {
  const root = await mkdtemp(join(tmpdir(), "longhorn-rust-exec-"));
  temporaryDirectories.push(root);
  const bin = join(root, "bin");
  await mkdir(bin);
  const outer = join(root, "outer");
  const inner = join(root, "inner");

  await writeFile(
    join(bin, "oxide"),
    "#!/usr/bin/env bash\n" +
      "{\n" +
      "  printf 'tool=oxide\\n'\n" +
      '  for argument in "$@"; do printf \'arg=%s\\n\' "$argument"; done\n' +
      "  printf 'env=CARGO_TARGET_DIR=%s\\n' \"${CARGO_TARGET_DIR-<unset>}\"\n" +
      "  printf 'env=CARGO_BUILD_BUILD_DIR=%s\\n' \"${CARGO_BUILD_BUILD_DIR-<unset>}\"\n" +
      '} > "$RUST_COMMAND_CAPTURE"\n' +
      "while (($#)); do\n" +
      '  if [[ "$1" == "--" ]]; then shift; break; fi\n' +
      "  shift\n" +
      "done\n" +
      'exec "$@"\n',
  );
  await writeFile(
    join(bin, "cargo"),
    "#!/bin/sh\n" +
      "{\n" +
      "  printf 'tool=cargo\\n'\n" +
      '  for argument in "$@"; do printf \'arg=%s\\n\' "$argument"; done\n' +
      "  printf 'env=CARGO_TARGET_DIR=%s\\n' \"${CARGO_TARGET_DIR-<unset>}\"\n" +
      "  printf 'env=CARGO_BUILD_BUILD_DIR=%s\\n' \"${CARGO_BUILD_BUILD_DIR-<unset>}\"\n" +
      '} > "$RUST_COMMAND_INNER_CAPTURE"\n',
  );
  await chmod(join(bin, "oxide"), 0o755);
  await chmod(join(bin, "cargo"), 0o755);
  return { bin, outer, inner };
}

type Invocation = {
  exitCode: number;
  stdout: string;
  stderr: string;
  run: string;
};

async function invoke(
  bin: string,
  capture: string,
  arguments_: ReadonlyArray<string>,
  environment: Record<string, string> = {},
): Promise<Invocation> {
  const proc = Bun.spawn(["/bin/bash", helper, ...arguments_], {
    env: {
      PATH: `${bin}:/bin`,
      HOME: process.env.HOME ?? "/tmp",
      RUST_COMMAND_CAPTURE: capture,
      GITHUB_ACTIONS: "",
      EFFIGY_OXIDE_ESCAPE: "",
      ...environment,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const run = await readFile(capture, "utf8").catch(() => "");
  return { exitCode, stdout, stderr, run };
}

const CLIPPY = ["clippy", "--workspace", "--", "-D", "warnings"];
const EXEC_TOOL = ["cargo", "run", "-p", "longhorn-bindings", "--", "bridge", "check"];

test("workspace and unsafe crates retain the Clippy marker and pedantic gates", async () => {
  for (const manifest of [
    "Cargo.toml",
    "crates/longhorn-pty/Cargo.toml",
    "crates/longhorn-tauri-agent-control/Cargo.toml",
  ]) {
    const text = await readFile(join(import.meta.dir, "..", manifest), "utf8");
    const section =
      text
        .split(manifest === "Cargo.toml" ? "[workspace.lints.clippy]" : "[lints.clippy]")[1]
        ?.split("\n[")[0] ?? "";
    for (const lint of ["dbg_macro", "todo", "unimplemented", "explicit_into_iter_loop"]) {
      expect(section).toContain(`${lint} = "deny"`);
    }
  }
});

describe("Rust command routing", () => {
  test("uses Oxide locally and preserves arguments", async () => {
    const { bin, capture } = await sandbox(["oxide", "cargo"]);
    const result = await invoke(bin, capture, CLIPPY);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("rust runner: oxide clippy --workspace -- -D warnings");
    expect(result.run).toContain(
      "tool=oxide\narg=clippy\narg=--workspace\narg=--\narg=-D\narg=warnings\n",
    );
  });

  test("uses Cargo on GitHub Actions even without Oxide", async () => {
    const { bin, capture } = await sandbox(["cargo"]);
    const result = await invoke(bin, capture, CLIPPY, { GITHUB_ACTIONS: "true" });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("rust runner: cargo clippy --workspace -- -D warnings");
    expect(result.run).toContain(
      "tool=cargo\narg=clippy\narg=--workspace\narg=--\narg=-D\narg=warnings\n",
    );
  });

  test("the explicit escape runs Cargo locally without Oxide", async () => {
    const { bin, capture } = await sandbox(["cargo"]);
    const result = await invoke(bin, capture, CLIPPY, { EFFIGY_OXIDE_ESCAPE: "cargo" });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("rust runner: cargo clippy --workspace -- -D warnings");
    expect(result.run).toContain("tool=cargo\narg=clippy\n");
  });

  test("refuses an unsupported escape value instead of ignoring it", async () => {
    const { bin, capture } = await sandbox(["oxide", "cargo"]);
    for (const value of ["oxide", "true", "Cargo", "1"]) {
      const result = await invoke(bin, capture, CLIPPY, { EFFIGY_OXIDE_ESCAPE: value });
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain(`EFFIGY_OXIDE_ESCAPE=${value} is unsupported`);
      expect(result.run).toBe("");
    }
  });

  test("fails locally without Oxide and names the escape", async () => {
    const { bin, capture } = await sandbox([]);
    const result = await invoke(bin, capture, CLIPPY);

    expect(result.exitCode).toBe(127);
    expect(result.stderr).toContain("oxide is required");
    expect(result.stderr).toContain("EFFIGY_OXIDE_ESCAPE=cargo");
    expect(result.stderr).not.toContain("lint:rust:cargo");
  });

  test("rejects an empty Cargo command", async () => {
    const { bin, capture } = await sandbox(["oxide", "cargo"]);
    const result = await invoke(bin, capture, []);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("usage: rust-command.sh");
  });

  test("propagates the runner's exit code", async () => {
    const { bin, capture } = await sandbox(["oxide", "cargo"]);
    const result = await invoke(bin, capture, CLIPPY, { FAKE_TOOL_EXIT: "7" });

    expect(result.exitCode).toBe(7);
  });

  test("invokes scripts/rust-command.sh directly so the executable bit cannot regress", async () => {
    const { bin, capture } = await sandbox(["oxide", "cargo"]);
    const proc = Bun.spawn([helper, ...CLIPPY], {
      env: {
        PATH: `${bin}:/bin`,
        HOME: process.env.HOME ?? "/tmp",
        RUST_COMMAND_CAPTURE: capture,
        GITHUB_ACTIONS: "",
        EFFIGY_OXIDE_ESCAPE: "",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    const run = await readFile(capture, "utf8").catch(() => "");

    expect(exitCode).toBe(0);
    expect(stderr).toContain("rust runner: oxide clippy --workspace -- -D warnings");
    expect(run).toContain("tool=oxide\narg=clippy\narg=--workspace\n");
  });
});

describe("Rust exec routing", () => {
  test("leases one workspace through Oxide exec locally and keeps the tool argv", async () => {
    const { bin, capture } = await sandbox(["oxide", "cargo"]);
    const result = await invoke(bin, capture, [
      "exec",
      "--manifest-path",
      "/scratch/staged/Cargo.toml",
      "--profile",
      "release",
      "--",
      ...EXEC_TOOL,
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      "rust runner: oxide exec --manifest-path /scratch/staged/Cargo.toml --profile release -- cargo run -p longhorn-bindings -- bridge check",
    );
    expect(result.run).toContain(
      [
        "tool=oxide",
        "arg=exec",
        "arg=--manifest-path",
        "arg=/scratch/staged/Cargo.toml",
        "arg=--profile",
        "arg=release",
        "arg=--",
        ...EXEC_TOOL.map((argument) => `arg=${argument}`),
        "",
      ].join("\n"),
    );
  });

  test("omits Oxide's options it was not given", async () => {
    const { bin, capture } = await sandbox(["oxide", "cargo"]);
    const result = await invoke(bin, capture, ["exec", "--", ...EXEC_TOOL]);

    expect(result.exitCode).toBe(0);
    expect(result.run.startsWith("tool=oxide\narg=exec\narg=--\narg=cargo\n")).toBe(true);
    expect(result.run).not.toContain("--manifest-path");
    expect(result.run).not.toContain("--profile");
  });

  test("keeps the private output directories inside the lease, not on it", async () => {
    // Oxide replaces a `CARGO_TARGET_DIR` inherited on the outer exec call with
    // `<workspace>/target`. The private directory therefore has to be set by the
    // tool the lease runs.
    const { bin, outer, inner } = await passthroughSandbox();
    const result = await invoke(
      bin,
      outer,
      [
        "exec",
        "--manifest-path",
        "/scratch/staged/Cargo.toml",
        "--",
        "bash",
        privateHelper,
        "--target",
        "/scratch/final",
        "--",
        "cargo",
        "run",
        "--locked",
      ],
      { RUST_COMMAND_INNER_CAPTURE: inner },
    );

    expect(result.exitCode).toBe(0);
    // The lease itself carries no Cargo output override.
    expect(result.run).toContain("tool=oxide");
    expect(result.run).toContain("env=CARGO_TARGET_DIR=<unset>");
    expect(result.run).toContain("env=CARGO_BUILD_BUILD_DIR=<unset>");
    // The tool's Cargo child does, and leaves the lease's build directory alone.
    const innerRun = await readFile(inner, "utf8");
    expect(innerRun).toContain("env=CARGO_TARGET_DIR=/scratch/final");
    expect(innerRun).toContain("env=CARGO_BUILD_BUILD_DIR=<unset>");
  });

  test("pins the toolchain before the lease and hands it to the tool", async () => {
    const { bin, capture } = await sandbox(["oxide", "cargo"]);
    const result = await invoke(
      bin,
      capture,
      ["exec", "--manifest-path", "/scratch/staged/Cargo.toml", "--", ...EXEC_TOOL],
      { RUSTUP_TOOLCHAIN: "1.95.0" },
    );

    expect(result.exitCode).toBe(0);
    expect(result.run).toContain("env=RUSTUP_TOOLCHAIN=1.95.0");
    expect(result.run).toContain(
      "arg=--manifest-path\narg=/scratch/staged/Cargo.toml\narg=--\narg=cargo\n",
    );
  });

  test("runs the tool directly on GitHub Actions", async () => {
    const { bin, capture } = await sandbox(["oxide", "cargo"]);
    const result = await invoke(
      bin,
      capture,
      [
        "exec",
        "--manifest-path",
        "/scratch/staged/Cargo.toml",
        "--profile",
        "release",
        "--",
        ...EXEC_TOOL,
      ],
      { GITHUB_ACTIONS: "true" },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("rust runner: cargo exec");
    expect(result.run).toContain(
      [`tool=cargo`, ...EXEC_TOOL.slice(1).map((argument) => `arg=${argument}`), ""].join("\n"),
    );
  });

  test("runs the tool directly under the explicit escape", async () => {
    const { bin, capture } = await sandbox(["cargo"]);
    const result = await invoke(
      bin,
      capture,
      ["exec", "--manifest-path", "/scratch/staged/Cargo.toml", "--", ...EXEC_TOOL],
      { EFFIGY_OXIDE_ESCAPE: "cargo" },
    );

    expect(result.exitCode).toBe(0);
    expect(result.run).toContain(
      [`tool=cargo`, ...EXEC_TOOL.slice(1).map((argument) => `arg=${argument}`), ""].join("\n"),
    );
  });

  test("refuses an unsupported profile and a missing tool", async () => {
    const { bin, capture } = await sandbox(["oxide", "cargo"]);
    const badProfile = await invoke(bin, capture, [
      "exec",
      "--profile",
      "fast",
      "--",
      ...EXEC_TOOL,
    ]);
    expect(badProfile.exitCode).toBe(2);
    expect(badProfile.stderr).toContain("--profile fast is not quick, debug or release");

    const noTool = await invoke(bin, capture, ["exec", "--manifest-path", "/x/Cargo.toml", "--"]);
    expect(noTool.exitCode).toBe(2);
    expect(noTool.stderr).toContain("usage: rust-command.sh");

    const stray = await invoke(bin, capture, ["exec", "cargo", "run"]);
    expect(stray.exitCode).toBe(2);
    expect(stray.stderr).toContain("unexpected argument cargo before --");
    expect(await readFile(capture, "utf8").catch(() => "")).toBe("");
  });
});

async function invokePrivate(
  bin: string,
  capture: string,
  arguments_: ReadonlyArray<string>,
): Promise<Invocation> {
  const proc = Bun.spawn(["/bin/bash", privateHelper, ...arguments_], {
    env: {
      PATH: `${bin}:/bin`,
      HOME: process.env.HOME ?? "/tmp",
      RUST_COMMAND_CAPTURE: capture,
      CARGO_BUILD_BUILD_DIR: "/pool/slot/build",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const run = await readFile(capture, "utf8").catch(() => "");
  return { exitCode, stdout, stderr, run };
}

describe("Private Cargo outputs", () => {
  test("moves final outputs and leaves the pooled build directory alone", async () => {
    const { bin, capture } = await sandbox(["cargo"]);
    const result = await invokePrivate(bin, capture, [
      "--target",
      "/scratch/final",
      "--",
      "run",
      "-p",
      "longhorn-bindings",
      "--offline",
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.run).toContain(
      "tool=cargo\narg=run\narg=-p\narg=longhorn-bindings\narg=--offline\n",
    );
    expect(result.run).toContain("env=CARGO_TARGET_DIR=/scratch/final");
    expect(result.run).toContain("env=CARGO_BUILD_BUILD_DIR=/pool/slot/build");
  });

  test("no longer pins the build directory, so the retired flag is refused", async () => {
    const { bin, capture } = await sandbox(["cargo"]);
    const result = await invokePrivate(bin, capture, [
      "--target",
      "/scratch/scan",
      "--build-dir",
      "--",
      "build",
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("unexpected argument --build-dir before --");
    expect(await readFile(capture, "utf8").catch(() => "")).toBe("");
  });

  test("accepts the command with or without its leading cargo", async () => {
    const { bin, capture } = await sandbox(["cargo"]);
    const withTool = await invokePrivate(bin, capture, [
      "--target",
      "/scratch/final",
      "--",
      "cargo",
      "check",
      "--locked",
    ]);
    expect(withTool.exitCode).toBe(0);
    expect(withTool.run).toContain("tool=cargo\narg=check\narg=--locked\n");

    const withoutTool = await invokePrivate(bin, capture, [
      "--target",
      "/scratch/final",
      "--",
      "check",
      "--locked",
    ]);
    expect(withoutTool.exitCode).toBe(0);
    expect(withoutTool.run).toContain("tool=cargo\narg=check\narg=--locked\n");
  });

  test("refuses a call without a target or a command", async () => {
    const { bin, capture } = await sandbox(["cargo"]);
    const noTarget = await invokePrivate(bin, capture, ["--", "run"]);
    expect(noTarget.exitCode).toBe(2);
    expect(noTarget.stderr).toContain("usage: private-cargo.sh");

    const noCommand = await invokePrivate(bin, capture, ["--target", "/scratch/final", "--"]);
    expect(noCommand.exitCode).toBe(2);

    const stray = await invokePrivate(bin, capture, ["/scratch/final", "run"]);
    expect(stray.exitCode).toBe(2);
    expect(stray.stderr).toContain("unexpected argument /scratch/final before --");
    expect(await readFile(capture, "utf8").catch(() => "")).toBe("");
  });
});

describe("Switch point argv", () => {
  test("rustCommand feeds the Cargo form", () => {
    expect(rustCommand(["clippy", "--workspace"])).toEqual([
      "bash",
      helper,
      "clippy",
      "--workspace",
    ]);
    expect(rustCommand(["check"], "1.95.0")).toEqual([
      "env",
      "RUSTUP_TOOLCHAIN=1.95.0",
      "bash",
      helper,
      "check",
    ]);
  });

  test("rustExec feeds the exec form", () => {
    expect(
      rustExec(["cargo", "run", "--locked"], {
        manifestPath: "/scratch/staged/Cargo.toml",
        profile: "release",
      }),
    ).toEqual([
      "bash",
      helper,
      "exec",
      "--manifest-path",
      "/scratch/staged/Cargo.toml",
      "--profile",
      "release",
      "--",
      "cargo",
      "run",
      "--locked",
    ]);
    expect(
      rustExec(["cargo", "check"], {
        manifestPath: "/scratch/staged/Cargo.toml",
        toolchain: "1.95.0",
      }),
    ).toEqual([
      "env",
      "RUSTUP_TOOLCHAIN=1.95.0",
      "bash",
      helper,
      "exec",
      "--manifest-path",
      "/scratch/staged/Cargo.toml",
      "--",
      "cargo",
      "check",
    ]);
    expect(rustExec(["cargo", "check"], { manifestPath: "/x/Cargo.toml" })).not.toContain(
      "--profile",
    );
  });

  test("privateCargoCommand feeds the private output helper", () => {
    expect(privateCargoCommand("/scratch/final", ["cargo", "run"])).toEqual([
      "bash",
      privateHelper,
      "--target",
      "/scratch/final",
      "--",
      "cargo",
      "run",
    ]);
  });
});

const lib = (name: string) => ({ name, kind: ["lib"] });

const message = (reason: string, target: Record<string, unknown>, filenames: Array<string> = []) =>
  JSON.stringify({ reason, target, filenames });

describe("Library archive paths from Cargo's JSON", () => {
  test("reports the rlib Cargo built for the named package, wherever Cargo put it", () => {
    const output = [
      "Compiling longhorn-agent-tool-dispatch v0.1.0",
      message("compiler-artifact", lib("longhorn_agent_tool_dispatch"), [
        "/scratch/final/release/liblonghorn_agent_tool_dispatch.rlib",
        "/scratch/final/release/deps/liblonghorn_agent_tool_dispatch-abc.rmeta",
      ]),
      message("compiler-artifact", lib("serde"), ["/scratch/final/release/libserde.rlib"]),
      message("build-finished", {}),
    ].join("\n");

    expect(libraryArchives(output, "longhorn-agent-tool-dispatch")).toEqual([
      "/scratch/final/release/liblonghorn_agent_tool_dispatch.rlib",
    ]);
  });

  test("ignores a binary target that shares the name, and a crate that was not built", () => {
    const output = [
      message("compiler-artifact", { name: "longhorn_agent_control", kind: ["bin"] }, [
        "/scratch/final/release/longhorn_agent_control",
      ]),
      message("compiler-artifact", lib("longhorn_agent_control_other"), [
        "/scratch/final/release/liblonghorn_agent_control_other.rlib",
      ]),
    ].join("\n");

    expect(libraryArchives(output, "longhorn-agent-control")).toEqual([]);
  });
});

async function stagedWorkspace() {
  const root = await mkdtemp(join(tmpdir(), "longhorn-staged-workspace-"));
  temporaryDirectories.push(root);
  return root;
}

describe("Staged workspace preparation", () => {
  test("creates the real target directory that keeps a lease adoption-free", async () => {
    const workspace = await stagedWorkspace();
    const target = await prepareStagedWorkspace(workspace);

    expect(target).toBe(join(workspace, "target"));
    const info = await stat(target);
    expect(info.isDirectory()).toBe(true);
    expect(info.isSymbolicLink()).toBe(false);
    // The workspace itself carries no Git metadata: the recipe must not need any.
    await expect(stat(join(workspace, ".git"))).rejects.toThrow();
  });

  test("leaves an existing real target directory and its contents alone", async () => {
    const workspace = await stagedWorkspace();
    const target = join(workspace, "target");
    await mkdir(join(target, "debug"), { recursive: true });
    await writeFile(join(target, "keep.txt"), "kept");

    await expect(prepareStagedWorkspace(workspace)).resolves.toBe(target);
    expect(await readFile(join(target, "keep.txt"), "utf8")).toBe("kept");
  });

  test("refuses to replace a symlink and never touches its target", async () => {
    const workspace = await stagedWorkspace();
    const owned = await stagedWorkspace();
    await symlink(owned, join(workspace, "target"));

    await expect(prepareStagedWorkspace(workspace)).rejects.toThrow(
      /exists and is not a real directory; refusing to replace it/,
    );
    expect((await lstat(join(workspace, "target"))).isSymbolicLink()).toBe(true);
    expect((await stat(owned)).isDirectory()).toBe(true);
  });

  test("refuses a non-directory target", async () => {
    const workspace = await stagedWorkspace();
    await writeFile(join(workspace, "target"), "not a directory");

    await expect(prepareStagedWorkspace(workspace)).rejects.toThrow(
      /exists and is not a real directory/,
    );
    expect(await readFile(join(workspace, "target"), "utf8")).toBe("not a directory");
  });

  test("stagedCargoRunner prepares target/ and binds private output, manifest, toolchain and profile", async () => {
    const workspace = await stagedWorkspace();
    const staged = await stagedCargoRunner(workspace, {
      target: "/scratch/final",
      toolchain: "1.97.1",
      profile: "release",
    });

    expect((await stat(join(workspace, "target"))).isDirectory()).toBe(true);
    expect(staged(["cargo", "check", "--offline"])).toEqual([
      "env",
      "RUSTUP_TOOLCHAIN=1.97.1",
      "bash",
      helper,
      "exec",
      "--manifest-path",
      join(workspace, "Cargo.toml"),
      "--profile",
      "release",
      "--",
      "bash",
      privateHelper,
      "--target",
      "/scratch/final",
      "--",
      "cargo",
      "check",
      "--offline",
    ]);

    const plain = await stagedCargoRunner(workspace, { target: "/scratch/final" });
    expect(plain(["cargo", "tree"])).toEqual([
      "bash",
      helper,
      "exec",
      "--manifest-path",
      join(workspace, "Cargo.toml"),
      "--",
      "bash",
      privateHelper,
      "--target",
      "/scratch/final",
      "--",
      "cargo",
      "tree",
    ]);
  });
});

/** The boot volume as this host sees it, and whether this run's TMPDIR is off it. */
const boot: BootVolume = {
  devices: await Promise.all(["/", homedir()].map(async (path) => (await stat(path)).dev)),
  home: await realpath(homedir()),
};
const temporaryIsExternal =
  scratchRefusal({ path: await realpath(tmpdir()), device: (await stat(tmpdir())).dev }, boot) ===
  null;

/** A fresh fixture under this run's temporary directory, removed after its test. */
async function fixtureDirectory(label: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `${label}-`));
  temporaryDirectories.push(root);
  return root;
}

/**
 * A directory holding a fake `oxide`. With `report`, `oxide pool describe --json`
 * prints it; with `null`, that call fails. Every other Oxide call fails too.
 */
async function fakeOxide(report: string | null): Promise<string> {
  const bin = join(await fixtureDirectory("longhorn-fake-oxide"), "bin");
  await mkdir(bin);
  const body = report === null ? "exit 1" : `cat <<'JSON'\n${report}\nJSON\nexit 0`;
  await writeFile(
    join(bin, "oxide"),
    `#!/bin/sh\nif [ "$1" = pool ] && [ "$2" = describe ] && [ "$3" = --json ]; then\n${body}\nfi\nexit 1\n`,
  );
  await chmod(join(bin, "oxide"), 0o755);
  return bin;
}

/** The `oxide pool describe --json` shape, with only the removable pool given. */
function poolReport(removable: Record<string, unknown>): string {
  return JSON.stringify({ schema: "oxide.pool.describe/1", selected: "removable", removable });
}

const assign = (values: Record<string, string | undefined>) => {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
};

/** Sets process environment entries for `body` (undefined deletes), then restores them. */
async function withEnvironment<T>(
  entries: Record<string, string | undefined>,
  body: () => Promise<T>,
): Promise<T> {
  const previous = Object.fromEntries(Object.keys(entries).map((key) => [key, process.env[key]]));

  assign(entries);
  try {
    return await body();
  } finally {
    assign(previous);
  }
}

describe("Scratch refusal rule", () => {
  const bootFacts: BootVolume = { devices: [1], home: "/Users/builder" };

  test("accepts external scratch, judged by volume and not by TMPDIR", () => {
    expect(
      scratchRefusal(
        { path: ["", "Volumes", "Stash", "scratch", "nucleus", "run"].join("/"), device: 2 },
        bootFacts,
      ),
    ).toBeNull();
  });

  test("refuses any path on the boot volume, wherever TMPDIR points", () => {
    expect(scratchRefusal({ path: "/private/var/folders/tmp", device: 1 }, bootFacts)).toBe(
      "on the boot volume, the internal drive",
    );
  });

  test("refuses the account home and anything below it", () => {
    expect(scratchRefusal({ path: "/Users/builder", device: 2 }, bootFacts)).toBe(
      "the account home",
    );
    expect(scratchRefusal({ path: "/Users/builder/scratch", device: 2 }, bootFacts)).toBe(
      "the account home",
    );
    expect(scratchRefusal({ path: "/Users/builder-scratch", device: 2 }, bootFacts)).toBeNull();
  });

  test("refuses a drive root, a boot-volume top-level directory and a volume mount root", () => {
    expect(scratchRefusal({ path: "/", device: 1 }, bootFacts)).toBe("a drive root");
    expect(scratchRefusal({ path: "/usr", device: 2 }, bootFacts)).toBe(
      "a boot-volume top-level directory",
    );
    expect(scratchRefusal({ path: "/Volumes/Builds", device: 2 }, bootFacts)).toBe(
      "a volume mount root",
    );
  });
});

describe("Task scratch", () => {
  test("uses runner-owned temporary storage on GitHub Actions", async () => {
    await withEnvironment(
      { GITHUB_ACTIONS: "true", OXIDE_TASK_SCRATCH_ROOT: "/nonexistent/scratch" },
      async () => {
        const scratch = await taskScratch("longhorn-ci-proof");
        expect(scratch.root.startsWith(join(tmpdir(), "longhorn-ci-proof-"))).toBe(true);
        await scratch.dispose();
      },
    );
  });

  test.skipIf(!temporaryIsExternal)(
    "allocates on the configured root and removes only its own directory",
    async () => {
      const owner = await fixtureDirectory("longhorn-configured");
      await withEnvironment({ GITHUB_ACTIONS: "", OXIDE_TASK_SCRATCH_ROOT: owner }, async () => {
        const scratch = await taskScratch("longhorn-proof");
        expect(scratch.root.startsWith(join(owner, "longhorn-proof-"))).toBe(true);
        expect((await stat(scratch.root)).isDirectory()).toBe(true);
        await scratch.dispose();
        await expect(stat(scratch.root)).rejects.toThrow();
        expect((await stat(owner)).isDirectory()).toBe(true);
      });
    },
  );

  test.skipIf(!temporaryIsExternal)(
    "takes the scratch root Oxide reports for the removable pool, in its longhorn child",
    async () => {
      const pool = await fixtureDirectory("longhorn-pool");
      const bin = await fakeOxide(poolReport({ available: true, suggested_scratch_root: pool }));
      await withEnvironment(
        {
          GITHUB_ACTIONS: "",
          OXIDE_TASK_SCRATCH_ROOT: undefined,
          PATH: `${bin}:${process.env.PATH}`,
        },
        async () => {
          const scratch = await taskScratch("longhorn-default");
          expect(scratch.root.startsWith(join(pool, "longhorn", "longhorn-default-"))).toBe(true);
          await scratch.dispose();
        },
      );
    },
  );

  test.skipIf(temporaryIsExternal)(
    "refuses a reported root that is on the boot volume",
    async () => {
      const pool = await fixtureDirectory("longhorn-boot-pool");
      const bin = await fakeOxide(poolReport({ available: true, suggested_scratch_root: pool }));
      await withEnvironment(
        {
          GITHUB_ACTIONS: "",
          OXIDE_TASK_SCRATCH_ROOT: undefined,
          PATH: `${bin}:${process.env.PATH}`,
        },
        async () => {
          await expect(taskScratch("longhorn-boot")).rejects.toThrow(
            /is on the boot volume, the internal drive/,
          );
        },
      );
    },
  );

  test.skipIf(!temporaryIsExternal)("refuses a planted allocation-base symlink", async () => {
    const fixture = await fixtureDirectory("longhorn-planted-base");
    const pool = join(fixture, "pool");
    const target = join(fixture, "target");
    await mkdir(pool);
    await mkdir(target);
    await symlink(target, join(pool, "longhorn"));
    const bin = await fakeOxide(poolReport({ available: true, suggested_scratch_root: pool }));
    await withEnvironment(
      {
        GITHUB_ACTIONS: "",
        OXIDE_TASK_SCRATCH_ROOT: undefined,
        PATH: `${bin}:${process.env.PATH}`,
      },
      async () => {
        await expect(taskScratch("proof")).rejects.toThrow(/must be an owned real directory below/);
      },
    );
    expect(await readdir(target)).toEqual([]);
  });

  test("fails closed when Oxide reports no available removable pool, and names the variable", async () => {
    const bin = await fakeOxide(
      poolReport({ available: false, unavailable_reason: "volume absent" }),
    );
    await withEnvironment(
      {
        GITHUB_ACTIONS: "",
        OXIDE_TASK_SCRATCH_ROOT: undefined,
        PATH: `${bin}:${process.env.PATH}`,
      },
      async () => {
        await expect(taskScratch("longhorn-unavailable")).rejects.toThrow(
          /no available removable build pool \(volume absent\)\. Set OXIDE_TASK_SCRATCH_ROOT/,
        );
      },
    );
  });

  test("fails closed when Oxide reports no suggested scratch root", async () => {
    const bin = await fakeOxide(poolReport({ available: true }));
    await withEnvironment(
      {
        GITHUB_ACTIONS: "",
        OXIDE_TASK_SCRATCH_ROOT: undefined,
        PATH: `${bin}:${process.env.PATH}`,
      },
      async () => {
        await expect(taskScratch("longhorn-no-root")).rejects.toThrow(
          /no suggested scratch root[\s\S]*OXIDE_TASK_SCRATCH_ROOT/,
        );
      },
    );
  });

  test("fails closed when Oxide cannot be run, and names the variable", async () => {
    const empty = await fixtureDirectory("longhorn-no-oxide");
    await withEnvironment(
      { GITHUB_ACTIONS: "", OXIDE_TASK_SCRATCH_ROOT: undefined, PATH: empty },
      async () => {
        await expect(taskScratch("longhorn-no-oxide")).rejects.toThrow(
          /cannot run oxide pool describe --json[\s\S]*OXIDE_TASK_SCRATCH_ROOT/,
        );
      },
    );
  });

  test("fails closed on a reported root that is missing, and never creates it", async () => {
    const missing = join(await fixtureDirectory("longhorn-missing-pool"), "absent");
    const bin = await fakeOxide(poolReport({ available: true, suggested_scratch_root: missing }));
    await withEnvironment(
      {
        GITHUB_ACTIONS: "",
        OXIDE_TASK_SCRATCH_ROOT: undefined,
        PATH: `${bin}:${process.env.PATH}`,
      },
      async () => {
        await expect(taskScratch("longhorn-missing")).rejects.toThrow(
          /does not exist\. No local build output is created[\s\S]*OXIDE_TASK_SCRATCH_ROOT/,
        );
      },
    );
    await expect(stat(missing)).rejects.toThrow();
  });

  test("fails closed on a configured root that is missing, and never creates it", async () => {
    const missing = join(await fixtureDirectory("longhorn-missing-configured"), "absent");
    await withEnvironment({ GITHUB_ACTIONS: "", OXIDE_TASK_SCRATCH_ROOT: missing }, async () => {
      await expect(taskScratch("longhorn-missing")).rejects.toThrow(
        /does not exist\. No local build output is created/,
      );
    });
    await expect(stat(missing)).rejects.toThrow();
  });

  test("refuses the account home and a drive root, configured explicitly", async () => {
    for (const [value, expected] of [
      [homedir(), /is the account home/],
      ["/", /is a drive root/],
      ["/usr", /is a boot-volume top-level directory/],
    ] as const) {
      await withEnvironment({ GITHUB_ACTIONS: "", OXIDE_TASK_SCRATCH_ROOT: value }, async () => {
        await expect(taskScratch("longhorn-refused")).rejects.toThrow(expected);
      });
    }
  });
});

describe("External scratch helper (shell)", () => {
  const helperPath = fileURLToPath(new URL("./external-scratch.sh", import.meta.url));

  /**
   * Runs the shell route with a PATH that holds only the given fake Oxide
   * directory, Bun (the route's own TypeScript runner) and the system tools.
   */
  async function invokeExternalScratch(
    arguments_: ReadonlyArray<string>,
    environment: Record<string, string> = {},
    oxideBin?: string,
  ) {
    const path = [oxideBin, dirname(process.execPath), "/usr/bin", "/bin"]
      .filter((entry): entry is string => entry !== undefined)
      .join(":");
    const proc = Bun.spawn(["/bin/bash", helperPath, ...arguments_], {
      env: {
        PATH: path,
        HOME: process.env.HOME ?? "/tmp",
        TMPDIR: process.env.TMPDIR ?? "",
        GITHUB_ACTIONS: "",
        OXIDE_TASK_SCRATCH_ROOT: "",
        ...environment,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { exitCode, stdout: stdout.trim(), stderr };
  }

  test.skipIf(!temporaryIsExternal)(
    "creates its private directory below the root Oxide reports, and only its own longhorn child",
    async () => {
      const pool = await fixtureDirectory("longhorn-shell-pool");
      const bin = await fakeOxide(poolReport({ available: true, suggested_scratch_root: pool }));
      const result = await invokeExternalScratch(["longhorn-source-consumer"], {}, bin);

      expect(result.exitCode).toBe(0);
      expect(result.stdout.startsWith(join(pool, "longhorn", "longhorn-source-consumer-"))).toBe(
        true,
      );
      expect((await stat(result.stdout)).isDirectory()).toBe(true);
    },
  );

  test("fails closed when Oxide reports no available pool, and names the variable", async () => {
    const bin = await fakeOxide(
      poolReport({ available: false, unavailable_reason: "volume absent" }),
    );
    const result = await invokeExternalScratch(["longhorn-unavailable"], {}, bin);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("no available removable build pool");
    expect(result.stderr).toContain("OXIDE_TASK_SCRATCH_ROOT");
    expect(result.stdout).toBe("");
  });

  test("fails closed when Oxide is not installed, and names the variable", async () => {
    const result = await invokeExternalScratch(["longhorn-no-oxide"]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("OXIDE_TASK_SCRATCH_ROOT");
    expect(result.stdout).toBe("");
  });

  test("fails closed on a configured root that is missing, and never creates it", async () => {
    const missing = join(await fixtureDirectory("longhorn-shell-missing"), "absent");
    const result = await invokeExternalScratch(["longhorn-missing"], {
      OXIDE_TASK_SCRATCH_ROOT: missing,
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("does not exist");
    expect(result.stdout).toBe("");
    await expect(stat(missing)).rejects.toThrow();
  });

  test("refuses the account home", async () => {
    const result = await invokeExternalScratch(["longhorn-refused"], {
      OXIDE_TASK_SCRATCH_ROOT: homedir(),
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("is the account home");
  });

  test("uses runner-owned temporary storage on GitHub Actions", async () => {
    const result = await invokeExternalScratch(["longhorn-ci-scratch"], {
      GITHUB_ACTIONS: "true",
      OXIDE_TASK_SCRATCH_ROOT: "/nonexistent/scratch",
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout.startsWith(join(tmpdir(), "longhorn-ci-scratch-"))).toBe(true);
    await rm(result.stdout, { recursive: true, force: true });
  });

  test("creates runner scratch without Bun on GitHub Actions", async () => {
    const runnerTemp = await fixtureDirectory("longhorn-runner-temp");
    const result = await invokeExternalScratch(["longhorn-source-consumer"], {
      GITHUB_ACTIONS: "true",
      PATH: "/usr/bin:/bin",
      RUNNER_TEMP: runnerTemp,
      TMPDIR: "/missing-tmpdir",
      OXIDE_TASK_SCRATCH_ROOT: "/nonexistent/scratch",
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout.startsWith(join(runnerTemp, "longhorn-source-consumer-"))).toBe(true);
    expect((await stat(result.stdout)).isDirectory()).toBe(true);
    await rm(result.stdout, { recursive: true, force: true });
  });

  test("refuses a missing or malformed label", async () => {
    expect((await invokeExternalScratch([])).exitCode).toBe(2);
    const traversal = await invokeExternalScratch(["../escape"]);
    expect(traversal.exitCode).toBe(2);
    expect(traversal.stderr).toContain("usage: external-scratch.sh");
  });
});
