import { InjectionToken } from '@angular/core';

export interface MapBackups {
  /** Reads the last committed copy of one map, or all saved maps. */
  downloadBackup(id?: string): Promise<string>;
  /** Restores the maps as independent copies with new local addresses. */
  restoreBackup(json: string): Promise<void>;
}

export const MAP_BACKUPS = new InjectionToken<MapBackups>('MAP_BACKUPS');
