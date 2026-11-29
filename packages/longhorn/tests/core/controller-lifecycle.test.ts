import { describe, expect, test } from "bun:test";
import { ControllerLifecycle } from "../../src/core/controller-lifecycle.ts";

describe("controller restart lifecycle", () => {
  test("suppresses only the already reported failure", async () => {
    const lifecycle = new ControllerLifecycle();
    const original = new Error("snapshot");
    const teardown = new Error("teardown");
    let starts = 0;
    const start = async () => {
      starts += 1;
    };
    const stop = (error: Error) => async () => {
      await lifecycle.stop(() => {});
      throw error;
    };
    await lifecycle.restart({ kind: "failed", error: original }, stop(original), start);
    expect(starts).toBe(1);
    await expect(
      lifecycle.restart({ kind: "failed", error: original }, stop(teardown), start),
    ).rejects.toBe(teardown);
    expect(starts).toBe(1);
  });

  test("a later stop prevents an in-flight restart from starting", async () => {
    const lifecycle = new ControllerLifecycle();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let starts = 0;
    const restarting = lifecycle.restart(
      { kind: "failed" },
      async () => {
        await lifecycle.stop(() => {});
        await gate;
      },
      async () => {
        starts += 1;
      },
    );
    await lifecycle.stop(() => {});
    release();
    await restarting;
    expect(starts).toBe(0);
  });
});
