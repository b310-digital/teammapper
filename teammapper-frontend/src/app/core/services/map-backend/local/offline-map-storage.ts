import { isImageReference } from '@teammapper/shared';
import { v4 as uuidv4 } from 'uuid';
import { blobToDataUrl } from '../../mmp/node-images';
import { decodeImage, imageBlob, OfflineImages } from './offline-map-images';

/** One versioned map file and its browser-local credentials. */
export interface OfflineMapRecord {
  id: string;
  adminId: string;
  modificationSecret: string;
  json: string;
}

interface StoredMap {
  record: OfflineMapRecord;
  images: OfflineImages;
}

interface FallbackRecord extends OfflineMapRecord {
  imageKey?: string;
}

const DATABASE = 'teammapper-offline-json';
const MAPS = 'maps';
const IMAGES = 'images';

/** Saves map files and their image bytes in the same transaction. */
export class OfflineMapStorage {
  private database: Promise<IDBDatabase | null> | null = null;

  async get(id: string): Promise<OfflineMapRecord | undefined> {
    const db = await this.open();
    if (!db) return this.fallbackRecords().find(record => record.id === id);
    return this.read(db, maps => maps.get(id));
  }

  async load(id: string): Promise<StoredMap | undefined> {
    const db = await this.open();
    if (!db) {
      // Read the file and its image key together before a writer can remove
      // the previous image data.
      return navigator.locks
        ? navigator.locks.request(DATABASE, { mode: 'shared' }, () =>
            this.loadFallback(id)
          )
        : this.loadFallback(id);
    }
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([MAPS, IMAGES]);
      const map = transaction.objectStore(MAPS).get(id);
      const images = transaction.objectStore(IMAGES).get(id);
      transaction.onabort = () => reject(transaction.error);
      transaction.oncomplete = () => {
        const record: OfflineMapRecord | undefined = map.result;
        resolve(record && { record, images: images.result ?? new Map() });
      };
    });
  }

  async list(): Promise<OfflineMapRecord[]> {
    const db = await this.open();
    if (!db) return this.fallbackRecords();
    return this.read(db, maps => maps.getAll());
  }

  async add(entries: StoredMap[]): Promise<void> {
    if (!entries.length) return;
    await this.write(
      transaction => {
        for (const { record, images } of entries) {
          transaction.objectStore(MAPS).add(record);
          this.writeImages(transaction, record.id, images);
        }
      },
      async (previous, stage) =>
        previous.concat(
          await Promise.all(
            entries.map(({ record, images }) => stage(record, images))
          )
        )
    );
  }

  async update(
    record: OfflineMapRecord,
    images?: OfflineImages
  ): Promise<void> {
    // Deletion can occur while an editor is open. Never recreate a deleted map.
    await this.write(
      (transaction, abort) => {
        const maps = transaction.objectStore(MAPS);
        const existing = maps.getKey(record.id);
        existing.onsuccess = () => {
          if (existing.result === undefined) return;
          try {
            maps.put(record);
            if (images !== undefined)
              this.writeImages(transaction, record.id, images);
          } catch (error) {
            abort(error);
          }
        };
      },
      (previous, stage) =>
        Promise.all(
          previous.map(existing =>
            existing.id !== record.id
              ? existing
              : images === undefined
                ? { ...existing, ...record }
                : stage(record, images)
          )
        )
    );
  }

  async delete(id: string): Promise<void> {
    await this.write(
      transaction => {
        transaction.objectStore(MAPS).delete(id);
        transaction.objectStore(IMAGES).delete(id);
      },
      async previous => previous.filter(record => record.id !== id)
    );
  }

  private writeImages(
    transaction: IDBTransaction,
    id: string,
    images: OfflineImages
  ): void {
    const store = transaction.objectStore(IMAGES);
    if (images.size) store.put(images, id);
    else store.delete(id);
  }

  private read<T>(
    db: IDBDatabase,
    read: (maps: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(MAPS);
      const request = read(transaction.objectStore(MAPS));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  private async write(
    write: (
      transaction: IDBTransaction,
      abort: (error: unknown) => void
    ) => void,
    fallback: (
      records: FallbackRecord[],
      stage: (
        record: OfflineMapRecord,
        images: OfflineImages
      ) => Promise<FallbackRecord>
    ) => Promise<FallbackRecord[]>
  ): Promise<void> {
    const db = await this.open();
    if (!db) {
      if (!navigator.locks)
        throw new Error('Web Locks are required to save maps');
      await navigator.locks.request(DATABASE, async () => {
        const previous = this.fallbackRecords();
        // Keep old image keys until the new map records commit.
        const staged = new Map<string, string>();
        const next = await fallback(previous, async (record, images) => {
          if (!images.size) return record;
          const imageKey = `${DATABASE}-images-${uuidv4()}`;
          const entries = await Promise.all(
            [...images].map(
              async ([reference, image]) =>
                [reference, await blobToDataUrl(imageBlob(image))] as const
            )
          );
          staged.set(imageKey, JSON.stringify(Object.fromEntries(entries)));
          return { ...record, imageKey };
        });
        try {
          for (const [key, data] of staged) localStorage.setItem(key, data);
          localStorage.setItem(DATABASE, JSON.stringify(next));
        } catch (error) {
          for (const key of staged.keys()) localStorage.removeItem(key);
          throw error;
        }
        const retained = new Set(next.map(record => record.imageKey));
        for (const { imageKey } of previous) {
          if (imageKey && !retained.has(imageKey))
            localStorage.removeItem(imageKey);
        }
      });
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction([MAPS, IMAGES], 'readwrite');
      transaction.oncomplete = () => resolve();
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('The map write was aborted'));
      const abort = (error: unknown) => {
        transaction.abort();
        reject(error);
      };
      try {
        write(transaction, abort);
      } catch (error) {
        abort(error);
      }
    });
  }

  private loadFallback(id: string): StoredMap | undefined {
    const stored = this.fallbackRecords().find(map => map.id === id);
    if (!stored) return undefined;
    const { imageKey, ...record } = stored;
    const data: Record<string, string> = imageKey
      ? JSON.parse(localStorage.getItem(imageKey) ?? '{}')
      : {};
    const images: OfflineImages = new Map();
    for (const [reference, url] of Object.entries(data)) {
      if (isImageReference(reference)) images.set(reference, decodeImage(url));
    }
    return { record, images };
  }

  private fallbackRecords(): FallbackRecord[] {
    return JSON.parse(localStorage.getItem(DATABASE) ?? '[]');
  }

  private open(): Promise<IDBDatabase | null> {
    this.database ??= new Promise<IDBDatabase | null>((resolve, reject) => {
      if (!globalThis.indexedDB) {
        resolve(null);
        return;
      }
      const request = indexedDB.open(DATABASE, 2);
      request.onupgradeneeded = ({ oldVersion }) => {
        const db = request.result;
        if (oldVersion < 1) db.createObjectStore(MAPS, { keyPath: 'id' });
        db.createObjectStore(IMAGES);
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.database = null;
        };
        resolve(db);
      };
    }).catch((error: unknown) => {
      if (
        error instanceof DOMException &&
        (error.name === 'SecurityError' || error.name === 'InvalidStateError')
      ) {
        return null;
      }
      this.database = null;
      throw error;
    });
    return this.database;
  }
}
