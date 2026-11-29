import { describe, expect, test } from "bun:test";

import { NotificationController } from "../../src/notifications/controller.ts";
import type { NotificationActionExecutor } from "../../src/notifications/controller.ts";
import type {
  NotificationChangedEvent,
  NotificationMutationCommand,
  NotificationSnapshot,
  NotificationSnapshotQuery,
} from "../../src/notifications/generated/protocol.ts";
import type { NotificationPort, NotificationUnlisten } from "../../src/notifications/ports.ts";
import { cloned, fixture } from "./support.ts";

class LivePort implements NotificationPort {
  readonly listeners = new Set<(event: unknown) => void>();
  readonly mutations: Array<NotificationMutationCommand> = [];
  snapshotValue = cloned(fixture.mutationResults[0]!.snapshot);
  unlistenCount = 0;
  request = 0;

  async snapshot(query: NotificationSnapshotQuery): Promise<unknown> {
    return { requestId: query.requestId, snapshot: cloned(this.snapshotValue) };
  }

  async mutate(command: NotificationMutationCommand): Promise<unknown> {
    this.mutations.push(command);
    const template =
      command.kind === "markSeen" ? fixture.mutationResults[1]! : fixture.mutationResults[2]!;
    const result = { ...cloned(template), requestId: command.requestId };
    this.publish(
      result.snapshot,
      command.requestId,
      command.kind === "markSeen" ? "seen" : "dismissed",
    );
    return result;
  }

  listen(listener: (event: unknown) => void): NotificationUnlisten {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      this.unlistenCount += 1;
    };
  }

  nextRequestId(): string {
    this.request += 1;
    return `request:renderer-${this.request}`;
  }

  publish(
    snapshot: NotificationSnapshot,
    requestId = "request:external",
    kind: NotificationChangedEvent["kind"] = "added",
  ): void {
    const previous = this.snapshotValue.ledgerRevision;
    this.snapshotValue = cloned(snapshot);
    const event: NotificationChangedEvent = {
      protocolVersion: 1,
      requestId,
      authority: snapshot.authority,
      previousLedgerRevision: previous,
      committedLedgerRevision: snapshot.ledgerRevision,
      affectedNotificationIds: snapshot.page.records.map((record) => record.notificationId),
      kind,
    };
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}

describe("notification controller", () => {
  test("restarts its subscription after a snapshot failure", async () => {
    const port = new LivePort();
    const load = port.snapshot.bind(port);
    let first = true;
    port.snapshot = async (query) => {
      if (first) {
        first = false;
        throw new Error("load");
      }
      return load(query);
    };
    const controller = new NotificationController({ port });
    await controller.start();
    expect(controller.status.kind).toBe("failed");
    await controller.restart();
    expect(controller.status.kind).toBe("ready");
    await controller.stop();
  });

  test("a mutation that settles after stop leaves the renderer empty", async () => {
    let complete!: () => void;
    const gate = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const port = new (class extends LivePort {
      override async mutate(command: NotificationMutationCommand): Promise<unknown> {
        await gate;
        return super.mutate(command);
      }
    })();
    const controller = new NotificationController({ port });
    await controller.start();

    const mutation = controller.markSeen("notification:scan");
    expect(controller.isPending("notification:scan", "markSeen")).toBeTrue();
    await controller.stop();
    complete();
    expect((await mutation).status).toBe("committed");

    expect(controller.status).toEqual({ kind: "idle" });
    expect(controller.snapshot).toBeUndefined();
    expect(controller.records).toEqual([]);
    expect(controller.pendingCommands).toEqual([]);
  });

  test("public reads and command results cannot modify controller state", async () => {
    const port = new LivePort();
    const controller = new NotificationController({ port });
    await controller.start();
    controller.select("notification:scan");

    expect(Reflect.set(controller, "status", { kind: "idle" })).toBeFalse();
    expect(Reflect.set(controller, "selectedNotificationId", "notification:unknown")).toBeFalse();
    expect("pending" in controller).toBeFalse();
    expect("subscription" in controller).toBeFalse();

    const [record] = controller.records;
    const selected = controller.selected;
    const view = controller.snapshot;
    expect(record && selected && view).toBeDefined();
    record!.draft.title = "Edited renderer copy";
    selected!.readState = "seen";
    view!.page.records.length = 0;
    expect(controller.selected?.readState).toBe("unseen");
    expect(controller.records[0]?.draft.title).toBe(
      port.snapshotValue.page.records[0]?.draft.title,
    );
    expect(controller.snapshot?.page.records).toHaveLength(1);

    const result = await controller.markSeen("notification:scan");
    result.snapshot.page.records.length = 0;
    expect(controller.snapshot?.page.records).toHaveLength(1);
    expect(controller.selected?.readState).toBe("seen");
    await controller.stop();
  });

  test("two renderer instances reconcile seen mutations without shared state", async () => {
    const port = new LivePort();
    const first = new NotificationController({ port });
    const second = new NotificationController({ port });
    await Promise.all([first.start(), second.start()]);
    expect(first.records[0]?.readState).toBe("unseen");
    expect(second.records[0]?.readState).toBe("unseen");

    await first.markSeen("notification:scan");
    await eventually(() => second.records[0]?.readState === "seen");
    expect(first.records[0]?.readState).toBe("seen");
    expect(second.records[0]?.readState).toBe("seen");
    expect(first).not.toBe(second);

    await first.dismiss("notification:scan");
    await eventually(() => second.records.length === 0);
    expect(first.records).toEqual([]);
    expect(second.records).toEqual([]);
    await Promise.all([first.stop(), second.stop()]);
  });

  test("toast dismissal is local while retained truth survives remount", async () => {
    const port = new LivePort();
    const first = new NotificationController({ port, toast: { select: () => true } });
    await first.start();
    expect(first.toasts).toEqual([]);
    port.publish(withNewRecord(port.snapshotValue));
    await eventually(() => first.toasts.length === 1);
    const toastId = first.toasts[0]!.id;
    first.dismissToast(toastId);
    expect(first.toasts).toEqual([]);
    expect(first.records.map((record) => record.notificationId)).toContain("notification:new");
    expect(port.mutations).toEqual([]);
    await first.stop();

    const remounted = new NotificationController({ port, toast: { select: () => true } });
    await remounted.start();
    expect(remounted.records.map((record) => record.notificationId)).toContain("notification:new");
    expect(remounted.toasts).toEqual([]);
    await remounted.stop();
  });

  test("semantic action admission is evaluated at invocation time", async () => {
    const port = new LivePort();
    let admitted = true;
    const decisions: Array<boolean> = [];
    const actions: NotificationActionExecutor = {
      admitAndExecute: async () => {
        decisions.push(admitted);
        if (!admitted) {
          throw new Error("action no longer admitted");
        }
      },
    };
    const controller = new NotificationController({ port, toast: { select: () => true }, actions });
    await controller.start();
    port.publish(withNewRecord(port.snapshotValue));
    await eventually(() => controller.toasts.length === 1);
    admitted = false;
    await expect(controller.invokeAction("notification:new", "action:open-result")).rejects.toThrow(
      "action no longer admitted",
    );
    expect(decisions).toEqual([false]);
    expect(controller.records.map((record) => record.notificationId)).toContain("notification:new");
    await controller.stop();
  });

  test("teardown unregisters exactly once and reloads authority", async () => {
    const port = new LivePort();
    const controller = new NotificationController({ port });
    await controller.start();
    expect(port.listeners.size).toBe(1);
    await controller.stop();
    expect(port.listeners.size).toBe(0);
    expect(port.unlistenCount).toBe(1);
    await controller.start();
    expect(controller.records).toHaveLength(1);
    await controller.stop();
    expect(port.unlistenCount).toBe(2);
  });
});

function withNewRecord(snapshot: NotificationSnapshot): NotificationSnapshot {
  const next = cloned(snapshot);
  const source = cloned(next.page.records[0]!);
  next.ledgerRevision += 1;
  source.notificationId = "notification:new";
  source.sequence += 1;
  source.lastChangedLedgerRevision = next.ledgerRevision;
  source.draft.title = "New notification";
  source.readState = "unseen";
  next.page.records.unshift(source);
  next.page.totalCount += 1;
  next.retainedCount += 1;
  next.unseenCount += 1;
  return next;
}

async function eventually(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (predicate()) {
      return;
    }
    await Promise.resolve();
  }
  throw new Error("condition did not become true");
}
