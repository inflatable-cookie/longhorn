import assert from "node:assert/strict";
import { render, waitFor } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

import {
  NativeContentSession,
  resolveNativeContentVisibility,
} from "../../src/native-content/index.ts";
import PoodleLayoutSeamHarness from "./PoodleLayoutSeamHarness.svelte";
import {
  ResizeObserverTrace,
  ScriptedClient,
  committedResult,
  deferred,
  viewportElement,
} from "./support.ts";

function session(
  client: ScriptedClient,
  observers: ResizeObserverTrace,
  inputRouting: "native_direct" | "renderer_forwarded" = "native_direct",
): NativeContentSession {
  return new NativeContentSession({
    client,
    scale: 2000,
    visibility: { state: "visible" },
    focus: "unchanged",
    inputRouting,
    resizeObserverFactory: observers.factory,
  });
}

describe("NativeContentSession", () => {
  it("observes local policy, viewport and connection state synchronously", async () => {
    const client = new ScriptedClient();
    const state = session(client, new ResizeObserverTrace());
    const seen: Array<string> = [];
    const unobserve = state.observe(() =>
      seen.push(
        `${state.status.kind}:${state.scale}:${state.visibility.state}:${state.focus}:${state.inputRouting}:${state.viewport?.size.width}:${state.snapshot?.cursor.attach_generation}`,
      ),
    );
    state.setScale(3000);
    expect(seen.at(-1)).toContain(":3000:");
    state.setVisibilityPolicy({ state: "hidden", reason: "user" });
    expect(seen.at(-1)).toContain(":hidden:");
    state.setFocusIntent("request");
    expect(seen.at(-1)).toContain(":request:");
    state.setInputRouting("renderer_forwarded");
    expect(seen.at(-1)).toContain(":renderer_forwarded:");
    const unbind = state.bindViewport(viewportElement({ left: 0, top: 0, width: 123, height: 20 }));
    expect(seen.at(-1)).toContain(":123:");
    const start = state.start();
    expect(seen.some((value) => value.startsWith("connecting:"))).toBe(true);
    await start;
    const connection = client.connections[0];
    assert.ok(connection);
    connection.advanceGeneration(99);
    expect(seen.at(-1)?.split(":").at(-1)).toBe("99");
    unbind();
    expect(seen.at(-1)).toContain(":undefined:99");
    const stopping = state.stop();
    expect(seen.at(-1)?.split(":")[0]).toBe("idle");
    await stopping;
    const count = seen.length;
    unobserve();
    state.setScale(2000);
    expect(seen).toHaveLength(count);
  });

  it("observes rejected desired updates", async () => {
    const client = new ScriptedClient();
    const state = session(client, new ResizeObserverTrace());
    state.bindViewport(viewportElement({ left: 0, top: 0, width: 50, height: 50 }));
    await state.start();
    await state.whenSettled();
    const connection = client.connections[0];
    assert.ok(connection);
    connection.resolveNextUpdateWith(
      Promise.resolve({
        status: "rejected",
        request_id: "request:rejected",
        rejection: {
          code: "unsupported_protocol_version",
          message: "unsupported",
          phase: "compatibility",
          retry: "never",
        },
      }),
    );
    const statuses: Array<string> = [];
    const unobserve = state.observe(() => statuses.push(state.status.kind));
    state.setScale(1500);
    expect(statuses).toContain("updating");
    await state.whenSettled();
    expect(statuses.at(-1)).toBe("rejected");
    unobserve();
    await state.stop();
  });

  it("observes a connection failure before its callback returns", async () => {
    const client = new ScriptedClient();
    let fail: ((failure: { phase: "event"; error: unknown }) => void) | undefined;
    const state = new NativeContentSession({
      client: {
        connect: (listener, onFailure) => {
          fail = onFailure;
          return client.connect(listener);
        },
      },
      scale: 2000,
      visibility: { state: "visible" },
      focus: "unchanged",
      inputRouting: "native_direct",
    });
    await state.start();
    const statuses: Array<string> = [];
    const unobserve = state.observe(() => statuses.push(state.status.kind));
    assert.ok(fail);
    fail({ phase: "event", error: new Error("connection lost") });
    expect(statuses.at(-1)).toBe("failed");
    unobserve();
    await state.stop();
  });

  it("retries a rejected native-content start", async () => {
    const client = new ScriptedClient();
    const state = session(client, new ResizeObserverTrace());
    const failure = new Error("native content unavailable");
    vi.spyOn(client, "connect").mockImplementationOnce(() => {
      throw failure;
    });

    const observed: Array<string> = [];
    state.observe(() => observed.push(state.status.kind));
    await expect(state.start()).rejects.toBe(failure);
    expect(observed).toContain("failed");
    expect(state.status).toEqual({ kind: "failed", error: failure });
    await state.start();
    expect(state.status.kind).toBe("ready");
    expect(client.connections).toHaveLength(1);
    await state.stop();
  });

  it("supersedes a start queued behind native-content teardown", async () => {
    const client = new ScriptedClient();
    const state = session(client, new ResizeObserverTrace());
    await state.start();
    const active = client.connections[0];
    assert.ok(active);
    const dispose = active.dispose.bind(active);
    const gate = deferred<void>();
    vi.spyOn(active, "dispose").mockImplementationOnce(async () => {
      await gate.promise;
      await dispose();
    });
    const stop = state.stop();
    const restart = state.start();
    const finalStop = state.stop();
    gate.resolve();
    await Promise.all([stop, restart, finalStop]);

    expect(client.connections).toHaveLength(1);
    expect(active.disposeCount).toBe(1);
    expect(state.status.kind).toBe("idle");
  });

  it("keeps child-view and backing-surface instances isolated", async () => {
    const childClient = new ScriptedClient();
    const backingClient = new ScriptedClient();
    const childObservers = new ResizeObserverTrace();
    const backingObservers = new ResizeObserverTrace();
    const child = session(childClient, childObservers, "native_direct");
    const backing = session(backingClient, backingObservers, "renderer_forwarded");
    child.bindViewport(viewportElement({ left: 10, top: 20, width: 640, height: 360 }));
    backing.bindViewport(viewportElement({ left: 30, top: 40, width: 800, height: 450 }));

    await Promise.all([child.start(), backing.start()]);
    await Promise.all([child.whenSettled(), backing.whenSettled()]);

    expect(childClient.connections).toHaveLength(1);
    expect(backingClient.connections).toHaveLength(1);
    expect(childClient.connections[0]?.updates.at(-1)).toMatchObject({
      generation: child.snapshot?.cursor.attach_generation,
      viewport: {
        origin: { x: 10, y: 20 },
        size: { width: 640, height: 360 },
      },
      scale: 2000,
      input_routing: "native_direct",
    });
    expect(backingClient.connections[0]?.updates.at(-1)).toMatchObject({
      viewport: {
        origin: { x: 30, y: 40 },
        size: { width: 800, height: 450 },
      },
      input_routing: "renderer_forwarded",
    });

    await child.stop();
    expect(childClient.connections[0]?.disposeCount).toBe(1);
    expect(backing.status.kind).toBe("ready");
    expect(backingClient.connections[0]?.disposeCount).toBe(0);
    await backing.stop();
  });

  it("serializes resize, scale, visibility, focus, and input changes", async () => {
    const client = new ScriptedClient();
    const observers = new ResizeObserverTrace();
    const state = session(client, observers);
    const element = viewportElement({
      left: 12,
      top: 16,
      width: 640,
      height: 360,
    });
    state.bindViewport(element);
    await state.start();
    await state.whenSettled();

    const connection = client.connections[0];
    assert(connection);
    connection.updates.length = 0;
    const release = connection.blockNextUpdate();
    state.setScale(1500);
    await Promise.resolve();

    element.getBoundingClientRect = () => ({
      left: 22,
      top: 28,
      width: 700,
      height: 400,
      x: 22,
      y: 28,
      right: 722,
      bottom: 428,
      toJSON: () => ({}),
    });
    const widths: Array<number | undefined> = [];
    const unobserve = state.observe(() => widths.push(state.viewport?.size.width));
    observers.fire();
    expect(widths.at(-1)).toBe(700);
    unobserve();
    state.setVisibilityPolicy({ state: "hidden", reason: "dialog_open" });
    state.setFocusIntent("request");
    state.setInputRouting("renderer_forwarded");

    expect(connection.updates).toHaveLength(1);
    release();
    await state.whenSettled();

    expect(connection.updates).toHaveLength(2);
    expect(connection.updates[1]).toMatchObject({
      viewport: {
        origin: { x: 22, y: 28 },
        size: { width: 700, height: 400 },
      },
      scale: 1500,
      visibility: { state: "hidden", reason: "dialog_open" },
      focus: "request",
      input_routing: "renderer_forwarded",
    });
    await state.stop();
  });

  it("refreshes a same-size viewport after ancestor scroll and detaches on stop", async () => {
    const client = new ScriptedClient();
    const state = session(client, new ResizeObserverTrace());
    const rect = { left: 40, top: 80, width: 640, height: 360 };
    const element = viewportElement(rect);
    const scroller = document.createElement("div");
    document.body.append(scroller);
    scroller.append(element);
    const unbind = state.bindViewport(element);
    try {
      await state.start();
      await state.whenSettled();
      const connection = client.connections[0];
      assert(connection);

      rect.top = 24;
      scroller.dispatchEvent(new Event("scroll"));
      await state.whenSettled();
      expect(connection.updates.at(-1)?.viewport).toEqual({
        origin: { x: 40, y: 24 },
        size: { width: 640, height: 360 },
      });

      await state.stop();
      rect.top = 8;
      scroller.dispatchEvent(new Event("scroll"));
      expect(state.viewport?.origin.y).toBe(24);
    } finally {
      unbind();
      scroller.remove();
      await state.stop();
    }
  });

  it("rejects a late generation result and replans from current authority", async () => {
    const client = new ScriptedClient();
    const observers = new ResizeObserverTrace();
    const state = session(client, observers);
    state.bindViewport(viewportElement({ left: 0, top: 0, width: 500, height: 300 }));
    await state.start();
    await state.whenSettled();

    const connection = client.connections[0];
    assert(connection);
    const late = deferred<ReturnType<typeof committedResult>>();
    connection.resolveNextUpdateWith(late.promise);
    state.setScale(1750);
    await Promise.resolve();
    const generationTwo = connection.advanceGeneration(2);

    const stale = generationTwo;
    stale.cursor.attach_generation = 1;
    stale.desired.generation = 1;
    late.resolve(committedResult(stale));
    await state.whenSettled();

    expect(state.snapshot?.cursor.attach_generation).toBe(2);
    expect(connection.updates.at(-1)?.generation).toBe(2);
    expect(connection.updates.at(-1)?.scale).toBe(1750);
    await state.stop();
  });

  it("invalidates pending work across unmount and remount", async () => {
    const client = new ScriptedClient();
    const observers = new ResizeObserverTrace();
    const state = session(client, observers);
    state.bindViewport(viewportElement({ left: 4, top: 8, width: 320, height: 180 }));
    await state.start();
    await state.whenSettled();

    const first = client.connections[0];
    assert(first);
    const release = first.blockNextUpdate();
    state.setScale(1250);
    await Promise.resolve();
    await state.stop();
    await state.start();

    expect(client.connections).toHaveLength(2);
    expect(first.disposeCount).toBe(1);
    release();
    await state.whenSettled();
    expect(state.snapshot?.cursor.client_epoch).toBe(2);
    expect(state.status.kind).toBe("ready");
    expect(client.connections[1]?.updates.at(-1)?.scale).toBe(1250);
    await state.stop();
  });

  it("composes through public Poodle children and tears down exactly", async () => {
    const client = new ScriptedClient();
    const observers = new ResizeObserverTrace();
    const state = session(client, observers, "renderer_forwarded");
    const mounted = render(PoodleLayoutSeamHarness, {
      props: { session: state, mechanism: "backing_surface" },
    });

    await waitFor(() => expect(state.status.kind).toBe("ready"));
    expect(mounted.getByRole("region", { name: "Native renderer" })).toBeTruthy();
    expect(
      mounted.getByTestId("consumer-native-viewport").getAttribute("data-native-mechanism"),
    ).toBe("backing_surface");

    await Promise.resolve(mounted.unmount());
    await waitFor(() => expect(client.connections[0]?.disposeCount).toBe(1));
    expect(client.connections[0]?.listenerAttached).toBe(false);
    expect(observers.observers[0]?.disconnectCount).toBe(1);

    const remounted = render(PoodleLayoutSeamHarness, {
      props: { session: state, mechanism: "child_view" },
    });
    await waitFor(() => expect(client.connections).toHaveLength(2));
    await Promise.resolve(remounted.unmount());
    await waitFor(() => expect(client.connections[1]?.disposeCount).toBe(1));
    expect(client.connections[1]?.listenerAttached).toBe(false);
    expect(observers.observers[1]?.disconnectCount).toBe(1);
  });

  it("resolves only explicit consumer visibility inhibitors", () => {
    expect(
      resolveNativeContentVisibility([
        { reason: "tab_inactive", active: false },
        { reason: "dialog_open", active: true },
        { reason: "window_hidden", active: true },
      ]),
    ).toEqual({ state: "hidden", reason: "dialog_open" });
    expect(resolveNativeContentVisibility([])).toEqual({ state: "visible" });
  });
});
