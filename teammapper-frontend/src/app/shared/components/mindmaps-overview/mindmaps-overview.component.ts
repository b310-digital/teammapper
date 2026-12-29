import { Component, inject, OnInit, signal } from '@angular/core';
import { CachedAdminMapEntry } from '@teammapper/shared';
import { SettingsService } from 'src/app/core/services/settings/settings.service';
import { MapSyncService } from 'src/app/core/services/map-sync/map-sync.service';
import { MAP_BACKUPS } from 'src/app/core/services/map-backend/map-backups';
import { UtilsService } from 'src/app/core/services/utils/utils.service';
import {
  MAP_STORE,
  ReportedMapStoreError,
} from 'src/app/core/services/map-backend/map-store';
import { OFFLINE_MODE } from 'src/app/core/services/map-backend/map-backend-config';
import { StorageService } from 'src/app/core/services/storage/storage.service';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ToastrService } from 'ngx-toastr';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardTitle,
} from '@angular/material/card';
import { MatList, MatListItem, MatListItemMeta } from '@angular/material/list';
import { MatLine } from '@angular/material/core';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { CommonModule, LocationStrategy } from '@angular/common';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { LocalizedDatePipe } from 'src/app/shared/pipes/localized-date.pipe';

@Component({
  selector: 'teammapper-mindmaps-overview',
  templateUrl: './mindmaps-overview.component.html',
  styleUrl: './mindmaps-overview.component.scss',
  imports: [
    MatCard,
    MatCardHeader,
    MatCardContent,
    MatCardTitle,
    MatList,
    MatListItem,
    MatListItemMeta,
    MatLine,
    MatButton,
    MatIconButton,
    MatIcon,
    LocalizedDatePipe,
    TranslatePipe,
    CommonModule,
  ],
})
export class MindmapsOverview implements OnInit {
  private settingsService = inject(SettingsService);
  private mapSyncService = inject(MapSyncService);
  private mapStore = inject(MAP_STORE);
  private storageService = inject(StorageService);
  private translateService = inject(TranslateService);
  private toastrService = inject(ToastrService);
  private router = inject(Router);
  private locationStrategy = inject(LocationStrategy);

  public readonly backups = inject(MAP_BACKUPS, { optional: true });
  public readonly backupBusy = signal(false);
  public offlineMode = inject(OFFLINE_MODE);

  public cachedAdminMapEntries = signal<CachedAdminMapEntry[]>([]);
  public ownedEntries = signal<CachedAdminMapEntry[]>([]);

  public async ngOnInit() {
    if (!this.offlineMode) {
      this.cachedAdminMapEntries.set(
        await this.settingsService.getCachedAdminMapEntries()
      );
    }
    this.ownedEntries.set(await this.mapStore.listMaps());
  }

  // The location strategy adds the `#` that hash routing needs, so the link
  // also works on a static host.
  public getMapUrl(entry: CachedAdminMapEntry): string {
    const url = this.router
      .createUrlTree([`/map/${entry.id}`], {
        fragment: entry.cachedAdminMapValue.modificationSecret ?? undefined,
      })
      .toString();
    return this.locationStrategy.prepareExternalUrl(url);
  }

  public getMapTitle(entry: CachedAdminMapEntry): string {
    return entry.cachedAdminMapValue.rootName || entry.id;
  }

  public async downloadBackup(entry?: CachedAdminMapEntry): Promise<void> {
    if (!this.backups || this.backupBusy()) return;
    this.backupBusy.set(true);
    try {
      const json = await this.backups.downloadBackup(entry?.id);
      const filename = entry
        ? `${this.getMapTitle(entry)
            .replace(/[^\p{L}\p{N} -]/gu, '_')
            .slice(0, 100)}.json`
        : 'teammapper-backup.json';
      const url = URL.createObjectURL(
        new Blob([json], { type: 'application/json' })
      );
      try {
        UtilsService.downloadFile(filename, url);
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (error) {
      console.error('Failed to download the backup:', error);
      this.toast('error', 'PAGES.SETTINGS.BACKUP_DOWNLOAD_FAILED');
    } finally {
      this.backupBusy.set(false);
    }
  }

  public async restoreBackup(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    input.value = '';
    if (!this.backups || !file || this.backupBusy()) return;
    this.backupBusy.set(true);
    try {
      await this.backups.restoreBackup(await file.text());
      this.ownedEntries.set(await this.mapStore.listMaps());
      this.toast('success', 'PAGES.SETTINGS.BACKUP_RESTORED');
    } catch (error) {
      if (!(error instanceof ReportedMapStoreError)) {
        console.error('Failed to restore the backup:', error);
        this.toast('error', 'PAGES.SETTINGS.BACKUP_RESTORE_FAILED');
      }
    } finally {
      this.backupBusy.set(false);
    }
  }

  // Deletes a listed map with the admin id stored for it, which also works
  // for maps that are not open.
  public async deleteMap(entry: CachedAdminMapEntry): Promise<void> {
    const adminId = entry.cachedAdminMapValue.adminId;
    if (!adminId || !this.confirmDeletion()) return;

    if (!(await this.mapStore.deleteMap(entry.id, adminId))) {
      this.toast('error', 'TOASTS.ERRORS.DELETE_MAP_ERROR');
      return;
    }
    await this.storageService.remove(entry.id);
    await this.afterDeletion(entry.id);
  }

  private confirmDeletion(): boolean {
    return confirm(
      this.translateService.instant('PAGES.SETTINGS.CONFIRM_DELETE')
    );
  }

  private async afterDeletion(mapId: string): Promise<void> {
    this.removeEntry(mapId);
    if (await this.showsDeletedMap(mapId)) {
      this.leaveForStartPage();
      return;
    }
    this.toast('success', 'TOASTS.DELETE_MAP_SUCCESS');
  }

  // The attached map stays set after the user returns to the start page, so
  // only the map route can still show a deleted map.
  private async showsDeletedMap(mapId: string): Promise<boolean> {
    if (!this.router.url.startsWith('/map')) return false;
    const attachedMap = await firstValueFrom(
      this.mapSyncService.getAttachedMapObservable()
    );
    return attachedMap?.cachedMap.uuid === mapId;
  }

  // The start page's ToastGuard reads the message from the query params.
  private leaveForStartPage(): void {
    this.router.navigate([''], {
      queryParams: {
        toastMessage: this.translateService.instant(
          'TOASTS.DELETE_MAP_SUCCESS'
        ),
      },
    });
  }

  // A map can appear in both lists, so drop it from each.
  private removeEntry(mapId: string): void {
    const keep = (entries: CachedAdminMapEntry[]) =>
      entries.filter(entry => entry.id !== mapId);
    this.cachedAdminMapEntries.update(keep);
    this.ownedEntries.update(keep);
  }

  private toast(type: 'success' | 'error', key: string): void {
    this.toastrService[type](this.translateService.instant(key));
  }
}
