/**
 * Coalesce concurrent async operations that share a key inside one process.
 * This reduces duplicate work in a single server/browser instance; durable
 * cross-process idempotency still requires a database constraint.
 */
export class KeyedSingleFlight {
  private readonly inFlight = new Map<string, Promise<unknown>>();

  async run<T>(key: string, task: () => Promise<T>): Promise<{ value: T; shared: boolean }> {
    const existing = this.inFlight.get(key);
    if (existing) {
      const value = (await existing) as T;
      return { value, shared: true };
    }

    const promise = Promise.resolve().then(task);
    this.inFlight.set(key, promise);
    try {
      const value = await promise;
      return { value, shared: false };
    } finally {
      if (this.inFlight.get(key) === promise) this.inFlight.delete(key);
    }
  }
}
