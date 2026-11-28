import { expect, test } from "bun:test";
import { withProofCleanup } from "./proof-cleanup.ts";

test("cleans earlier allocations when a later allocation fails", async () => {
  const disposed: Array<string> = [];
  await expect(
    withProofCleanup(async (register) => {
      register(async () => {
        disposed.push("first");
      });
      throw new Error("allocation failed");
    }),
  ).rejects.toThrow("allocation failed");
  expect(disposed).toEqual(["first"]);
});

test("tries every cleanup and never returns a successful result on failure", async () => {
  const disposed: Array<string> = [];
  await expect(
    withProofCleanup(async (register) => {
      register(async () => {
        disposed.push("first");
      });
      register(async () => {
        throw new Error("removal failed");
      });
      return "pass";
    }),
  ).rejects.toThrow("proof cleanup failed");
  expect(disposed).toEqual(["first"]);
});
