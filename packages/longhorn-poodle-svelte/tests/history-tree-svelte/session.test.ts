import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { expect, it, vi } from "vitest";
import Harness from "./Harness.svelte";
import { ForkHistorySession } from "../../src/history-tree/svelte.ts";
import type { ForkHistoryPort } from "../../../longhorn/src/history-tree/ports.ts";
import {
  branchPage,
  clone,
  committed,
  continuationPage,
  pathPage,
  removal,
  snapshot,
} from "../../../longhorn/tests/history-tree/support.ts";
it("mounts public Poodle composition, loads branches explicitly, and tears down", async () => {
  const listeners = new Set<(value: unknown) => void>();
  let unlisten = 0;
  const port: ForkHistoryPort = {
    snapshot: async () => clone(snapshot),
    path: async () => clone(pathPage),
    branches: async () => clone(branchPage),
    continuations: async () => clone(continuationPage),
    deleteContinuation: async () => ({ status: "deleted", receipt: clone(removal) }),
    prune: async () => ({ status: "unchanged" }) as const,
    navigate: async () => clone(committed),
    listen: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        unlisten += 1;
      };
    },
    nextPlanId: () => "plan:svelte",
  };
  const session = new ForkHistorySession({ port });
  const mounted = render(Harness, { props: { session } });
  await waitFor(() => expect(session.status.kind).toBe("ready"));
  expect(session.branches).toBeUndefined();
  expect(Reflect.set(session, "canUndo", false)).toBe(false);
  expect(Object.isFrozen(session.path?.entries)).toBe(true);
  const observer = vi.fn();
  const unobserve = session.observe(observer);
  const stopping = session.stop();
  expect(session.status.kind).toBe("idle");
  expect(observer).toHaveBeenCalled();
  await stopping;
  unobserve();
  await session.start();
  await fireEvent.click(mounted.getByRole("button", { name: "Branches" }));
  await waitFor(() => expect(session.branches?.branches).toHaveLength(2));
  await Promise.resolve(mounted.unmount());
  await waitFor(() => expect(listeners.size).toBe(0));
  expect(unlisten).toBe(2);
});
