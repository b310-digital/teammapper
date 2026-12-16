import '../../../../../test/fake-indexeddb';
import {
  installFakeLocks,
  removeFakeLocks,
} from '../../../../../test/fake-web-locks';
import { originalMap } from '../../../../../test/offline-map-fixtures';
import { createMockUtilsService } from '../../../../../test/mocks/utils-service.mock';
import { TestBed } from '@angular/core/testing';
import {
  isImageDataUrl,
  isImageReference,
  MAP_FILE_VERSION,
  MapNodeSettings,
} from '@teammapper/shared';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ToastrService } from 'ngx-toastr';
import { Subject } from 'rxjs';
import * as Y from 'yjs';
import { SaveStatus } from '../../app-update/save-status';
import { nodesMapOf, nodeAt } from '../../map-sync/yjs-utils';
import { UtilsService } from '../../utils/utils.service';
import { LocalMapStore } from './local-map-store';
import { LocalMapConnection } from './local-map-connection';
import { loadMapFile, OfflineMapFile, newRootNode } from './offline-map-file';
import { OfflineMapStorage } from './offline-map-storage';

const ROOT: MapNodeSettings = {
  name: 'Root',
  link: { href: '' },
  image: { src: '', size: 0 },
  colors: { name: '#111111', background: '#eeeeee', branch: '' },
  font: { size: 20, style: 'normal', weight: 'bold' },
};

function fixtureImage(): Blob {
  const image = readFileSync(
    join(__dirname, '../../../../../assets/icons/icon-72x72.png')
  );
  const bytes = Uint8Array.from(image);
  const blob = new Blob([bytes], { type: 'image/png' });
  // jsdom's Blob does not implement arrayBuffer().
  Object.defineProperty(blob, 'arrayBuffer', {
    value: async () => bytes.buffer,
  });
  return blob;
}

describe('LocalMapStore', () => {
  let store: LocalMapStore;
  let openConnections: { connection: LocalMapConnection; doc: Y.Doc }[];

  beforeEach(() => {
    Object.defineProperty(globalThis, 'indexedDB', {
      value: new IDBFactory(),
      configurable: true,
    });
    installFakeLocks();
    localStorage.clear();
    Object.defineProperties(URL, {
      createObjectURL: {
        configurable: true,
        value: jest.fn(() => 'blob:offline-image'),
      },
      revokeObjectURL: { configurable: true, value: jest.fn() },
    });
    openConnections = [];
    TestBed.configureTestingModule({
      providers: [
        LocalMapStore,
        { provide: UtilsService, useValue: createMockUtilsService() },
        {
          provide: ToastrService,
          useValue: {
            error: jest.fn(() => ({ toastId: 1, onTap: new Subject() })),
            clear: jest.fn(),
          },
        },
      ],
    });
    store = TestBed.inject(LocalMapStore);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    for (const { doc, connection } of openConnections) {
      connection.destroy();
      doc.destroy();
    }
    await store.flush();
    removeFakeLocks();
  });

  function open(id: string, secret: string) {
    const doc = new Y.Doc();
    const connection = store.connect(id, doc, secret);
    openConnections.push({ connection, doc });
    const synced = new Promise<void>(resolve => connection.onSynced(resolve));
    const writable = new Promise<void>(resolve =>
      connection.onWritable(isWritable => {
        if (isWritable) resolve();
      })
    );
    return { doc, connection, synced, writable };
  }

  it('reloads the committed map before a waiting tab becomes writable', async () => {
    const { map, modificationSecret } = await store.createMap(ROOT);
    const first = open(map.uuid, modificationSecret);
    await first.writable;
    const second = open(map.uuid, modificationSecret);
    await second.synced;
    const canEdit = jest.fn();
    void second.writable.then(canEdit);

    nodeAt(nodesMapOf(first.doc), map.data[0].id)?.set('name', 'First tab');
    await first.connection.flush();
    expect(canEdit).not.toHaveBeenCalled();
    expect(nodeAt(nodesMapOf(second.doc), map.data[0].id)?.get('name')).toBe(
      'Root'
    );

    first.connection.destroy();
    await second.writable;
    expect(nodeAt(nodesMapOf(second.doc), map.data[0].id)?.get('name')).toBe(
      'First tab'
    );
  });

  it('keeps content and metadata intact when the update transaction aborts', async () => {
    const { map, modificationSecret } = await store.createMap(ROOT);
    const { doc, writable } = open(map.uuid, modificationSecret);
    await writable;
    const storage = new OfflineMapStorage();
    const before = await storage.load(map.uuid);
    const put = IDBObjectStore.prototype.put;
    jest
      .spyOn(IDBObjectStore.prototype, 'put')
      .mockImplementationOnce(function (
        this: IDBObjectStore,
        ...args: Parameters<typeof put>
      ) {
        const request = put.apply(this, args);
        this.transaction.abort();
        return request;
      });

    nodeAt(nodesMapOf(doc), map.data[0].id)?.set('name', 'Pending edit');
    await expect(store.flush()).rejects.toThrow('aborted');
    expect(TestBed.inject(SaveStatus).saved()).toBe(false);
    expect(await storage.load(map.uuid)).toEqual(before);
    expect((await store.listMaps())[0].cachedAdminMapValue.rootName).toBe(
      'Root'
    );

    await store.flush();
    expect(TestBed.inject(SaveStatus).saved()).toBe(true);
    expect((await store.listMaps())[0].cachedAdminMapValue.rootName).toBe(
      'Pending edit'
    );
  });

  it('does not commit a new image reference if writing the image bytes aborts', async () => {
    const { map, modificationSecret } = await store.createMap(ROOT);
    const { doc, writable } = open(map.uuid, modificationSecret);
    await writable;
    const storage = new OfflineMapStorage();
    const before = await storage.load(map.uuid);
    const reference = await store.uploadImage(map.uuid, fixtureImage());
    const put = IDBObjectStore.prototype.put;
    jest.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      ...args: Parameters<typeof put>
    ) {
      const request = put.apply(this, args);
      if (this.name === 'images') this.transaction.abort();
      return request;
    });

    const image = nodeAt(nodesMapOf(doc), map.data[0].id)?.get('image');
    if (!(image instanceof Y.Map)) throw new Error('Missing node image');
    image.set('src', reference);
    await expect(store.flush()).rejects.toThrow('aborted');
    expect(await storage.load(map.uuid)).toEqual(before);

    jest.restoreAllMocks();
    await store.flush();
    const saved = await store.getMap(map.uuid, modificationSecret);
    expect(saved?.data[0].image?.src).toBe(reference);
    const stored = await new OfflineMapStorage().load(map.uuid);
    expect(stored?.images.get(reference)?.type).toBe('image/png');
  });

  it('stores image data separately in the localStorage fallback', async () => {
    Object.defineProperty(globalThis, 'indexedDB', {
      value: undefined,
      configurable: true,
    });
    const { map, modificationSecret } = await store.createMap(ROOT);
    const { doc, writable } = open(map.uuid, modificationSecret);
    await writable;
    const reference = await store.uploadImage(map.uuid, fixtureImage());
    const image = nodeAt(nodesMapOf(doc), map.data[0].id)?.get('image');
    if (!(image instanceof Y.Map)) throw new Error('Missing node image');
    image.set('src', reference);
    await store.flush();
    const json = localStorage.getItem('teammapper-offline-json');
    expect(json).toContain(reference);
    expect(json).not.toContain('data:image');
    const stored = await new OfflineMapStorage().load(map.uuid);
    expect(stored?.images.get(reference)?.type).toBe('image/png');
    await store.deleteMap(
      map.uuid,
      (await store.listMaps())[0].cachedAdminMapValue.adminId ?? ''
    );
    expect(localStorage.length).toBe(1); // The map list is now empty.
  });

  it('restores single and bulk backups with embedded images, arrows, settings and dates', async () => {
    const { map, modificationSecret } = await store.createMap(ROOT);
    const { doc, writable } = open(map.uuid, modificationSecret);
    await writable;
    const source = newRootNode(ROOT);
    const target = newRootNode(ROOT);
    source.isRoot = false;
    source.parent = map.data[0].id;
    target.isRoot = false;
    target.parent = map.data[0].id;
    const src = await store.uploadImage(map.uuid, fixtureImage());
    expect(isImageReference(src)).toBe(true);
    expect(store.imageUrl(map.uuid, src)).toBe('blob:offline-image');
    source.image = { src, size: 60 };
    const file: OfflineMapFile = {
      version: MAP_FILE_VERSION,
      nodes: [...map.data, source, target],
      arrows: [{ source: source.id, target: target.id }],
      options: { fontMaxSize: 85, fontMinSize: 15, fontIncrement: 5 },
      metadata: { createdAt: map.createdAt, lastModified: map.lastModified },
    };
    loadMapFile(doc, file);
    await store.flush();
    const backup = await store.downloadBackup(map.uuid);
    const content = JSON.parse(backup);
    expect(content).toMatchObject({
      version: MAP_FILE_VERSION,
      options: file.options,
      arrows: file.arrows,
      metadata: { createdAt: map.createdAt },
    });
    expect(isImageDataUrl(content.nodes[1].image.src)).toBe(true);
    const saved = await store.getMap(map.uuid, modificationSecret);
    expect(saved?.data[1].image?.src).toBe(src);

    await store.restoreBackup(backup);
    const entries = await store.listMaps();
    const restored = entries.find(entry => entry.id !== map.uuid);
    if (!restored) throw new Error('Missing restored map');
    expect(restored.cachedAdminMapValue.modificationSecret).not.toBe(
      modificationSecret
    );
    expect(restored.cachedAdminMapValue.createdAt).toBe(map.createdAt);
    const restoredMap = await store.getMap(
      restored.id,
      restored.cachedAdminMapValue.modificationSecret ?? ''
    );
    expect(isImageReference(restoredMap?.data[1].image?.src)).toBe(true);
    expect(restoredMap?.data[1].image?.src).not.toBe(src);
    expect(JSON.parse(await store.downloadBackup(restored.id))).toEqual(
      content
    );

    const all = await store.downloadBackup();
    expect(JSON.parse(all)).toEqual({
      backupVersion: 1,
      maps: [content, content],
    });
    await store.restoreBackup(all);
    expect(await store.listMaps()).toHaveLength(4);
  });

  it('checks every map in a backup before adding any', async () => {
    const { map } = await store.createMap(ROOT);
    const good: unknown = JSON.parse(await store.downloadBackup(map.uuid));
    const bad = { ...(good as object), version: 999 };
    await expect(
      store.restoreBackup(
        JSON.stringify({ backupVersion: 1, maps: [good, bad] })
      )
    ).rejects.toThrow();
    expect(await store.listMaps()).toHaveLength(1);
  });

  it('does not open, list or remove legacy records', async () => {
    const legacy = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('teammapper-offline');
      request.onupgradeneeded = () => request.result.createObjectStore('maps');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = {
      uuid: 'legacy',
      adminId: 'legacy-admin',
      modificationSecret: 'legacy-secret',
    };
    await new Promise<void>(resolve => {
      const transaction = legacy.transaction('maps', 'readwrite');
      transaction.objectStore('maps').add(record, record.uuid);
      transaction.oncomplete = () => resolve();
    });

    const previousMap = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`teammapper-map-${record.uuid}`);
      request.onupgradeneeded = () =>
        request.result.createObjectStore('updates', { autoIncrement: true });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const update = originalMap(true);
    await new Promise<void>((resolve, reject) => {
      const transaction = previousMap.transaction('updates', 'readwrite');
      transaction.objectStore('updates').add(update);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });

    expect(await store.listMaps()).toEqual([]);
    expect(
      await store.getMap(record.uuid, record.modificationSecret)
    ).toBeNull();
    expect(await store.deleteMap(record.uuid, record.adminId)).toBe(false);
    const stored = await new Promise<unknown>(resolve => {
      const request = legacy
        .transaction('maps')
        .objectStore('maps')
        .get(record.uuid);
      request.onsuccess = () => resolve(request.result);
    });
    expect(stored).toEqual(record);
    const updates = await new Promise<Uint8Array[]>((resolve, reject) => {
      const request = previousMap
        .transaction('updates')
        .objectStore('updates')
        .getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    expect(updates).toEqual([update]);
    previousMap.close();
    legacy.close();
  });
});
