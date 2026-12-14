import {
  DOCUMENT,
  DestroyRef,
  NgZone,
  Injectable,
  InjectionToken,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { SwUpdate } from '@angular/service-worker';
import { firstValueFrom, from, fromEvent, throttleTime, timeout } from 'rxjs';
import { SettingsService } from '../settings/settings.service';
import { isAppCached } from './offline-cache';
import { SaveStatus } from './save-status';

export const SAVE_BEFORE_RELOAD = new InjectionToken<() => Promise<void>>(
  'SAVE_BEFORE_RELOAD'
);

/** Provided only by the local backend. */
@Injectable()
export class AppUpdateService {
  private save = inject(SAVE_BEFORE_RELOAD);
  private worker = inject(SwUpdate);
  private document = inject(DOCUMENT);
  private settings = inject(SettingsService);
  private destroy = inject(DestroyRef);
  private zone = inject(NgZone);
  private probe = 0;
  private timer?: ReturnType<typeof setTimeout>;
  readonly saves = inject(SaveStatus);
  readonly enabled = this.worker.isEnabled;
  readonly readiness = signal(this.enabled ? 'PREPARING' : 'UNAVAILABLE');
  readonly checking = signal(false);
  readonly result = signal('');
  readonly available = signal(false);
  readonly prompt = signal(false);
  readonly broken = signal(false);
  readonly reloading = signal(false);

  get version(): string {
    return this.settings.getCachedSystemSettings()?.info.version ?? '';
  }

  watch(): void {
    if (!this.enabled) return;
    this.destroy.onDestroy(() => clearTimeout(this.timer));
    this.worker.versionUpdates
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe(event => {
        switch (event.type) {
          case 'VERSION_READY':
            this.offer();
            break;
          case 'VERSION_INSTALLATION_FAILED':
            this.result.set('CHECK_FAILED');
            break;
          case 'NO_NEW_VERSION_DETECTED':
            this.result.set('CURRENT');
        }
      });
    this.worker.unrecoverable
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe(() => {
        this.broken.set(true);
        this.readiness.set('UNAVAILABLE');
        this.offer();
      });
    fromEvent(window, 'online')
      .pipe(throttleTime(30000), takeUntilDestroyed(this.destroy))
      .subscribe(() => {
        // Respect Later until the visitor explicitly asks or a new build arrives.
        if (!this.available()) void this.check();
        else this.refreshReadiness();
      });
    fromEvent(this.document, 'visibilitychange')
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe(() => {
        if (!this.document.hidden) this.refreshReadiness();
      });
    this.refreshReadiness();
  }

  private refreshReadiness(): void {
    clearTimeout(this.timer);
    const probe = ++this.probe;
    const inspect = async (attempt: number): Promise<void> => {
      if (this.destroy.destroyed || probe !== this.probe || this.broken())
        return;
      try {
        const registration = await navigator.serviceWorker?.getRegistration();
        const ready =
          registration?.active && (await isAppCached(registration.scope));
        if (probe !== this.probe || this.broken() || this.destroy.destroyed)
          return;
        if (ready) {
          this.readiness.set('READY');
          return;
        }
        if (attempt < 20) {
          this.readiness.set('PREPARING');
          this.timer = setTimeout(
            () => void inspect(attempt + 1),
            Math.min(5000, 500 * (attempt + 1))
          );
          return;
        }
      } catch {
        // Private browsing can disable Cache Storage.
      }
      if (probe === this.probe && !this.destroy.destroyed)
        this.readiness.set('UNAVAILABLE');
    };
    this.zone.runOutsideAngular(() => void inspect(0));
  }

  private offer(): void {
    this.available.set(true);
    this.prompt.set(true);
    this.result.set('');
    this.refreshReadiness();
  }

  later(): void {
    if (!this.broken() && !this.reloading()) this.prompt.set(false);
  }

  async check(): Promise<void> {
    if (!this.enabled || this.checking()) return;
    if (this.available()) {
      this.prompt.set(true);
      return;
    }
    this.checking.set(true);
    this.result.set('');
    try {
      if (
        await firstValueFrom(
          from(this.worker.checkForUpdate()).pipe(timeout(60000))
        )
      ) {
        if (!this.available()) this.offer();
      } else if (!this.result() && !this.available()) {
        // Angular also returns false when the manifest cannot be fetched.
        this.result.set('CHECK_FAILED');
      }
    } catch {
      this.result.set('CHECK_FAILED');
    } finally {
      this.checking.set(false);
      this.refreshReadiness();
    }
  }

  async update(): Promise<void> {
    if (!this.available() || this.reloading()) return;
    this.reloading.set(true);
    try {
      await this.save();
      this.document.location.reload();
    } catch {
      this.reloading.set(false);
    }
  }
}
