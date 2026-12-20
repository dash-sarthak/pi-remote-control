/**
 * The phone's own storage, as the client sees it: a persistent key-value
 * store of structured-cloneable values. The app gives it IndexedDB in the
 * WebView (`apps/android/assets/indexeddb-store.js`); tests and hosts
 * without storage use {@link MemoryStore}.
 */
export interface LocalStore {
  /** The value at `key`, or `undefined` when there is none. */
  get(key: string): Promise<unknown>;
  /** Stores `value` at `key`, replacing what was there. */
  put(key: string, value: unknown): Promise<void>;
  /** Removes `key`; removing a missing key is not an error. */
  delete(key: string): Promise<void>;
  /** Every key that starts with `prefix`, in no particular order. */
  keys(prefix: string): Promise<string[]>;
}

/**
 * A {@link LocalStore} in memory: lost with the process. Values are copied
 * in and out (`structuredClone`), as IndexedDB copies them, so a caller
 * cannot change what is stored by changing what it put or got.
 */
export class MemoryStore implements LocalStore {
  private readonly values = new Map<string, unknown>();

  /** @inheritdoc */
  get(key: string): Promise<unknown> {
    return Promise.resolve(
      this.values.has(key) ? structuredClone(this.values.get(key)) : undefined,
    );
  }

  /** @inheritdoc */
  put(key: string, value: unknown): Promise<void> {
    this.values.set(key, structuredClone(value));
    return Promise.resolve();
  }

  /** @inheritdoc */
  delete(key: string): Promise<void> {
    this.values.delete(key);
    return Promise.resolve();
  }

  /** @inheritdoc */
  keys(prefix: string): Promise<string[]> {
    return Promise.resolve([...this.values.keys()].filter((key) => key.startsWith(prefix)));
  }
}
