import { Injectable, inject } from '@angular/core';
import {
  CachedAdminMapEntry,
  findMainRoot,
  ImageReference,
  isImageDataUrl,
  isImageReference,
  isRasterImageMimeType,
  MAP_FILE_VERSION,
  MapFileError,
  toImageReference,
  UserMapOptions,
} from '@teammapper/shared';
import { ToastrService } from 'ngx-toastr';
import { v4 as uuidv4 } from 'uuid';
import * as Y from 'yjs';
import { SaveStatus } from '../../app-update/save-status';
import { PrivateServerMap, ServerMap } from '../../map-sync/server-types';
import { ImageUploadError } from '../../mmp/node-images';
import { UtilsService } from '../../utils/utils.service';
import { MapBackups } from '../map-backups';
import { MapStore, ReportedMapStoreError } from '../map-store';
import { LocalMapConnection } from './local-map-connection';
import {
  mapFileFromDoc,
  newRootNode,
  OfflineMapFile,
  readBackup,
  readOfflineMapFile,
} from './offline-map-file';
import {
  embedImages,
  imageBlob,
  OfflineImages,
  separateImages,
} from './offline-map-images';
import { OfflineMapRecord, OfflineMapStorage } from './offline-map-storage';

export const MAX_IMAGE_BYTES = 150_000;
export const MAX_IMAGE_BYTES_PER_MAP = 2_000_000;

@Injectable()
export class LocalMapStore implements MapStore, MapBackups {
  private readonly toastr = inject(ToastrService);
  private readonly saveStatus = inject(SaveStatus);
  private readonly utils = inject(UtilsService);
  private readonly storage = new OfflineMapStorage();
  private readonly writers = new Map<
    string,
    {
      connection: LocalMapConnection;
      doc: Y.Doc;
      available: OfflineImages;
      pendingUploads: Set<ImageReference>;
    }
  >();
  private readonly failed = new Set<string>();
  private retryToast: number | null = null;
  private readonly imageUrls = new Map<
    string,
    Map<ImageReference, { url: string; blob: Blob }>
  >();
  private imageGeneration = 0;

  async createMap(
    rootNode: UserMapOptions['rootNode']
  ): Promise<PrivateServerMap> {
    const now = new Date().toISOString();
    const file: OfflineMapFile = {
      version: MAP_FILE_VERSION,
      nodes: [newRootNode(rootNode)],
      arrows: [],
      options: {},
      metadata: { createdAt: now, lastModified: now },
    };
    const [record] = await this.addMaps([file]);
    return {
      map: toServerMap(record, file),
      adminId: record.adminId,
      modificationSecret: record.modificationSecret,
    };
  }

  async getMap(id: string, secret: string): Promise<ServerMap | null> {
    try {
      const saved = await this.readMap(id);
      if (!saved) return null;
      if (saved.record.modificationSecret === secret && !navigator.locks) {
        void this.showError('TOASTS.ERRORS.BROWSER_STORAGE_LOCKS_REQUIRED');
      }
      return toServerMap(saved.record, saved.file);
    } catch (error) {
      throw this.reportReadError(error);
    }
  }

  async listMaps(): Promise<CachedAdminMapEntry[]> {
    try {
      const maps = (await this.storage.list()).flatMap(record => {
        try {
          return [{ record, file: readFile(record) }];
        } catch (error) {
          this.reportReadError(error);
          return [];
        }
      });
      return maps
        .sort((a, b) =>
          b.file.metadata.lastModified.localeCompare(
            a.file.metadata.lastModified
          )
        )
        .map(({ record, file }) => ({
          id: record.id,
          cachedAdminMapValue: {
            adminId: record.adminId,
            modificationSecret: record.modificationSecret,
            ttl: null,
            rootName: findMainRoot(file.nodes)?.name ?? null,
            createdAt: file.metadata.createdAt,
          },
        }));
    } catch (error) {
      this.reportReadError(error);
      return [];
    }
  }

  async deleteMap(id: string, adminId: string): Promise<boolean> {
    try {
      const record = await this.storage.get(id);
      if (record?.adminId !== adminId) return false;
      await this.storage.delete(id);
      return true;
    } catch (error) {
      console.error('Failed to delete the map:', error);
      return false;
    }
  }

  async uploadImage(id: string, image: Blob): Promise<ImageReference> {
    if (image.size > MAX_IMAGE_BYTES) throw new ImageUploadError(413);
    if (!image.size || !isRasterImageMimeType(image.type))
      throw new ImageUploadError(415);
    const writer = this.writers.get(id);
    const data = await image.arrayBuffer();
    if (!writer?.connection.canEdit || this.writers.get(id) !== writer)
      throw new ImageUploadError(403);

    const sources = new Set([
      ...mapFileFromDoc(writer.doc).nodes.map(node => node.image?.src),
      ...writer.pendingUploads,
    ]);
    const bytes = [...sources].reduce(
      (total, src) =>
        total +
        (isImageReference(src)
          ? (writer.available.get(src)?.data.byteLength ?? 0)
          : embeddedImageBytes(src)),
      0
    );
    if (bytes + image.size > MAX_IMAGE_BYTES_PER_MAP)
      throw new ImageUploadError(413);

    const reference = toImageReference(uuidv4());
    const stored = { data, type: image.type };
    writer.available.set(reference, stored);
    writer.pendingUploads.add(reference);
    this.cacheImageUrls(id, new Map([[reference, stored]]));
    return reference;
  }

  imageUrl(id: string, reference: ImageReference): string | null {
    return this.imageUrls.get(id)?.get(reference)?.url ?? null;
  }

  readImage(id: string, reference: ImageReference): Blob | null {
    return this.imageUrls.get(id)?.get(reference)?.blob ?? null;
  }

  async preloadImages(): Promise<void> {
    // The local connection reads the map and its images in the same transaction.
  }

  releaseImages(): void {
    this.imageGeneration++;
    for (const urls of this.imageUrls.values())
      for (const { url } of urls.values()) URL.revokeObjectURL(url);
    this.imageUrls.clear();
  }

  private cacheImageUrls(id: string, images: OfflineImages): void {
    const urls =
      this.imageUrls.get(id) ??
      new Map<ImageReference, { url: string; blob: Blob }>();
    for (const [reference, image] of images) {
      if (urls.has(reference)) continue;
      const blob = imageBlob(image);
      urls.set(reference, { url: URL.createObjectURL(blob), blob });
    }
    if (urls.size) this.imageUrls.set(id, urls);
  }

  connect(id: string, doc: Y.Doc, secret: string): LocalMapConnection {
    let saved: Awaited<ReturnType<OfflineMapStorage['load']>>;
    const available: OfflineImages = new Map();
    const imported = new Map<string, ImageReference>();
    const pendingUploads = new Set<ImageReference>();
    const imageGeneration = this.imageGeneration;
    let createdAt = '';
    const connection = new LocalMapConnection(
      id,
      doc,
      async () => {
        saved = await this.storage.load(id);
        if (!saved) return null;
        for (const [reference, image] of saved.images)
          available.set(reference, image);
        if (imageGeneration === this.imageGeneration) {
          this.cacheImageUrls(id, saved.images);
        }
        const file = readFile(saved.record);
        createdAt = file.metadata.createdAt;
        return {
          file,
          mayEdit: saved.record.modificationSecret === secret,
        };
      },
      async changes => {
        if (!saved) return;
        try {
          const content = {
            ...changes,
            metadata: {
              createdAt,
              lastModified: new Date().toISOString(),
            },
          };
          const { file, images } = separateImages(content, available, imported);
          const json = JSON.stringify(file);
          readOfflineMapFile(json, file.metadata.lastModified);
          const sameImages =
            saved.images.size === images.size &&
            [...saved.images.keys()].every(reference => images.has(reference));
          const record = { ...saved.record, json };
          await this.storage.update(record, sameImages ? undefined : images);
          saved = { record, images };
          for (const reference of pendingUploads) {
            if (images.has(reference)) pendingUploads.delete(reference);
          }
        } catch (error) {
          this.failed.add(id);
          void this.offerRetry();
          throw error;
        }
        this.failed.delete(id);
        this.clearRetryWhenSaved();
      },
      () => {
        this.writers.set(id, { connection, doc, available, pendingUploads });
        return () => this.writers.delete(id);
      },
      error => this.reportReadError(error),
      this.saveStatus
    );
    return connection;
  }

  async flush(): Promise<void> {
    await Promise.all(
      [...this.writers.values()].map(({ connection }) => connection.flush())
    );
  }

  async downloadBackup(id?: string): Promise<string> {
    if (id !== undefined) return JSON.stringify(await this.backupMap(id));
    const records = await this.storage.list();
    if (!records.length) throw new Error('There are no saved maps');
    const maps = await Promise.all(
      records.map(record => this.backupMap(record.id))
    );
    return JSON.stringify({ backupVersion: 1, maps });
  }

  private async backupMap(id: string): Promise<OfflineMapFile> {
    const saved = await this.storage.load(id);
    if (!saved) throw new Error('The saved map no longer exists');
    return embedImages(readFile(saved.record), saved.images);
  }

  async restoreBackup(json: string): Promise<void> {
    await this.addMaps(readBackup(json, new Date().toISOString()));
  }

  private async addMaps(files: OfflineMapFile[]): Promise<OfflineMapRecord[]> {
    const entries = files.map(content => {
      const { file, images } = separateImages(content);
      const record = {
        id: uuidv4(),
        adminId: uuidv4(),
        modificationSecret: uuidv4(),
        json: JSON.stringify(file),
      };
      return { record, images };
    });
    try {
      await this.storage.add(entries);
      void navigator.storage?.persist?.().catch(() => undefined);
      return entries.map(({ record }) => record);
    } catch (error) {
      console.error('Failed to write to browser storage:', error);
      void this.showError('TOASTS.ERRORS.BROWSER_STORAGE_FAILED');
      throw new ReportedMapStoreError('The browser storage write failed');
    }
  }

  private async readMap(id: string) {
    const record = await this.storage.get(id);
    return record ? { record, file: readFile(record) } : null;
  }

  private reportReadError(error: unknown): ReportedMapStoreError {
    console.error('Failed to read the map from browser storage:', error);
    const key =
      error instanceof MapFileError && error.fromNewerRelease
        ? 'TOASTS.ERRORS.BROWSER_STORAGE_NEWER_FORMAT'
        : 'TOASTS.ERRORS.BROWSER_STORAGE_READ_FAILED';
    void this.showError(key);
    return new ReportedMapStoreError('The offline map could not be read');
  }

  private async offerRetry(): Promise<void> {
    const message = await this.utils.translate(
      'TOASTS.ERRORS.BROWSER_STORAGE_RETRY'
    );
    if (!this.failed.size || this.retryToast !== null) return;
    const toast = this.toastr.error(message, undefined, {
      disableTimeOut: true,
      tapToDismiss: false,
    });
    this.retryToast = toast.toastId;
    toast.onTap.subscribe(() => void this.flush().catch(() => undefined));
  }

  private clearRetryWhenSaved(): void {
    if (this.failed.size || this.retryToast === null) return;
    this.toastr.clear(this.retryToast);
    this.retryToast = null;
  }

  private async showError(key: string): Promise<void> {
    this.toastr.error(await this.utils.translate(key));
  }
}

function readFile(record: OfflineMapRecord): OfflineMapFile {
  return readOfflineMapFile(record.json, new Date().toISOString());
}

function toServerMap(
  record: OfflineMapRecord,
  file: OfflineMapFile
): ServerMap {
  return {
    uuid: record.id,
    data: file.nodes,
    arrows: file.arrows,
    options: file.options,
    ...file.metadata,
    deletedAt: null,
    deleteAfterDays: null,
    writable: false,
  };
}

function embeddedImageBytes(src: string | null | undefined): number {
  if (!isImageDataUrl(src)) return 0;
  const data = src.slice(src.indexOf(',') + 1);
  return Math.floor((data.replace(/=+$/, '').length * 3) / 4);
}
