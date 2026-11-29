import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
import { describe, expect, it } from "vitest";

import { SettingsSession } from "../../src/settings/poodle.ts";
import { SETTINGS_RESET_COMMAND } from "../../../longhorn/src/settings/index.ts";
import SettingsShellHarness from "./SettingsShellHarness.svelte";
import {
  deferred,
  FakeSettingsTransport,
  fixture,
  registry,
  requestIds,
  twoPageRegistry,
} from "./support.ts";

function createSession(transport: FakeSettingsTransport, onClose?: () => void): SettingsSession {
  return new SettingsSession({
    searchHostServices: { foldCase: (value) => value.toLowerCase() },
    client: transport.client(),
    nextRequestId: requestIds("shell"),
    onClose,
  });
}

/** Poodle's shell names the dialog's close from its own `closeLabel`, which
 *  defaults to this. Named once so no test has to guess it. */
const CLOSE = "Close settings";

describe("SettingsShell", () => {
  // Card 192 step 1. The dialog's own close is the only one now; the page
  // header used to carry a second, so every page offered two affordances for
  // one action. `handleDialogOpen` runs the guard, so the close is still
  // refusable -- which the dirty test below proves.
  // Card 192 step 1, and simpler than it was. The shell used to render three
  // host forms -- modal drew a Dialog with its own close, window and panel
  // drew a bare Surface with none -- so the page header carried a close for
  // the two that lacked one and duplicated it for the one that did not.
  //
  // Poodle's shell is always a dialog, so there is one close and one place it
  // lives. It stays refusable: `handleOpenChange` runs the guard, which the
  // dirty test below proves.
  it("offers exactly one close, and it is the dialog's", async () => {
    const transport = new FakeSettingsTransport();
    const mounted = render(SettingsShellHarness, {
      props: { session: createSession(transport) },
    });

    await mounted.findByTestId("consumer-page");

    expect(mounted.queryAllByRole("button", { name: CLOSE })).toHaveLength(1);
    expect(mounted.queryAllByRole("button", { name: "Close" })).toHaveLength(0);
  });

  // The section's own label, never the module's prefixed onto it. The fixture
  // registry has more than one module, which is precisely when the old rule
  // fired and produced "STORAGE · STORAGE & BACKUPS".
  it("labels a navigation group with its section alone", async () => {
    const transport = new FakeSettingsTransport();
    const mounted = render(SettingsShellHarness, {
      props: { session: createSession(transport) },
    });
    await mounted.findByTestId("consumer-page");
    const nav = document.querySelector('[aria-label="Settings pages"]');
    expect(nav?.textContent ?? "").not.toContain("·");
  });

  // Was "mounts modal, window, and panel hosts over one controller". The
  // three host forms are gone with the rewrite onto Poodle's shell, so what
  // survives of the claim is that the nav and the consumer page both arrive
  // over one controller and leave no listener behind.
  it("mounts nav and page over one controller and leaves no listener", async () => {
    const transport = new FakeSettingsTransport();
    const session = createSession(transport);
    const mounted = render(SettingsShellHarness, { props: { session } });

    await waitFor(() => {
      expect(document.querySelector('[aria-label="Settings pages"]')).not.toBeNull();
      expect(document.querySelector('[data-testid="consumer-page"]')).not.toBeNull();
    });
    await Promise.resolve(mounted.unmount());
    await session.stop();

    expect(transport.activeListenerCount()).toBe(0);
  });

  it("keeps dirty state behind the close guard", async () => {
    const transport = new FakeSettingsTransport();
    let closes = 0;
    const session = createSession(transport, () => {
      closes += 1;
    });
    const mounted = render(SettingsShellHarness, {
      props: { session },
    });
    await mounted.findByTestId("change");
    await fireEvent.click(mounted.getByTestId("change"));
    await waitFor(() => {
      expect(mounted.getByTestId("consumer-page").dataset.dirty).toBe("true");
    });

    await fireEvent.click(mounted.getByRole("button", { name: CLOSE }));
    expect(
      await mounted.findByRole("alertdialog", {
        name: "Unsaved changes",
      }),
    ).toBeTruthy();
    await fireEvent.click(mounted.getByRole("button", { name: "Stay" }));
    expect(closes).toBe(0);
    expect(session.dirty).toBe(true);

    await fireEvent.click(mounted.getByRole("button", { name: CLOSE }));
    await fireEvent.click(mounted.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(closes).toBe(1));
    expect(session.dirty).toBe(false);
    await Promise.resolve(mounted.unmount());
    await session.stop();
  });

  it("shows a matching page and restores the previous page when search clears", async () => {
    const transport = new FakeSettingsTransport();
    transport.registryValue = twoPageRegistry();
    const session = createSession(transport);
    const mounted = render(SettingsShellHarness, { props: { session } });
    await mounted.findByTestId("consumer-page");
    const original = session.route?.pageId;
    const search = mounted.getByRole("searchbox", { name: "Search settings" });
    search.focus();
    await fireEvent.input(search, { target: { value: "Advanced" } });
    await waitFor(() => expect(session.route?.pageId).toBe("app:advanced"));
    expect(document.activeElement).toBe(search);
    await fireEvent.input(search, { target: { value: "no matching page" } });
    expect(session.route?.pageId).toBe("app:advanced");
    await fireEvent.input(search, { target: { value: "" } });
    await waitFor(() => expect(session.route?.pageId).toBe(original));
    mounted.unmount();
    await session.stop();
  });

  it("cancels an unfinished search navigation when search clears", async () => {
    const transport = new FakeSettingsTransport();
    transport.registryValue = twoPageRegistry();
    const session = createSession(transport);
    const mounted = render(SettingsShellHarness, { props: { session } });
    await mounted.findByTestId("consumer-page");
    const original = session.route?.pageId;
    const gate = deferred();
    transport.loadGate = gate.promise;
    const search = mounted.getByRole("searchbox", { name: "Search settings" });
    await fireEvent.input(search, { target: { value: "Advanced" } });
    await waitFor(() =>
      expect(transport.trace.filter((entry) => entry.includes("settings_load"))).toHaveLength(2),
    );
    await fireEvent.input(search, { target: { value: "" } });
    gate.resolve();
    await tick();
    await waitFor(() => expect(session.route?.pageId).toBe(original));
    mounted.unmount();
    await session.stop();
  });

  it("resolves search anchors and focuses the structural target", async () => {
    const transport = new FakeSettingsTransport();
    const session = createSession(transport);
    const mounted = render(SettingsShellHarness, {
      props: { session },
    });
    const search = await mounted.findByRole("searchbox", {
      name: "Search settings",
    });
    await fireEvent.input(search, { target: { value: "Output" } });

    // Search narrows the rail rather than drawing a second list over the
    // page. The anchor is its own entry, so picking it lands on the control
    // rather than on the page that contains it.
    await waitFor(() => {
      const nav = document.querySelector('[aria-label="Settings pages"]');
      expect(nav?.textContent ?? "").toContain("Audio · Output device");
    });

    const result = await mounted.findByText("Audio · Output device");
    await fireEvent.click(result);

    await waitFor(() => {
      const target = document.querySelector<HTMLElement>(
        '[data-page-id="app:audio"][data-anchor-id="app:output"]',
      );
      expect(target).not.toBeNull();
      expect(document.activeElement).toBe(target);
    });

    // The query survives. Clearing it on the first pick would throw away the
    // filter at the moment it became useful.
    expect((search as HTMLInputElement).value).toBe("Output");
    await Promise.resolve(mounted.unmount());
    await session.stop();
  });

  it("keeps search focused when the first page finishes loading", async () => {
    const transport = new FakeSettingsTransport();
    const load = deferred();
    transport.loadGate = load.promise;
    const session = createSession(transport);
    const mounted = render(SettingsShellHarness, { props: { session } });

    try {
      await mounted.findByText("Loading settings");
      const search = mounted.getByRole("searchbox", { name: "Search settings" });
      search.focus();
      expect(document.activeElement).toBe(search);
      load.resolve();
      await mounted.findByTestId("consumer-page");
      await tick();
      expect(document.activeElement).toBe(search);
    } finally {
      load.resolve();
      mounted.unmount();
      await session.stop();
    }
  });

  it("keeps search focused when a background registry update retains the route", async () => {
    const transport = new FakeSettingsTransport();
    const session = createSession(transport);
    const mounted = render(SettingsShellHarness, { props: { session } });
    await mounted.findByTestId("consumer-page");

    const search = mounted.getByRole("searchbox", { name: "Search settings" });
    search.focus();
    const generation = transport.registryValue.generation + 1;
    const revision = session.focusRevision;
    transport.publishRegistry(generation);
    await waitFor(() => {
      expect(session.registry?.generation).toBe(generation);
      expect(session.status.kind).toBe("ready");
    });
    expect(session.focusRevision).toBe(revision);
    expect(document.activeElement).toBe(search);

    mounted.unmount();
    await session.stop();
  });

  /**
   * A rail click is a shell action, and a rejected navigation used to escape
   * through a promise nobody observed: no record on screen, and the rejection
   * surfacing only as an unhandled rejection. It now takes the same path as
   * apply, guard resolution and reset, and the target page is not focused
   * because it never committed.
   */
  it("shows a rejected navigation as a settings action failure", async () => {
    const transport = new FakeSettingsTransport();
    transport.registryValue = twoPageRegistry();
    const session = createSession(transport);
    const mounted = render(SettingsShellHarness, {
      props: { session },
    });
    await mounted.findByTestId("consumer-page");
    await tick();

    transport.loadError = new Error("scope unavailable");
    await fireEvent.click(await mounted.findByText("Advanced"));

    expect(await mounted.findByText("Settings action failed")).toBeTruthy();
    // The scope's own failure is recorded too, so the message appears on the
    // action callout and on the session's failed callout.
    expect(mounted.getAllByText("scope unavailable").length).toBeGreaterThan(0);
    expect(session.route?.pageId).toBe("app:audio");
    expect(document.querySelector('[data-page-id="app:advanced"]')).toBeNull();
    await Promise.resolve(mounted.unmount());
    await session.stop();
  });

  it("preserves the draft and announces a conflict", async () => {
    const transport = new FakeSettingsTransport();
    transport.mutationValue = structuredClone(
      fixture.mutationResults[2],
    ) as typeof transport.mutationValue;
    const session = createSession(transport);
    const mounted = render(SettingsShellHarness, {
      props: { session },
    });
    await fireEvent.click(await mounted.findByTestId("change"));
    await fireEvent.click(mounted.getByRole("button", { name: "Apply" }));

    expect(await mounted.findByText("Settings changed elsewhere")).toBeTruthy();
    expect(mounted.getByTestId("consumer-page").dataset.dirty).toBe("true");
    await Promise.resolve(mounted.unmount());
    await session.stop();
  });

  it("never renders Saved after an immediate failure", async () => {
    const transport = new FakeSettingsTransport();
    transport.registryValue = registry("immediate");
    transport.mutationError = new Error("offline");
    const session = createSession(transport);
    const mounted = render(SettingsShellHarness, {
      props: { session },
    });
    await fireEvent.click(await mounted.findByTestId("change"));

    expect(await mounted.findByText("Save failed")).toBeTruthy();
    expect(mounted.queryByText("Saved")).toBeNull();
    expect(mounted.queryByRole("button", { name: "Apply" })).toBeNull();
    expect(mounted.queryByRole("button", { name: "Cancel" })).toBeNull();
    await Promise.resolve(mounted.unmount());
    await session.stop();
  });

  it("explains recovery, activation, and rejected changes in plain language", async () => {
    const transport = new FakeSettingsTransport();
    transport.scopeValue.recovery = { code: "futureSchema", diagnostic: null };
    transport.scopeValue.activationRequirements = [{ targetId: "app:restart", state: "pending" }];
    const mounted = render(SettingsShellHarness, {
      props: { session: createSession(transport) },
    });

    expect(
      await mounted.findByText("These settings were saved by a newer version of the app."),
    ).toBeTruthy();
    expect(mounted.getByText("Some saved changes still need to be activated.")).toBeTruthy();
    expect(mounted.queryByText("futureSchema")).toBeNull();
    expect(mounted.queryByText("app:restart")).toBeNull();
    mounted.unmount();
  });

  it("explains a policy rejection without exposing its code", async () => {
    const transport = new FakeSettingsTransport();
    const rejected = fixture.mutationResults.find(
      (result) => result.status === "rejected" && result.rejection?.code === "policyBlocked",
    );
    if (rejected === undefined) {
      throw new Error("missing policy rejection");
    }
    transport.mutationValue = rejected as typeof transport.mutationValue;
    const mounted = render(SettingsShellHarness, {
      props: { session: createSession(transport) },
    });

    await fireEvent.click(await mounted.findByTestId("change"));
    await fireEvent.click(mounted.getByRole("button", { name: "Apply" }));
    expect(await mounted.findByText("This change is blocked by policy.")).toBeTruthy();
    expect(mounted.queryByText("policyBlocked")).toBeNull();
    mounted.unmount();
  });

  it("uses a confirmation surface for scoped reset", async () => {
    const transport = new FakeSettingsTransport();
    const session = createSession(transport);
    const mounted = render(SettingsShellHarness, {
      props: { session },
    });
    await fireEvent.click(await mounted.findByTestId("reset"));
    expect(await mounted.findByRole("alertdialog", { name: "Reset settings" })).toBeTruthy();
    await fireEvent.click(mounted.getByRole("button", { name: "Reset" }));
    await waitFor(() => {
      expect(transport.calls(SETTINGS_RESET_COMMAND)).toBe(1);
    });
    await Promise.resolve(mounted.unmount());
    await session.stop();
  });

  it("shows missing renderer failure before consumer reveal", async () => {
    const transport = new FakeSettingsTransport();
    const session = createSession(transport);
    const mounted = render(SettingsShellHarness, {
      props: {
        session,
        missingRenderer: true,
      },
    });

    expect(await mounted.findByText("Settings failed")).toBeTruthy();
    expect(mounted.queryByTestId("consumer-page")).toBeNull();
    await Promise.resolve(mounted.unmount());
    await session.stop();
  });

  it("remounts one session without leaking listeners or pending state", async () => {
    const transport = new FakeSettingsTransport();
    const session = createSession(transport);

    for (let mount = 0; mount < 2; mount += 1) {
      const mounted = render(SettingsShellHarness, {
        props: { session },
      });
      await mounted.findByTestId("consumer-page");
      await Promise.resolve(mounted.unmount());
      await session.stop();
      expect(transport.activeListenerCount()).toBe(0);
      expect(session.status.kind).toBe("idle");
    }
    expect(transport.unlistenCount).toBe(4);
  });
});
