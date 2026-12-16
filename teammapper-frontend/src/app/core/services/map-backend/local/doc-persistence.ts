import type { SaveStatus } from '../../app-update/save-status';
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
  onWriteError: (error: unknown) => void,
  status?: SaveStatus
): Promise<DocPersistence> {
  await docs.ready();
  return docs.driver() === localforage.INDEXEDDB
    ? indexeddbPersistence(await loadYIndexeddb(), onWriteError, status)
    : new MergedUpdatePersistence(docs, onWriteError, status);
}

/**
 * Keeps each doc as one merged update under the map id in `docs`. Every write
 * merges the stored update with the doc's state, so the edits another tab
 * stored in between stay.
 */
class MergedUpdatePersistence implements DocPersistence {
  constructor(
    private readonly docs: LocalForage,
    private readonly onWriteError: (error: unknown) => void,
    private readonly status?: SaveStatus
  ) {}

  async attach(mapId: string, doc: Y.Doc): Promise<StoredDoc> {
    const stored = await this.read(mapId);
    const initial = doc.store.clients.size ? Y.encodeStateAsUpdate(doc) : null;
    if (stored) Y.applyUpdate(doc, stored, this);
    return new AttachedDoc(
      doc,
      update => this.store(mapId, update),
      this.onWriteError,
      initial,
      this.status
    );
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
 * Both drivers must drain queued edits before a reload or migration.
 * IndexedDB writes immediately. Only the fallback driver debounces.
 * A failed close detaches the listener but keeps the batch available for retry.
 */
class AttachedDoc implements StoredDoc {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> | null = null;
  private pending: Uint8Array[] = [];

  constructor(
    private readonly doc: Y.Doc,
    private readonly write: (update: Uint8Array) => Promise<void>,
    private readonly report: (error: unknown) => void,
    initial: Uint8Array | null,
    private readonly status?: SaveStatus,
    private readonly database?: IDBDatabase
  ) {
    doc.on('update', this.schedule);
    if (initial) this.schedule(initial);
  }

  close(): Promise<void> {
    this.doc.off('update', this.schedule);
    return this.flush().then(() => this.database?.close());
  }

  private readonly schedule = (update: Uint8Array): void => {
    window.addEventListener('beforeunload', this.warnBeforeUnload);
    this.status?.set(this, 'SAVING');
    this.pending.push(update);
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.database) this.start();
    else this.timer = setTimeout(() => this.start(), DOC_WRITE_DEBOUNCE_MS);
  };

  // The browser may terminate a page before an asynchronous save finishes.
  private readonly warnBeforeUnload = (event: BeforeUnloadEvent): void => {
    event.preventDefault();
    event.returnValue = true;
  };

  private start(): void {
    // Background errors are reported by drain. Explicit callers see rejection.
    void this.flush().catch(() => undefined);
  }

  flush(): Promise<void> {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (!this.writing && this.pending.length) {
      this.status?.set(this, 'SAVING');
      this.writing = this.drain();
    }
    return this.writing ?? Promise.resolve();
  }

  private async drain(): Promise<void> {
    try {
      while (this.pending.length) {
        const batch = Y.mergeUpdates(this.pending);
        this.pending = [];
        try {
          await this.write(batch);
        } catch (error) {
          this.pending.unshift(batch);
          this.status?.set(this, 'UNSAVED');
          this.report(error);
          throw error;
        }
      }
    } finally {
      if (!this.pending.length) {
        this.status?.set(this, 'SAVED');
        window.removeEventListener('beforeunload', this.warnBeforeUnload);
      }
      this.writing = null;
    }
  }
}

/**
 * Keep the y-indexeddb layout, but own the write transactions. The provider
 * does not report failed writes, and a later transaction can succeed even
 * after the one holding the edit aborted.
 */
function indexeddbPersistence(
  yIndexeddb: YIndexeddb,
  onWriteError: (error: unknown) => void,
  status?: SaveStatus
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
        return new AttachedDoc(
          doc,
          update =>
            appendUpdate(database, update, yIndexeddb.PREFERRED_TRIM_SIZE),
          onWriteError,
          initial,
          status,
          database
        );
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
