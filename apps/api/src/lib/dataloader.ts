/**
 * Minimal per-request microtask batch loader to prevent GraphQL N+1 resolver queries
 * without introducing an external dependency.
 */
export class BatchLoader<K, V> {
  private readonly cache = new Map<string, Promise<V>>();
  private queue: Array<{
    key: K;
    keyStr: string;
    resolve: (value: V) => void;
    reject: (reason: unknown) => void;
  }> = [];
  private scheduled = false;

  constructor(
    private readonly batchFn: (keys: K[]) => Promise<V[]>,
    private readonly keyFn: (key: K) => string = (k) => String(k),
  ) {}

  /** Enqueues a key for microtask batch execution and caches its promise per request. */
  load(key: K): Promise<V> {
    const keyStr = this.keyFn(key);
    const existing = this.cache.get(keyStr);
    if (existing) {
      return existing;
    }

    const promise = new Promise<V>((resolve, reject) => {
      this.queue.push({ key, keyStr, resolve, reject });
      if (!this.scheduled) {
        this.scheduled = true;
        queueMicrotask(() => {
          void this.flush();
        });
      }
    });

    this.cache.set(keyStr, promise);
    return promise;
  }

  private async flush(): Promise<void> {
    const batch = this.queue;
    this.queue = [];
    this.scheduled = false;
    if (batch.length === 0) return;

    try {
      const results = await this.batchFn(batch.map((item) => item.key));
      if (results.length !== batch.length) {
        throw new Error(
          `BatchLoader length mismatch: expected ${batch.length}, got ${results.length}`,
        );
      }
      batch.forEach((item, index) => {
        // eslint-disable-next-line security/detect-object-injection
        item.resolve(results[index]!);
      });
    } catch (error) {
      for (const item of batch) {
        item.reject(error);
      }
    }
  }
}
