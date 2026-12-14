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

/** Both drivers retain failed updates until a retry commits them. */
export async function chooseDocPersistence(
  loadYIndexeddb: YIndexeddbLoader,
  docs: LocalForage,
  onWriteError: (error: unknown) => void
): Promise<DocPersistence> {
  await docs.ready();
  const indexed = docs.driver() === localforage.INDEXEDDB;
  const storage = indexed
    ? indexeddbStorage(await loadYIndexeddb())
    : mergedStorage(docs);
  return {
    ...storage,
    async attach(mapId, doc) {
      const stored = await storage.read(mapId);
      const initial = doc.store.clients.size
        ? Y.encodeStateAsUpdate(doc)
        : null;
      if (stored) Y.applyUpdate(doc, stored, storage);
      return new AttachedDoc(
        doc,
        update => storage.store(mapId, update),
        onWriteError,
        indexed,
        initial
      );
    },
  };
}

type StorageDriver = Omit<DocPersistence, 'attach'>;

/** Serialize the fallback driver's entire read/merge/write across tabs. */
function mergedStorage(docs: LocalForage): StorageDriver {
  const read = (id: string) => docs.getItem<Uint8Array>(id);
  return {
    read,
    store: (id, update) =>
      withLock('teammapper-merge-' + id, async () => {
        const stored = await read(id);
        await docs.setItem(
          id,
          stored ? Y.mergeUpdates([stored, update]) : update
        );
      }),
    delete: id => docs.removeItem(id),
  };
}

/** Keep the existing y-indexeddb layout, but own the write transactions.
 * A later empty transaction cannot tell us whether an earlier write aborted.
 */
function indexeddbStorage(yIndexeddb: YIndexeddb): StorageDriver {
  return {
    store: (mapId, update) =>
      addUpdate(mapDatabaseName(mapId), update, yIndexeddb.PREFERRED_TRIM_SIZE),
    read: async mapId => {
      const updates = await readUpdates(mapDatabaseName(mapId));
      return updates.length > 0 ? Y.mergeUpdates(updates) : null;
    },
    delete: mapId => yIndexeddb.clearDocument(mapDatabaseName(mapId)),
  };
}

class AttachedDoc implements StoredDoc {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> | null = null;
  private pending: Uint8Array[] = [];

  constructor(
    private readonly doc: Y.Doc,
    private readonly write: (update: Uint8Array) => Promise<void>,
    private readonly report: (error: unknown) => void,
    private readonly immediate: boolean,
    initial: Uint8Array | null
  ) {
    doc.on('update', this.schedule);
    if (initial) this.schedule(initial);
  }

  close(): Promise<void> {
    this.doc.off('update', this.schedule);
    return this.flush();
  }

  private readonly schedule = (update: Uint8Array): void => {
    window.addEventListener('beforeunload', this.warnBeforeUnload);
    this.pending.push(update);
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.immediate) this.start();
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
          this.report(error);
          throw error;
        }
      }
    } finally {
      if (!this.pending.length)
        window.removeEventListener('beforeunload', this.warnBeforeUnload);
      this.writing = null;
    }
  }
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

/** Adds an update to the database of a map, as y-indexeddb would. */
async function addUpdate(
  name: string,
  update: Uint8Array,
  trimSize: number
): Promise<void> {
  const database = await openMapDatabase(name, true);
  if (!database) throw new Error(`Failed to open the database ${name}`);
  try {
    const transaction = database.transaction(UPDATES_STORE, 'readwrite');
    const store = transaction.objectStore(UPDATES_STORE);
    const added = store.add(update);
    // Compact inside the same transaction so concurrent appends cannot be lost.
    added.onsuccess = () => {
      if (Number(added.result) % trimSize !== 0) return;
      const all = store.getAll();
      all.onsuccess = () => {
        // Applying to a fresh doc also garbage collects deleted content.
        const compact = new Y.Doc();
        try {
          Y.applyUpdate(compact, Y.mergeUpdates(all.result));
          store.clear();
          store.add(Y.encodeStateAsUpdate(compact));
        } finally {
          compact.destroy();
        }
      };
    };
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = transaction.onabort = () =>
        reject(transaction.error ?? new Error('Map write aborted'));
    });
  } finally {
    database.close();
  }
}

/** The updates in the database of a map, none when it has no database. */
async function readUpdates(name: string): Promise<Uint8Array[]> {
  const database = await openMapDatabase(name, false);
  if (!database) return [];
  try {
    const request = database
      .transaction(UPDATES_STORE, 'readonly')
      .objectStore(UPDATES_STORE)
      .getAll();
    return await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}
