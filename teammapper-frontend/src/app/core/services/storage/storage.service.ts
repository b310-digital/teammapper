import { Injectable } from '@angular/core';
import * as localforage from 'localforage';
import { CachedAdminMapValue } from '@teammapper/shared';

/**
 * Enumerative of the possible keys present in the storage
 */
export enum STORAGE_KEYS {
  SETTINGS = 'settings',
}

@Injectable({
  providedIn: 'root',
})
export class StorageService {
  /**
   * Return the value or the values based on the keys passed as parameters.
   */
  public async get(
    keys: string | string[]
  ): Promise<unknown | unknown[] | null> {
    if (typeof keys === 'string') {
      return localforage.getItem(keys);
    }

    const items: unknown[] = [];

    for (const key of keys) {
      if (keys.includes(key)) {
        items.push(await this.get(key));
      }
    }

    return items && items.length > 0 ? items : null;
  }

  /**
   * Return all the saved values in the storage.
   */
  public async getAll(): Promise<unknown[]> {
    const keys = await localforage.keys();
    return Promise.all(keys.map(key => this.get(key)));
  }

  /**
   * Return all the saved keys and values in the storage.
   */
  public async getAllEntries(): Promise<[string, unknown][]> {
    const keys = await localforage.keys();
    return Promise.all(
      keys.map(async (key): Promise<[string, unknown]> => [
        key,
        await this.get(key),
      ])
    );
  }

  /**
   * Return all maps from storage.
   */
  public async getAllCreatedMapsFromStorage(): Promise<
    [string, CachedAdminMapValue][]
  > {
    return (await this.getAllEntries()).filter(
      ([key, _value]) => key !== 'settings'
    ) as [string, CachedAdminMapValue][];
  }

  /**
   * Save an item in the storage.
   */
  public async set(key: string, item: unknown): Promise<void> {
    await localforage.setItem(key, item);
  }

  /**
   * Remove an item from the storage.
   */
  public remove(key: string): Promise<void> {
    return localforage.removeItem(key);
  }

  /**
   * Check if a key has a stored value.
   */
  public async exist(key: string): Promise<boolean> {
    return (await this.get(key)) !== null;
  }

  /**
   * Remove all the items from the storage.
   */
  public clear(): Promise<void> {
    return localforage.clear();
  }

  /**
   * Check if the storage holds no items.
   */
  public async isEmpty(): Promise<boolean> {
    const items: unknown[] = await this.getAll();

    return items.length === 0;
  }

  /*
   * Cleans all outdated entries that support a ttl
   */
  public async cleanExpired(): Promise<void> {
    const today = new Date();
    const time: number = today.getTime();
    const entries = await this.getAllEntries();
    entries.forEach(([key, value]: [string, unknown]) => {
      const entryValue = value as { ttl?: number };
      if (!entryValue?.ttl) return;

      if (time > entryValue.ttl) this.remove(key);
    });
  }
}
