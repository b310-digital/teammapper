import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { SaveStatus } from '../../app-update/save-status';
import { MapConnection } from '../map-connection';
import {
  loadMapFile,
  mapFileFromDoc,
  OfflineMapFile,
} from './offline-map-file';

type MapChanges = Omit<OfflineMapFile, 'metadata'>;
interface SavedMap {
  file: OfflineMapFile;
  mayEdit: boolean;
}

export class LocalMapConnection implements MapConnection {
  readonly awareness: Awareness;
  private readonly cancelLock = new AbortController();
  private readonly opened: Promise<boolean>;
  private releaseLock: (() => void) | null = null;
  private writable = false;
  private writableListener: ((writable: boolean) => void) | null = null;
  private destroyed = false;
  private pending: MapChanges | null = null;
  private saving: Promise<void> | null = null;

  constructor(
    mapId: string,
    private readonly doc: Y.Doc,
    private readonly read: () => Promise<SavedMap | null>,
    private readonly save: (changes: MapChanges) => Promise<void>,
    private readonly trackWriter: () => () => void,
    private readonly reportError: (error: unknown) => void,
    private readonly saveStatus: SaveStatus
  ) {
    this.awareness = new Awareness(doc);
    this.opened = this.open(mapId).catch((error: unknown) => {
      this.reportError(error);
      return false;
    });
    window.addEventListener('pagehide', this.flushInBackground);
    document.addEventListener('visibilitychange', this.flushWhenHidden);
  }

  onSynced(listener: () => void): void {
    void this.opened.then(opened => {
      if (opened && !this.destroyed) listener();
    });
  }

  onStatus(listener: (status: 'connected') => void): void {
    listener('connected');
  }

  onClosed(): void {
    // The local connection has no server that can close it.
  }

  get canEdit(): boolean {
    return this.writable && !this.destroyed;
  }

  onWritable(listener: (writable: boolean) => void): void {
    this.writableListener = listener;
    listener(this.writable);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelLock.abort();
    this.doc.off('update', this.onUpdate);
    window.removeEventListener('pagehide', this.flushInBackground);
    document.removeEventListener('visibilitychange', this.flushWhenHidden);
    this.awareness.destroy();
    this.flushInBackground();
  }

  /** Includes writes still pending after the editor navigates away. */
  flush(): Promise<void> {
    this.saving ??= this.savePending().finally(() => {
      this.saving = null;
      if (this.destroyed && !this.pending) this.releaseLock?.();
    });
    return this.saving.then(() => (this.pending ? this.flush() : undefined));
  }

  private async open(mapId: string): Promise<boolean> {
    const saved = await this.read();
    if (!saved || this.destroyed) return false;
    loadMapFile(this.doc, saved.file);
    if (saved.mayEdit && navigator.locks) {
      // A busy editor does not block the viewer from opening. Web Locks
      // queues this request until the editor has committed its last edit.
      void navigator.locks
        .request(
          `teammapper-offline-edit-${mapId}`,
          { signal: this.cancelLock.signal },
          () => this.edit(saved.file)
        )
        .catch((error: unknown) => {
          if (!this.destroyed) this.reportError(error);
        });
    }
    return true;
  }

  private async edit(initial: OfflineMapFile): Promise<void> {
    const latest = await this.read();
    if (this.destroyed || !latest?.mayEdit) return;
    if (JSON.stringify(latest.file) !== JSON.stringify(initial)) {
      loadMapFile(this.doc, latest.file);
    }
    const held = new Promise<void>(resolve => (this.releaseLock = resolve));
    const untrack = this.trackWriter();
    try {
      this.doc.on('update', this.onUpdate);
      this.writable = true;
      this.writableListener?.(true);
      await held;
    } finally {
      this.releaseLock = null;
      untrack();
    }
  }

  private readonly onUpdate = () => {
    this.pending = mapFileFromDoc(this.doc);
    this.saveStatus.set(this, 'SAVING');
    this.flushInBackground();
  };

  private async savePending(): Promise<void> {
    while (this.pending) {
      const changes = this.pending;
      this.pending = null;
      try {
        this.saveStatus.set(this, 'SAVING');
        await this.save(changes);
      } catch (error) {
        this.pending ??= changes;
        this.saveStatus.set(this, 'UNSAVED');
        throw error;
      }
    }
    this.saveStatus.set(this, 'SAVED');
  }

  private readonly flushInBackground = () => {
    void this.flush().catch(() => undefined);
  };

  private readonly flushWhenHidden = () => {
    if (document.visibilityState === 'hidden') this.flushInBackground();
  };
}
