import { fireEvent, render, waitFor, within } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

import HistoryPanelHarness from "./HistoryPanelHarness.svelte";
import { createMountedSession } from "./support.ts";

describe("history Svelte and public Poodle adapters", () => {
  it("exposes read-only history projections and controls filtering through the session", async () => {
    const { session } = createMountedSession();
    await session.start();
    expect(Reflect.set(session, "filter", "rename")).toBe(false);
    expect(Object.isFrozen(session.snapshot?.summary)).toBe(true);
    expect(Object.isFrozen(session.entries)).toBe(true);
    expect(session.filter).toBe("");

    const observer = vi.fn();
    const unobserve = session.observe(observer);
    session.setFilter("rename");
    expect(observer).toHaveBeenCalled();
    unobserve();
    expect(session.filter).toBe("rename");
    expect(session.entries.map(({ entryId }) => entryId)).toEqual(["entry:future"]);
    await session.dispose();
  });

  it("keeps mounted sessions independent and tears down listeners", async () => {
    const first = createMountedSession();
    const second = createMountedSession();
    const firstMount = render(HistoryPanelHarness, {
      props: { session: first.session },
    });
    const secondMount = render(HistoryPanelHarness, {
      props: { session: second.session },
    });

    await waitFor(() => {
      expect(first.session.status.kind).toBe("ready");
      expect(second.session.status.kind).toBe("ready");
    });
    expect(first.port.listeners.size).toBe(1);
    expect(second.port.listeners.size).toBe(1);

    await fireEvent.click(
      within(firstMount.container).getByRole("button", {
        name: "Undo Move clip",
      }),
    );
    await waitFor(() => {
      expect(first.session.snapshot?.summary.revision).toBe(12);
    });
    expect(second.session.snapshot?.summary.revision).toBe(11);

    await Promise.resolve(firstMount.unmount());
    await waitFor(() => expect(first.port.listeners.size).toBe(0));
    expect(first.port.unlistenCount).toBe(1);
    expect(second.port.listeners.size).toBe(1);

    await Promise.resolve(secondMount.unmount());
    await waitFor(() => expect(second.port.listeners.size).toBe(0));
  });

  it("binds filtering, checkout, loading, and pagination through public controls", async () => {
    const state = createMountedSession();
    const mounted = render(HistoryPanelHarness, {
      props: { session: state.session },
    });
    await waitFor(() => expect(state.session.status.kind).toBe("ready"));

    const filter = mounted.getByRole("searchbox", { name: "Filter history" });
    await fireEvent.input(filter, { target: { value: "rename" } });
    await waitFor(() =>
      expect(state.session.entries.map(({ entryId }) => entryId)).toEqual(["entry:future"]),
    );
    expect(mounted.getByRole("button", { name: "Rename track" })).toBeTruthy();

    await fireEvent.click(mounted.getByRole("button", { name: "Rename track" }));
    await waitFor(() => expect(state.session.snapshot?.summary.revision).toBe(12));

    await Promise.resolve(mounted.unmount());
  });
});
