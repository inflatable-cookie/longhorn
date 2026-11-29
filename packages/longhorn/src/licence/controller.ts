import { ControllerLifecycle } from "../core/controller-lifecycle.ts";
import { LicenceClient } from "./client.ts";
import { LICENCE_PROTOCOL_VERSION } from "./generated/protocol.ts";
import type {
  HeldLicenceProjection,
  LicenceCredentialProjection,
  LicenceOutcomeProjection,
  LicenceRejectionCode,
  LicenceSeatProjection,
  LicenceSnapshot,
  LicenceTrustBasisProjection,
  LicenceUsabilityProjection,
} from "./generated/protocol.ts";
import type { LicencePort } from "./ports.ts";

export type LicenceControllerStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready" }
  | { readonly kind: "failed"; readonly error: unknown };

export interface LicenceControllerOptions {
  readonly port: LicencePort;
}

export type LicenceCommandOutcome =
  | { readonly status: "committed"; readonly snapshot: LicenceSnapshot }
  | {
      readonly status: "rejected";
      readonly snapshot: LicenceSnapshot;
      readonly code: LicenceRejectionCode;
    }
  | { readonly status: "failed"; readonly error: unknown };

/**
 * What the operator should be told, if anything.
 *
 * A predicate rather than a rendering, and Longhorn's rather than a surface's,
 * for the same reason `UpdateController.presence` is: deriving it means
 * reading five usability states against a trust basis and two windows, and two
 * surfaces deriving it separately would disagree.
 *
 * - `none` — nothing to say. Includes an in-lease renewal that has not yet
 *   succeeded, which is the one this exists to get right.
 * - `informational` — worth showing where the operator is already looking, not
 *   worth interrupting for.
 * - `actionable` — the operator must do something or lose access.
 */
export type LicenceAttention = "none" | "informational" | "actionable";

/**
 * Holds licence state for a surface.
 *
 * Reports entitlement; never enforces. What a missing entitlement *does* is
 * the application's decision, which is contract 019's line and the reason this
 * exposes state rather than permissions.
 */
export class LicenceController {
  readonly #client: LicenceClient;
  readonly #observers = new Set<() => void>();
  #status: LicenceControllerStatus = { kind: "idle" };
  #snapshot?: LicenceSnapshot;
  #lastRejection: LicenceRejectionCode | undefined;
  readonly #lifecycle = new ControllerLifecycle();
  #commandSequence = 0;
  #refreshRevision = 0;
  #pending = false;

  constructor(options: LicenceControllerOptions) {
    this.#client = new LicenceClient(options.port);
  }

  get status(): LicenceControllerStatus {
    return this.#lifecycle.eventFailure ?? this.#status;
  }
  get snapshot(): LicenceSnapshot | undefined {
    return this.#snapshot;
  }
  get licence(): HeldLicenceProjection | undefined {
    return this.#snapshot?.licence ?? undefined;
  }
  get usability(): LicenceUsabilityProjection | undefined {
    return this.licence?.usability;
  }
  get trustBasis(): LicenceTrustBasisProjection | undefined {
    return this.licence?.trustBasis;
  }
  get pending(): boolean {
    return this.#pending;
  }
  /** The latest refusal, cleared as soon as the next command starts. */
  get lastRejection(): LicenceRejectionCode | undefined {
    return this.#lastRejection;
  }

  /** Whether a licence is held at all. Absence is not a usability state. */
  get activated(): boolean {
    return this.licence !== undefined;
  }

  /** Whether the software may be used. Grace counts, which is its point. */
  get usable(): boolean {
    const state = this.usability?.state;
    return state === "active" || state === "inGrace";
  }

  /**
   * When use stops being permitted, and when updates stop being covered.
   *
   * Two reads rather than one, because they are two different sentences. "Your
   * subscription lapsed" and "your updates lapsed but the app keeps working"
   * are not the same message, and conflating them on a perpetual licence reads
   * as the application breaking.
   */
  get useUntil(): number | undefined {
    return this.licence?.useUntil ?? undefined;
  }
  get updateUntil(): number | undefined {
    return this.licence?.updateUntil ?? undefined;
  }

  /** Entitlement ids held, opaque by design. Longhorn enumerates no features. */
  get entitlements(): ReadonlyArray<string> {
    return this.licence?.entitlements.map((entitlement) => entitlement.id) ?? [];
  }

  /** Whether an entitlement is held. The application decides what that means. */
  holds(id: string): boolean {
    return this.licence?.entitlements.some((entitlement) => entitlement.id === id) ?? false;
  }

  /** The bound on an entitlement, or `undefined` for unlimited or unheld. */
  limit(id: string): number | undefined {
    return (
      this.licence?.entitlements.find((entitlement) => entitlement.id === id)?.atMost ?? undefined
    );
  }

  /**
   * What to tell the operator.
   *
   * `inGrace` is deliberately `none`. A renewal that has not yet succeeded,
   * inside its lease, is a backend outage rather than the customer's problem —
   * and a surface that raises it turns an outage into a support ticket from
   * someone who has already paid.
   *
   * `clockRefused` is `actionable` and is not an expiry. The remedy is to fix
   * the clock, and a surface that showed it as expired would send the operator
   * to buy something they already own.
   */
  get attention(): LicenceAttention {
    if (!this.activated) {
      return "actionable";
    }
    switch (this.usability?.state) {
      case "active":
      case "inGrace":
        break;
      case "useWindowExpired":
      case "leaseLapsed":
      case "clockRefused":
        return "actionable";
      default:
        return "none";
    }
    // Usable, but updates are no longer covered. Worth saying where the
    // operator is already looking; not worth interrupting for, because
    // nothing stops working.
    return this.updateUntil !== undefined ? "informational" : "none";
  }

  observe(observer: () => void): () => void {
    this.#observers.add(observer);
    return () => this.#observers.delete(observer);
  }

  start(): Promise<void> {
    return this.#lifecycle.start({
      loading: () => this.#setStatus({ kind: "loading" }),
      connect: async ({ isCurrent, own, reportFailure }) => {
        const unlisten = await this.#client.listen(() => {
          if (isCurrent()) {
            void this.refresh();
          }
        }, reportFailure);
        await own(unlisten);
        if (isCurrent()) {
          await this.refresh();
        }
      },
      failed: (error) => this.#setStatus({ kind: "failed", error }),
    });
  }

  /** Replaces the current subscription, including after a reported failure. */
  async restart(): Promise<void> {
    const status = this.status;
    const stopping = this.stop();
    const revision = this.#lifecycle.revision;
    try {
      await stopping;
    } catch (error) {
      // Disposal can repeat the failure already reported by the subscription.
      if (status.kind !== "failed" || !Object.is(error, status.error)) {
        throw error;
      }
    }
    if (this.#lifecycle.revision === revision) {
      await this.start();
    }
  }

  stop(): Promise<void> {
    return this.#lifecycle.stop(() => {
      this.#pending = false;
      this.#setStatus({ kind: "idle" });
    });
  }

  async refresh(): Promise<void> {
    if (!this.#lifecycle.active) {
      return;
    }
    const lifecycle = this.#lifecycle.revision;
    const revision = ++this.#refreshRevision;
    const isCurrent = () =>
      this.#lifecycle.isCurrent(lifecycle) && revision === this.#refreshRevision;
    try {
      const snapshot = await this.#client.snapshot();
      if (!isCurrent()) {
        return;
      }
      this.#snapshot = snapshot;
      this.#setStatus({ kind: "ready" });
    } catch (error) {
      if (isCurrent()) {
        this.#setStatus({ kind: "failed", error });
      }
    }
  }

  /**
   * Every seat held under this licence, this machine included.
   *
   * Empty when the authority does not account for seats, which is a different
   * state from a licence with one seat.
   */
  get seats(): ReadonlyArray<LicenceSeatProjection> {
    return this.licence?.seats ?? [];
  }

  /** The seats that are not this machine — the ones a release would free. */
  get otherSeats(): ReadonlyArray<LicenceSeatProjection> {
    return this.seats.filter((seat) => !seat.thisMachine);
  }

  /**
   * Presents a credential for any supported activation route.
   *
   * `label` is what the customer calls this machine in the seat list, asked
   * for at the only moment it can be without inventing a settings screen.
   */
  async activate(
    credential: LicenceCredentialProjection,
    label: string | null = null,
  ): Promise<LicenceCommandOutcome> {
    return this.#command((client, epoch) =>
      client.activate({
        protocolVersion: LICENCE_PROTOCOL_VERSION,
        authorityEpoch: epoch,
        credential,
        label,
      }),
    );
  }

  /**
   * Releases another machine's seat.
   *
   * The answer to "I got a new laptop": free the seats that are not this one
   * without a support conversation. Separate from `deactivate`, which leaves
   * the machine you are sitting at.
   */
  async releaseSeat(machineId: string): Promise<LicenceCommandOutcome> {
    return this.#command((client, epoch) =>
      client.releaseSeat({
        protocolVersion: LICENCE_PROTOCOL_VERSION,
        authorityEpoch: epoch,
        machineId,
      }),
    );
  }

  /** Releases this machine's seat. */
  async deactivate(): Promise<LicenceCommandOutcome> {
    return this.#command((client, epoch) =>
      client.deactivate({ protocolVersion: LICENCE_PROTOCOL_VERSION, authorityEpoch: epoch }),
    );
  }

  /** Re-checks the lease now. */
  async refreshLease(): Promise<LicenceCommandOutcome> {
    return this.#command((client, epoch) =>
      client.refresh({ protocolVersion: LICENCE_PROTOCOL_VERSION, authorityEpoch: epoch }),
    );
  }

  /**
   * Renames a seat — this machine's or another's.
   *
   * `null` clears the label back to unnamed. The label stays the customer's
   * word: this is the one write that can change it after activation.
   */
  async renameSeat(machineId: string, label: string | null): Promise<LicenceCommandOutcome> {
    return this.#command((client, epoch) =>
      client.renameSeat({
        protocolVersion: LICENCE_PROTOCOL_VERSION,
        authorityEpoch: epoch,
        machineId,
        label,
      }),
    );
  }

  async #command(
    run: (client: LicenceClient, epoch: number) => Promise<LicenceOutcomeProjection>,
  ): Promise<LicenceCommandOutcome> {
    if (!this.#lifecycle.active) {
      // Nothing is sent and nothing is written: a stopped controller stays idle.
      return { status: "failed", error: new LicenceControllerUnavailableError() };
    }
    this.#lastRejection = undefined;
    const epoch = this.#snapshot?.authorityEpoch;
    if (epoch === undefined) {
      // Inventing one would have the authority refuse it as stale, which reads
      // as a protocol fault rather than as "nothing has been read yet".
      const error = new Error("licence state has not been read yet");
      this.#setStatus({ kind: "failed", error });
      return { status: "failed", error };
    }
    const commandSequence = ++this.#commandSequence;
    const lifecycle = this.#lifecycle.revision;
    this.#pending = true;
    this.#notify();
    try {
      const outcome = await run(this.#client, epoch);
      const result: LicenceCommandOutcome =
        outcome.status === "rejected"
          ? { status: "rejected", snapshot: outcome.snapshot, code: outcome.code }
          : { status: "committed", snapshot: outcome.snapshot };
      if (lifecycle === this.#lifecycle.revision && commandSequence === this.#commandSequence) {
        this.#refreshRevision += 1;
        this.#snapshot = outcome.snapshot;
        this.#lastRejection = result.status === "rejected" ? result.code : undefined;
        this.#setStatus({ kind: "ready" });
      }
      return result;
    } catch (error) {
      if (lifecycle === this.#lifecycle.revision && commandSequence === this.#commandSequence) {
        this.#refreshRevision += 1;
        this.#setStatus({ kind: "failed", error });
      }
      return { status: "failed", error };
    } finally {
      if (lifecycle === this.#lifecycle.revision && commandSequence === this.#commandSequence) {
        this.#pending = false;
        this.#notify();
      }
    }
  }

  #setStatus(status: LicenceControllerStatus): void {
    this.#status = status;
    this.#notify();
  }

  #notify(): void {
    for (const observer of this.#observers) {
      observer();
    }
  }
}

/** A command was issued outside a started lifetime. */
export class LicenceControllerUnavailableError extends Error {
  constructor() {
    super("licence controller is not started");
    this.name = "LicenceControllerUnavailableError";
  }
}
