import { InjectionToken } from '@angular/core';
import localforage from 'localforage';
import * as Y from 'yjs';
import type * as YIndexeddbModule from 'y-indexeddb';
import { withLock } from './tab-locks';

/** The IndexedDB database in which y-indexeddb keeps the Y.Doc of a map. */
export const mapDatabaseName = (mapId: string): string =>
  `teammapper-map-${mapId}`;

export type YIndexeddb = typeof YIndexeddbModule;

/**
 * Loads y-indexeddb on first use. main.ts writes the dynamic import in the
 * branch only the offline build keeps, so the web build emits no chunk for
 * the library.
 */
export type YIndexeddbLoader = () => Promise<YIndexeddb>;

export const Y_INDEXEDDB_LOADER = new InjectionToken<YIndexeddbLoader>(
  'Y_INDEXEDDB_LOADER'
);

/** A doc whose persistence keeps storing its updates until `close`. */
export interface StoredDoc {
  /** Stops storing the doc's updates and writes what is pending. */
  close(): Promise<void>;
  /**
   * Starts any write the doc still holds back and resolves once every write
   * started so far completed. The doc keeps storing its updates.
   */
  flush(): Promise<void>;
  /**
   * Stops storing the doc's updates and drops what is pending. Resolves once
   * the writes already under way are done.
   */
  discard(): Promise<void>;
}

/**
 * Keeps the Y.Doc of every map in the browser. The store and the connection
 * reach the stored docs through this interface alone, so seeding, reading,
 * opening and deleting a map's content all use the same storage.
 */
export interface DocPersistence {
  /**
   * Loads the stored doc of the map into `doc`, stores the state `doc`
   * already holds, and keeps storing its updates until the returned doc
   * closes.
   */
  attach(mapId: string, doc: Y.Doc): Promise<StoredDoc>;
  /** Adds an update to the stored doc of the map. */
  store(mapId: string, update: Uint8Array): Promise<void>;
  /** The stored doc of the map as one update, null when it has none. */
  read(mapId: string): Promise<Uint8Array | null>;
  /** Deletes the stored doc of the map. */
  delete(mapId: string): Promise<void>;
}

/** How long an attached doc stays unchanged before its state is written. */
export const DOC_WRITE_DEBOUNCE_MS = 1000;

/**
 * Picks the persistence for the driver localforage chose for `docs`:
 * the y-indexeddb update log on IndexedDB, and one merged update per map
 * in `docs` on other drivers.
 *
 * @param onWriteError reports a failed write of an attached doc, which runs
 * after the caller returned
 */
export async function chooseDocPersistence(
  loadYIndexeddb: YIndexeddbLoader,
  docs: LocalForage,
  onWriteError: (error: unknown) => void
): Promise<DocPersistence> {
  await docs.ready();
  return docs.driver() === localforage.INDEXEDDB
    ? indexeddbPersistence(await loadYIndexeddb(), onWriteError)
    : new MergedUpdatePersistence(docs, onWriteError);
}

/**
 * Keeps each doc as one merged update under the map id in `docs`. Every write
 * merges the stored update with the doc's state, so the edits another tab
 * stored in between stay.
 */
class MergedUpdatePersistence implements DocPersistence {
  constructor(
    private readonly docs: LocalForage,
    private readonly onWriteError: (error: unknown) => void
  ) {}

  async attach(mapId: string, doc: Y.Doc): Promise<StoredDoc> {
    const hasState = doc.store.clients.size > 0;
    const stored = await this.read(mapId);
    if (stored) Y.applyUpdate(doc, stored, this);
    const write = (update: Uint8Array) =>
      this.store(mapId, update).catch(this.onWriteError);
    return new MergedUpdateDoc(doc, write, hasState);
  }

  async store(mapId: string, update: Uint8Array): Promise<void> {
    // A migration can already hold the map's migration lock here.
    await withLock(`teammapper-offline-save-${mapId}`, async () => {
      const stored = await this.read(mapId);
      const merged = stored ? Y.mergeUpdates([stored, update]) : update;
      await this.docs.setItem(mapId, merged);
    });
  }

  read(mapId: string): Promise<Uint8Array | null> {
    return this.docs.getItem<Uint8Array>(mapId);
  }

  delete(mapId: string): Promise<void> {
    return this.docs.removeItem(mapId);
  }
}

/**
 * Writes the doc's state once it has had no update for
 * `DOC_WRITE_DEBOUNCE_MS`, one write after the other.
 */
class MergedUpdateDoc implements StoredDoc {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();

  /** @param pending writes the state the doc held before it attached */
  constructor(
    private readonly doc: Y.Doc,
    private readonly write: (update: Uint8Array) => Promise<void>,
    pending: boolean
  ) {
    doc.on('update', this.schedule);
    if (pending) this.schedule();
  }

  close(): Promise<void> {
    this.doc.off('update', this.schedule);
    return this.flush();
  }

  flush(): Promise<void> {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.writeState();
    }
    return this.writing;
  }

  discard(): Promise<void> {
    this.doc.off('update', this.schedule);
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    return this.writing;
  }

  private readonly schedule = (): void => {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.writeState(), DOC_WRITE_DEBOUNCE_MS);
  };

  private writeState(): void {
    this.timer = null;
    const update = Y.encodeStateAsUpdate(this.doc);
    this.writing = this.writing.then(() => this.write(update));
  }
}

/**
 * Keep the y-indexeddb layout, but own the write transactions. The provider
 * does not report failed writes, and a later transaction can succeed even
 * after the one holding the edit aborted.
 */
function indexeddbPersistence(
  yIndexeddb: YIndexeddb,
  onWriteError: (error: unknown) => void
): DocPersistence {
  return {
    attach: async (mapId, doc) => {
      const database = await createOrOpen(mapDatabaseName(mapId));
      try {
        const updates = await loadUpdates(database);
        const initial = doc.store.clients.size
          ? Y.encodeStateAsUpdate(doc)
          : null;
        for (const update of updates) Y.applyUpdate(doc, update, database);
        const stored = new IndexedDoc(
          doc,
          database,
          onWriteError,
          yIndexeddb.PREFERRED_TRIM_SIZE
        );
        if (initial) stored.write(initial);
        return stored;
      } catch (error) {
        database.close();
        throw error;
      }
    },
    store: (mapId, update) => addUpdate(mapDatabaseName(mapId), update),
    read: async mapId => {
      const updates = await readUpdates(mapDatabaseName(mapId));
      return updates.length > 0 ? Y.mergeUpdates(updates) : null;
    },
    delete: mapId => yIndexeddb.clearDocument(mapDatabaseName(mapId)),
  };
}

// The object store in which y-indexeddb keeps the updates of a doc.
const UPDATES_STORE = 'updates';

/**
 * Opens the database of a map. A missing database gets the layout
 * y-indexeddb creates, unless `create` is false: then it stays missing and
 * the promise resolves null.
 */
function openMapDatabase(
  name: string,
  create: boolean
): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onupgradeneeded = () => {
      if (!create) return request.transaction?.abort();
      request.result.createObjectStore(UPDATES_STORE, { autoIncrement: true });
      request.result.createObjectStore('custom');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      request.error?.name === 'AbortError' && !create
        ? resolve(null)
        : reject(request.error);
  });
}

async function createOrOpen(name: string): Promise<IDBDatabase> {
  const database = await openMapDatabase(name, true);
  if (!database) throw new Error(`Failed to open the database ${name}`);
  database.onversionchange = () => database.close();
  return database;
}

async function addUpdate(name: string, update: Uint8Array): Promise<void> {
  const database = await createOrOpen(name);
  try {
    await appendUpdate(database, update);
  } finally {
    database.close();
  }
}

class IndexedDoc implements StoredDoc {
  private writing = Promise.resolve();
  private failed = false;

  constructor(
    private readonly doc: Y.Doc,
    private readonly database: IDBDatabase,
    private readonly onWriteError: (error: unknown) => void,
    private readonly trimSize: number
  ) {
    doc.on('update', this.write);
  }

  readonly write = (update: Uint8Array): void => {
    this.writing = this.writing.then(async () => {
      // Later Yjs updates can depend on the missing edit. Retry the whole
      // state on the next edit, and warn only once per run of failures.
      try {
        const data = this.failed ? Y.encodeStateAsUpdate(this.doc) : update;
        await appendUpdate(this.database, data, this.trimSize);
        this.failed = false;
      } catch (error) {
        if (!this.failed) this.onWriteError(error);
        this.failed = true;
      }
    });
  };

  flush(): Promise<void> {
    return this.writing;
  }

  close(): Promise<void> {
    this.doc.off('update', this.write);
    return this.writing.finally(() => this.database.close());
  }

  discard(): Promise<void> {
    return this.close();
  }
}

/**
 * Compact in the same transaction so another tab cannot append between
 * reading and replacing the updates. Rebuild a fresh doc to collect deleted
 * content without changing the open map or its undo history.
 */
function compactUpdates(store: IDBObjectStore): void {
  const all = store.getAll();
  all.onsuccess = () => {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, Y.mergeUpdates(all.result));
      const state = Y.encodeStateAsUpdate(doc);
      store.clear();
      store.add(state);
    } catch {
      store.transaction.abort();
    } finally {
      doc.destroy();
    }
  };
}

async function appendUpdate(
  database: IDBDatabase,
  update: Uint8Array,
  trimSize?: number
): Promise<void> {
  const transaction = database.transaction(UPDATES_STORE, 'readwrite');
  const store = transaction.objectStore(UPDATES_STORE);
  const added = store.add(update);
  // Clearing an auto-increment store keeps the key generator. Use its key
  // to bound the log without counting every entry on every keystroke.
  if (trimSize) {
    added.addEventListener('success', () => {
      if (Number(added.result) % trimSize === 0) compactUpdates(store);
    });
  }
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(
        transaction.error ?? new DOMException('Write aborted', 'AbortError')
      );
  });
}

function loadUpdates(database: IDBDatabase): Promise<Uint8Array[]> {
  const request = database
    .transaction(UPDATES_STORE, 'readonly')
    .objectStore(UPDATES_STORE)
    .getAll();
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** The updates in the database of a map, none when it has no database. */
async function readUpdates(name: string): Promise<Uint8Array[]> {
  const database = await openMapDatabase(name, false);
  if (!database) return [];
  try {
    return await loadUpdates(database);
  } finally {
    database.close();
  }
}
