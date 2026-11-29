import { describe, expect, test } from "bun:test";
import {
  LICENCE_PROTOCOL_VERSION,
  LicenceClient,
  LicenceController,
  LicenceControllerUnavailableError,
  LicenceValidationError,
  SerializedLicencePort,
  assertLicenceOutcome,
  assertLicenceSnapshot,
  createDirectLicencePort,
} from "../../src/licence/index.ts";
import type {
  HeldLicenceProjection,
  LicenceOutcomeProjection,
  LicencePort,
  LicenceSnapshot,
  LicenceUsabilityProjection,
} from "../../src/licence/index.ts";

function held(overrides: Partial<HeldLicenceProjection> = {}): HeldLicenceProjection {
  return {
    product: "longhorn",
    usability: { state: "active" },
    trustBasis: { kind: "offlineSignature" },
    entitlements: [{ id: "pro", atMost: null }],
    seats: [],
    useUntil: null,
    updateUntil: null,
    ...overrides,
  };
}

function snapshot(licence: HeldLicenceProjection | null = held()): LicenceSnapshot {
  return {
    protocolVersion: LICENCE_PROTOCOL_VERSION,
    authorityEpoch: 2,
    licence,
  };
}

function committed(value: LicenceSnapshot = snapshot()): LicenceOutcomeProjection {
  return { status: "committed", snapshot: value };
}

class Port implements LicencePort {
  constructor(
    private state: LicenceSnapshot = snapshot(),
    private outcome: () => LicenceOutcomeProjection = () => committed(this.state),
  ) {}
  async snapshot(): Promise<unknown> {
    return this.state;
  }
  async activate(): Promise<unknown> {
    return this.outcome();
  }
  async deactivate(): Promise<unknown> {
    return this.outcome();
  }
  async refresh(): Promise<unknown> {
    return this.outcome();
  }
  async releaseSeat(): Promise<unknown> {
    return this.outcome();
  }
  async renameSeat(): Promise<unknown> {
    return this.outcome();
  }
  async listen(_listener: (event: unknown) => void): Promise<() => void> {
    return () => {};
  }
}

describe("licence validation", () => {
  test("a held and an unlicensed snapshot both pass", () => {
    expect(() => assertLicenceSnapshot(snapshot())).not.toThrow();
    expect(() => assertLicenceSnapshot(snapshot(null))).not.toThrow();
  });

  test("an unknown key is rejected", () => {
    expect(() => assertLicenceSnapshot({ ...snapshot(), extra: 1 })).toThrow(
      LicenceValidationError,
    );
  });

  test("a surplus key on a usability variant is rejected", () => {
    const usability = { state: "active", at: 1 } as unknown as LicenceUsabilityProjection;
    expect(() => assertLicenceSnapshot(snapshot(held({ usability })))).toThrow(
      LicenceValidationError,
    );
  });

  /**
   * The rule the whole domain rests on. A projection that carried a token,
   * signature or key id must fail at the boundary rather than reach a surface
   * that might display it.
   */
  test("credential material anywhere in a projection is refused", () => {
    for (const key of ["token", "signature", "keyId", "credential", "clientSecret"]) {
      const poisoned = { ...snapshot(), licence: { ...held(), [key]: "x" } };
      expect(() => assertLicenceSnapshot(poisoned)).toThrow(LicenceValidationError);
    }
  });

  /**
   * `clockRefused` carries no timestamp, and must not be given one. A licence
   * refused because the machine clock moved is not expired.
   */
  test("clock refused is distinct from every expiry state", () => {
    expect(() =>
      assertLicenceSnapshot(snapshot(held({ usability: { state: "clockRefused" } }))),
    ).not.toThrow();
    const dated = { state: "clockRefused", at: 10 } as unknown as LicenceUsabilityProjection;
    expect(() => assertLicenceSnapshot(snapshot(held({ usability: dated })))).toThrow(
      LicenceValidationError,
    );
  });

  /**
   * `atMost` is `u64` in Rust and was binding as `bigint`, which `JSON.parse`
   * never produces — the type described a wire that could not occur. It is
   * annotated as `number | null` now, and this is what would catch a
   * regression.
   */
  test("an entitlement bound is a plain number or absent", () => {
    expect(() =>
      assertLicenceSnapshot(snapshot(held({ entitlements: [{ id: "seats", atMost: 5 }] }))),
    ).not.toThrow();
    expect(() =>
      assertLicenceSnapshot(snapshot(held({ entitlements: [{ id: "pro", atMost: null }] }))),
    ).not.toThrow();
  });

  test("a rejection carries a known code and the state as it remains", () => {
    const outcome: LicenceOutcomeProjection = {
      status: "rejected",
      code: "noSeatsFree",
      snapshot: snapshot(),
    };
    expect(() => assertLicenceOutcome(outcome)).not.toThrow();
    expect(() => assertLicenceOutcome({ ...outcome, code: "invented" })).toThrow(
      LicenceValidationError,
    );
  });
});

describe("licence client", () => {
  test("an outbound credential is validated before it is sent", async () => {
    const client = new LicenceClient(new Port());

    await expect(
      client.activate({
        protocolVersion: LICENCE_PROTOCOL_VERSION,
        authorityEpoch: 2,
        credential: { kind: "key", key: "" },
        label: null,
      }),
    ).rejects.toThrow(LicenceValidationError);
  });

  test("a malformed reply is refused rather than returned", async () => {
    const port = createDirectLicencePort({
      snapshot: async () => ({ nonsense: true }),
      activate: async () => committed(),
      deactivate: async () => committed(),
      refresh: async () => committed(),
      releaseSeat: async () => committed(),
      renameSeat: async () => committed(),
    });

    await expect(new LicenceClient(port).snapshot()).rejects.toThrow(LicenceValidationError);
  });

  test("the serialized port survives a structured-clone round trip", async () => {
    await expect(
      new LicenceClient(new SerializedLicencePort(new Port())).snapshot(),
    ).resolves.toEqual(snapshot());
  });
});

async function ready(state: LicenceSnapshot): Promise<LicenceController> {
  const controller = new LicenceController({ port: new Port(state) });
  await controller.start();
  return controller;
}

describe("licence controller", () => {
  test("restarts its subscription after a snapshot failure", async () => {
    const port = new Port();
    const load = port.snapshot.bind(port);
    let first = true;
    port.snapshot = async () => {
      if (first) {
        first = false;
        throw new Error("load");
      }
      return load();
    };
    const controller = new LicenceController({ port });
    await controller.start();
    expect(controller.status.kind).toBe("failed");
    await controller.restart();
    expect(controller.status.kind).toBe("ready");
    await controller.stop();
  });

  test("an event received during registration can fail and close the subscription", async () => {
    let disposed = 0;
    const port = new (class extends Port {
      override async listen(listener: (event: unknown) => void) {
        expect(() => listener({ authorityEpoch: "invalid" })).not.toThrow();
        return () => {
          disposed += 1;
        };
      }
    })();
    const controller = new LicenceController({ port });
    await controller.start();

    expect(controller.status).toEqual({
      kind: "failed",
      error: expect.any(LicenceValidationError),
    });
    expect(disposed).toBe(1);
    await controller.stop();
    expect(disposed).toBe(1);
  });

  test("refresh after stop leaves the controller idle", async () => {
    const port = new Port();
    const controller = new LicenceController({ port });
    await controller.start();
    const current = controller.snapshot;
    await controller.stop();
    port.snapshot = async () => snapshot(null);
    await controller.refresh();

    expect(controller.status).toEqual({ kind: "idle" });
    expect(controller.snapshot).toBe(current);
  });

  test("an asynchronous unlisten failure leaves the controller idle", async () => {
    const failure = new Error("licence unlisten failed");
    let disposed = 0;
    const port = new (class extends Port {
      override async listen() {
        return async () => {
          disposed += 1;
          throw failure;
        };
      }
    })();
    const controller = new LicenceController({ port });
    await controller.start();

    await expect(controller.stop()).rejects.toBe(failure);
    expect(controller.status).toEqual({ kind: "idle" });
    await controller.stop();
    expect(disposed).toBe(1);
  });

  test("a late licence refresh cannot restore a deactivated licence", async () => {
    const initial = snapshot();
    const deactivated = snapshot(null);
    let resolveRefresh!: (state: LicenceSnapshot) => void;
    const slow = new Promise<LicenceSnapshot>((resolve) => {
      resolveRefresh = resolve;
    });
    const port = new Port(initial, () => committed(deactivated));
    const controller = new LicenceController({ port });
    await controller.start();
    port.snapshot = () => slow;

    const refresh = controller.refresh();
    expect(await controller.deactivate()).toEqual(committed(deactivated));
    resolveRefresh(initial);
    await refresh;

    expect(controller.snapshot).toEqual(deactivated);
    expect(controller.activated).toBeFalse();
    await controller.stop();
  });

  test("start reads the snapshot and reports ready", async () => {
    const controller = await ready(snapshot());

    expect(controller.status).toEqual({ kind: "ready" });
    expect(controller.activated).toBeTrue();
    expect(controller.usable).toBeTrue();
  });

  test("unlicensed is the absence of a licence, not a usability state", async () => {
    const controller = await ready(snapshot(null));

    expect(controller.activated).toBeFalse();
    expect(controller.usability).toBeUndefined();
    expect(controller.attention).toBe("actionable");
  });

  /**
   * Card 158 step 6. A renewal that has not yet succeeded, inside its lease,
   * is a backend outage rather than the customer's problem — and raising it
   * turns an outage into a support ticket from someone who has already paid.
   */
  test("an in-lease renewal failure asks for no attention", async () => {
    const controller = await ready(
      snapshot(held({ usability: { state: "inGrace", until: 5000 } })),
    );

    expect(controller.usable).toBeTrue();
    expect(controller.attention).toBe("none");
  });

  test("an expired use window is actionable", async () => {
    const controller = await ready(
      snapshot(held({ usability: { state: "useWindowExpired", at: 5000 } })),
    );

    expect(controller.usable).toBeFalse();
    expect(controller.attention).toBe("actionable");
  });

  /**
   * Card 158 step 5. "Your subscription lapsed" and "your updates lapsed but
   * the app keeps working" are different sentences, so they are different
   * reads. A perpetual licence past its update window is informational, never
   * an error.
   */
  test("the two windows are separate reads", async () => {
    const controller = await ready(snapshot(held({ useUntil: 9000, updateUntil: 1000 })));

    expect(controller.useUntil).toBe(9000);
    expect(controller.updateUntil).toBe(1000);
    expect(controller.usable).toBeTrue();
    expect(controller.attention).toBe("informational");
  });

  test("entitlements are opaque ids with optional bounds", async () => {
    const controller = await ready(
      snapshot(
        held({
          entitlements: [
            { id: "pro", atMost: null },
            { id: "seats", atMost: 5 },
          ],
        }),
      ),
    );

    expect(controller.entitlements).toEqual(["pro", "seats"]);
    expect(controller.holds("pro")).toBeTrue();
    expect(controller.holds("absent")).toBeFalse();
    expect(controller.limit("seats")).toBe(5);
    expect(controller.limit("pro")).toBeUndefined();
  });

  test("a transport failure returns its error and clears the previous rejection", async () => {
    let refuse = true;
    let fail = false;
    const transportError = new Error("connection lost");
    const controller = new LicenceController({
      port: new Port(snapshot(), () => {
        if (fail) {
          throw transportError;
        }
        return refuse ? { status: "rejected", code: "revoked", snapshot: snapshot() } : committed();
      }),
    });
    await controller.start();

    const rejected = await controller.deactivate();
    expect(rejected).toEqual({ status: "rejected", code: "revoked", snapshot: snapshot() });
    expect(controller.lastRejection).toBe("revoked");

    refuse = false;
    fail = true;
    const failed = await controller.refreshLease();
    expect(failed).toEqual({ status: "failed", error: transportError });
    expect(controller.status).toEqual({ kind: "failed", error: transportError });
    expect(controller.lastRejection).toBeUndefined();
  });

  test("a committed command returns its snapshot", async () => {
    const expected = snapshot();
    const controller = await ready(expected);

    await expect(controller.refreshLease()).resolves.toEqual({
      status: "committed",
      snapshot: expected,
    });
  });

  test("a command before the first read fails saying so", async () => {
    const port = new Port();
    port.snapshot = () => new Promise(() => {});
    const controller = new LicenceController({ port });
    void controller.start();
    await Promise.resolve();

    await controller.deactivate();

    expect(controller.status.kind).toBe("failed");
    expect(String((controller.status as { error: unknown }).error)).toContain("has not been read");
    await controller.stop();
  });

  test.each([
    ["activate", (c: LicenceController) => c.activate({ kind: "key", key: "AAAA" })],
    ["deactivate", (c: LicenceController) => c.deactivate()],
    ["refreshLease", (c: LicenceController) => c.refreshLease()],
    ["releaseSeat", (c: LicenceController) => c.releaseSeat("machine:2")],
    ["renameSeat", (c: LicenceController) => c.renameSeat("machine:2", "Desk")],
  ])("%s on a stopped controller sends nothing and leaves it idle", async (_name, run) => {
    let sent = 0;
    const port = new (class extends Port {
      override async deactivate() {
        sent += 1;
        return committed();
      }
    })();
    const controller = new LicenceController({ port });
    await controller.start();
    await controller.stop();
    let notifications = 0;
    controller.observe(() => {
      notifications += 1;
    });

    await expect(run(controller)).resolves.toEqual({
      status: "failed",
      error: expect.any(LicenceControllerUnavailableError),
    });
    expect(controller.status).toEqual({ kind: "idle" });
    expect(controller.pending).toBe(false);
    expect(notifications).toBe(0);
    expect(sent).toBe(0);
  });

  /**
   * Card 199, and the answer to "I got a new laptop": free the seats that are
   * not this one, without a support conversation.
   */
  test("the seats that are not this machine are the ones a release would free", async () => {
    const controller = await ready(
      snapshot(
        held({
          seats: [
            { machineId: "m-this-one-is-sixteen", label: "Studio iMac", thisMachine: true },
            { machineId: "m-the-old-macbook-16", label: null, thisMachine: false },
            { machineId: "m-a-third-machine-16", label: "Loaner", thisMachine: false },
          ],
        }),
      ),
    );

    expect(controller.seats).toHaveLength(3);
    expect(controller.otherSeats.map((seat) => seat.machineId)).toEqual([
      "m-the-old-macbook-16",
      "m-a-third-machine-16",
    ]);
  });

  /**
   * An empty list is "the authority does not account for seats", which is a
   * different state from a licence with one seat. Neither is an absence of
   * information, which is why `seats` is not optional.
   */
  test("no seat accounting is an empty list, not an absent one", async () => {
    const controller = await ready(snapshot(held()));

    expect(controller.seats).toEqual([]);
    expect(controller.otherSeats).toEqual([]);
  });

  /** A label is the customer's word, and absent reads as unnamed. */
  test("a seat may carry no label", async () => {
    const controller = await ready(
      snapshot(
        held({ seats: [{ machineId: "m-unnamed-machine-16", label: null, thisMachine: true }] }),
      ),
    );

    expect(controller.seats[0]?.label).toBeNull();
  });

  /** Renaming follows activation's label rules: the customer's word, and null
   * clears back to unnamed. An empty string is refused before any round trip
   * -- a mistake wearing null's clothes. */
  test("renaming a seat validates the label before it is sent", async () => {
    const controller = await ready(snapshot());

    await controller.renameSeat("m-the-old-macbook-16", "Studio");
    expect(controller.status).toEqual({ kind: "ready" });

    await controller.renameSeat("m-the-old-macbook-16", null);
    expect(controller.status).toEqual({ kind: "ready" });

    await expect(
      new LicenceClient(new Port()).renameSeat({
        protocolVersion: LICENCE_PROTOCOL_VERSION,
        authorityEpoch: 2,
        machineId: "m-the-old-macbook-16",
        label: "",
      }),
    ).rejects.toThrow(LicenceValidationError);
  });
});
