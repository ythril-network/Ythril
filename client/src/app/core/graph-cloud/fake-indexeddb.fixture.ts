/**
 * A small IndexedDB in memory for the layout store's specs (jsdom has none): databases of object stores that hold values by key, requests that
 * answer asynchronously, transactions that complete when no request is left, and the ways a browser ends a connection that the layout store must
 * survive: the browser closing it (`closeFromOutside`, which calls `onclose`), the page's own `close()` (which calls nothing, and after which
 * `transaction()` throws `InvalidStateError`) and one `transaction()` that throws on a connection that stays open (`failNextTransaction`).
 * `versionChange` calls `onversionchange` as another tab's upgrade does.
 *
 * Databases have versions: `open` at a higher version than the database holds runs `onupgradeneeded` with the old version and a version-change
 * transaction (`seed` makes a database at an older version, with the values an older release stored), and `openConnections` counts the connections
 * not yet closed, so a spec can tell a connection that was let go from one that leaked. `blockNextOpen` makes the next `open` answer `onblocked`
 * first and its success later, as an open does while another tab holds an older version.
 *
 * It is a fake of the browser, not of the store under test: the store runs unchanged over it.
 */

type Handler = ((event?: unknown) => void) | null;

/** One request: its result or error is set, then `onsuccess` or `onerror` is called, in a later task than the call that made it. */
class FakeRequest<T> {
  result!: T;
  error: DOMException | null = null;
  /** The version-change transaction, while `onupgradeneeded` runs. */
  transaction: FakeTransaction | null = null;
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
  private completed = false;

  constructor(private readonly database: FakeDatabase, private readonly names: readonly string[], readonly mode: string, private readonly afterRequest?: (tx: FakeTransaction) => void) {}

  objectStore(name: string): FakeObjectStore {
    // a version-change transaction covers every object store, the ones it creates included
    if (this.mode !== 'versionchange' && !this.names.includes(name)) throw new DOMException(`${name} is not in this transaction`, 'NotFoundError');
    if (!this.database.stores.has(name)) throw new DOMException(`${name} does not exist`, 'NotFoundError');
    return new FakeObjectStore(this, this.database.stores.get(name) as Map<unknown, unknown>);
  }

  /** The object stores this transaction covers. */
  get storeNames(): readonly string[] { return this.names; }

  /** Run `work` against a store later and answer its result through a request; the transaction completes once nothing is pending. */
  request<T>(work: () => T): FakeRequest<T> {
    const req = new FakeRequest<T>();
    this.pending++;
    queueMicrotask(() => {
      req.result = work();
      req.onsuccess?.();
      this.afterRequest?.(this);
      this.pending--;
      setTimeout(() => {
        if (this.pending !== 0 || this.completed) return;
        this.completed = true;
        this.oncomplete?.();
      }, 0);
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
  closed = false;
  onclose: Handler = null;
  onversionchange: Handler = null;
  private failures = 0;

  constructor(readonly stores: Map<string, Map<unknown, unknown>>, private readonly afterRequest?: (tx: FakeTransaction) => void) {}

  get objectStoreNames(): { contains(name: string): boolean } { return { contains: (name) => this.stores.has(name) }; }
  createObjectStore(name: string): void { this.stores.set(name, new Map()); }

  transaction(names: string | string[], mode = 'readonly'): FakeTransaction {
    if (this.closed) throw new DOMException('the database connection is closing', 'InvalidStateError');
    if (this.failures > 0) { this.failures--; throw new DOMException('the database connection is closing', 'InvalidStateError'); }
    return new FakeTransaction(this, typeof names === 'string' ? [names] : names, mode, this.afterRequest);
  }

  /** The page's own `close()`: no event, and every later `transaction()` throws. */
  close(): void { this.closed = true; }

  /** The browser ends the connection (the storage was cleared, the profile moved): the event fires. */
  closeFromOutside(): void { this.closed = true; this.onclose?.(); }

  /** Another tab asks for an upgrade: a page that does not close its connection blocks it. */
  versionChange(): void { this.onversionchange?.(); }

  /** The next `transaction()` throws `InvalidStateError` though the connection stays open, as a connection that is closing does. */
  failNextTransaction(): void { this.failures++; }
}

interface StoredDatabase { version: number; stores: Map<string, Map<unknown, unknown>> }

/** A factory with the one call the store makes: `open` hands out a connection to the named database, the same data for every connection. */
export class FakeIndexedDb {
  readonly connections: FakeDatabase[] = [];
  private readonly data = new Map<string, StoredDatabase>();
  private blocks = 0;
  /**
   * Called after each request of a transaction has answered, with the transaction's mode and object stores: what another tab does between two
   * of this page's transactions when the spec runs it for a read-only one (a read-write transaction of this page is not interleaved by another tab).
   */
  afterRequest: ((mode: string, stores: readonly string[]) => void) | null = null;

  /** A database at `version` that holds `values` (object store name, key, value), as an older release left it. */
  seed(name: string, version: number, values: Record<string, Array<[unknown, unknown]>>): void {
    this.data.set(name, { version, stores: new Map(Object.entries(values).map(([store, entries]) => [store, new Map(entries)])) });
  }

  open(name: string, version = 1): FakeRequest<FakeDatabase> {
    const req = new FakeRequest<FakeDatabase>();
    const blocked = this.blocks > 0;
    if (blocked) this.blocks--;
    setTimeout(() => {
      let held = this.data.get(name);
      const oldVersion = held?.version ?? 0;
      if (!held) { held = { version, stores: new Map() }; this.data.set(name, held); }
      const db = new FakeDatabase(held.stores, (tx) => this.afterRequest?.(tx.mode, tx.storeNames));
      this.connections.push(db);
      req.result = db;
      if (oldVersion < version) {
        held.version = version;
        req.transaction = new FakeTransaction(db, [], 'versionchange');
        req.onupgradeneeded?.({ oldVersion, newVersion: version });
        req.transaction = null;
      }
      // after the upgrade's own requests have run, as a browser answers success once the version-change transaction is done
      setTimeout(() => req.onsuccess?.(), 0);
    }, blocked ? SLOW_OPEN_MS : 0);
    if (blocked) queueMicrotask(() => req.onblocked?.());
    return req;
  }

  /** The next `open` answers `onblocked` at once and its success later. */
  blockNextOpen(): void { this.blocks++; }

  /** The connections that were not closed, by the page or by the browser. */
  get openConnections(): number { return this.connections.filter((c) => !c.closed).length; }

  /** The values of one object store of the named database, for a spec to read what the browser would hold. */
  valuesOf(name: string, store: string): ReadonlyMap<unknown, unknown> { return this.data.get(name)?.stores.get(store) ?? new Map(); }
}

/** How long a blocked open waits for its success, in milliseconds: after the spec has seen the refusal. */
const SLOW_OPEN_MS = 30;
