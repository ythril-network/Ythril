/**
 * A small IndexedDB in memory for the layout store's specs (jsdom has none): databases of object stores that hold values by key, requests that
 * answer asynchronously, transactions that complete when no request is left, and the two ways a browser ends a connection that the layout store must
 * survive: the browser closing it (`closeFromOutside`, which calls `onclose`) and the page's own `close()` (which calls nothing, and after which
 * `transaction()` throws `InvalidStateError`). `versionChange` calls `onversionchange` as another tab's upgrade does.
 *
 * It is a fake of the browser, not of the store under test: the store runs unchanged over it.
 */

type Handler = ((event?: unknown) => void) | null;

/** One request: its result or error is set, then `onsuccess` or `onerror` is called, in a later task than the call that made it. */
class FakeRequest<T> {
  result!: T;
  error: DOMException | null = null;
  onsuccess: Handler = null;
  onerror: Handler = null;
  onupgradeneeded: Handler = null;
  onblocked: Handler = null;
}

class FakeTransaction {
  oncomplete: Handler = null;
  onerror: Handler = null;
  onabort: Handler = null;
  error: DOMException | null = null;
  private pending = 0;

  constructor(private readonly database: FakeDatabase, private readonly names: readonly string[]) {}

  objectStore(name: string): FakeObjectStore {
    if (!this.names.includes(name)) throw new DOMException(`${name} is not in this transaction`, 'NotFoundError');
    return new FakeObjectStore(this, this.database.stores.get(name) as Map<unknown, unknown>);
  }

  /** Run `work` against a store later and answer its result through a request; the transaction completes once nothing is pending. */
  request<T>(work: () => T): FakeRequest<T> {
    const req = new FakeRequest<T>();
    this.pending++;
    queueMicrotask(() => {
      req.result = work();
      req.onsuccess?.();
      this.pending--;
      setTimeout(() => { if (this.pending === 0) this.oncomplete?.(); }, 0);
    });
    return req;
  }
}

class FakeObjectStore {
  constructor(private readonly tx: FakeTransaction, private readonly values: Map<unknown, unknown>) {}
  get(key: unknown): FakeRequest<unknown> { return this.tx.request(() => this.values.get(key)); }
  put(value: unknown, key: unknown): FakeRequest<unknown> { return this.tx.request(() => { this.values.set(key, value); return key; }); }
  delete(key: unknown): FakeRequest<undefined> { return this.tx.request(() => { this.values.delete(key); return undefined; }); }
  clear(): FakeRequest<undefined> { return this.tx.request(() => { this.values.clear(); return undefined; }); }
}

export class FakeDatabase {
  readonly stores = new Map<string, Map<unknown, unknown>>();
  closed = false;
  onclose: Handler = null;
  onversionchange: Handler = null;

  get objectStoreNames(): { contains(name: string): boolean } { return { contains: (name) => this.stores.has(name) }; }
  createObjectStore(name: string): void { this.stores.set(name, new Map()); }

  transaction(names: string | string[], _mode?: string): FakeTransaction {
    if (this.closed) throw new DOMException('the database connection is closing', 'InvalidStateError');
    return new FakeTransaction(this, typeof names === 'string' ? [names] : names);
  }

  /** The page's own `close()`: no event, and every later `transaction()` throws. */
  close(): void { this.closed = true; }

  /** The browser ends the connection (the storage was cleared, the profile moved): the event fires. */
  closeFromOutside(): void { this.closed = true; this.onclose?.(); }

  /** Another tab asks for an upgrade: a page that does not close its connection blocks it. */
  versionChange(): void { this.onversionchange?.(); }
}

/** A factory with the one call the store makes: `open` hands out a connection to the named database, the same data for every connection. */
export class FakeIndexedDb {
  readonly connections: FakeDatabase[] = [];
  private readonly data = new Map<string, Map<string, Map<unknown, unknown>>>();

  open(name: string, _version?: number): FakeRequest<FakeDatabase> {
    const req = new FakeRequest<FakeDatabase>();
    setTimeout(() => {
      const db = new FakeDatabase();
      const fresh = !this.data.has(name);
      if (fresh) this.data.set(name, db.stores);
      else for (const [store, values] of this.data.get(name) ?? []) db.stores.set(store, values);
      this.connections.push(db);
      req.result = db;
      if (fresh) req.onupgradeneeded?.();
      req.onsuccess?.();
    }, 0);
    return req;
  }

  /** The values of one object store of the named database, for a spec to read what the browser would hold. */
  valuesOf(name: string, store: string): ReadonlyMap<unknown, unknown> { return this.data.get(name)?.get(store) ?? new Map(); }
}
