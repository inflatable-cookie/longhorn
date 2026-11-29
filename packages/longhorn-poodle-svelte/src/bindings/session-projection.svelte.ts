import { StartStop } from "./start-stop.ts";

interface ObservableController {
  observe(listener: () => void): () => void;
  start(): Promise<void>;
  stop(): Promise<void>;
  restart(): Promise<void>;
}

export class SessionProjection<Projection> {
  readonly #controller: ObservableController;
  readonly #unobserve: () => void;
  readonly #observers = new Set<() => void>();
  readonly #lifetime = new StartStop();
  #current: Projection;
  #retryFailure = $state.raw<{ readonly kind: "failed"; readonly error: unknown }>();

  constructor(controller: ObservableController, project: () => Projection) {
    this.#controller = controller;
    this.#current = $state.raw(project());
    this.#unobserve = controller.observe(() => {
      this.#current = project();
      this.#notify();
    });
  }

  get current(): Projection {
    return this.#current;
  }

  get retryFailure() {
    return this.#retryFailure;
  }

  observe(observer: () => void): () => void {
    this.#observers.add(observer);
    return () => this.#observers.delete(observer);
  }

  #setRetryFailure(
    failure: { readonly kind: "failed"; readonly error: unknown } | undefined,
  ): void {
    if (this.#retryFailure !== failure) {
      this.#retryFailure = failure;
      this.#notify();
    }
  }

  #notify(): void {
    for (const observer of this.#observers) {
      observer();
    }
  }

  start(): Promise<void> {
    return this.#lifetime.start(() => {
      this.#setRetryFailure(undefined);
      return this.#controller.start();
    }, true);
  }

  stop(): Promise<void> {
    this.#setRetryFailure(undefined);
    return this.#lifetime.stop(() => this.#controller.stop());
  }

  async retry(previousError: unknown): Promise<void> {
    this.#setRetryFailure(undefined);
    const teardown = this.#lifetime.stop(async () => {
      try {
        await this.#controller.stop();
      } catch (error) {
        // A checked subscription may repeat its startup failure at teardown.
        if (!Object.is(error, previousError)) {
          throw error;
        }
      }
    });
    const start = this.#lifetime.start(() => {
      this.#setRetryFailure(undefined);
      return this.#controller.restart();
    }, true);
    const generation = this.#lifetime.generation;
    try {
      await Promise.all([teardown, start]);
    } catch (error) {
      if (generation === this.#lifetime.generation) {
        this.#setRetryFailure({ kind: "failed", error });
      }
      throw error;
    }
  }

  async dispose(): Promise<void> {
    this.#unobserve();
    await this.stop();
  }
}
