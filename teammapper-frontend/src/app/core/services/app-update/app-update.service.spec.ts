import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SwUpdate, VersionEvent } from '@angular/service-worker';
import { Subject } from 'rxjs';
import { SettingsService } from '../settings/settings.service';
import { AppUpdateService, SAVE_BEFORE_RELOAD } from './app-update.service';

const version = { hash: 'abc' };
const ready: VersionEvent = {
  type: 'VERSION_READY',
  currentVersion: version,
  latestVersion: { hash: 'def' },
};

describe('AppUpdateService', () => {
  function setup(isEnabled = true) {
    const versionUpdates = new Subject<VersionEvent>();
    const unrecoverable = new Subject<void>();
    const checkForUpdate = jest.fn().mockResolvedValue(false);
    const reload = jest.fn();
    const save = jest.fn().mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        AppUpdateService,
        { provide: SAVE_BEFORE_RELOAD, useValue: save },
        {
          provide: SwUpdate,
          useValue: {
            isEnabled,
            versionUpdates,
            unrecoverable,
            checkForUpdate,
          },
        },
        {
          provide: SettingsService,
          useValue: {
            getCachedSystemSettings: () => ({ info: { version: '1.2.3' } }),
          },
        },
        {
          provide: DOCUMENT,
          useValue: Object.assign(new EventTarget(), { location: { reload } }),
        },
      ],
    });
    const app = TestBed.inject(AppUpdateService);
    app.watch();
    return { app, versionUpdates, unrecoverable, checkForUpdate, save, reload };
  }

  it('lets the visitor defer and reopen the same update', async () => {
    const { app, versionUpdates, checkForUpdate, reload } = setup();
    expect(app.version).toBe('1.2.3');
    versionUpdates.next({ type: 'VERSION_DETECTED', version });
    expect(app.prompt()).toBe(false);
    versionUpdates.next(ready);
    expect(app.prompt()).toBe(true);
    app.later();
    window.dispatchEvent(new Event('online'));
    expect(app.prompt()).toBe(false);
    await app.check();
    expect(app.prompt()).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    expect(checkForUpdate).not.toHaveBeenCalled();
  });

  it('waits for the write and stays open when it fails', async () => {
    const { app, save, reload, versionUpdates } = setup();
    save.mockRejectedValueOnce(new Error('quota'));
    versionUpdates.next(ready);
    await app.update();
    expect(reload).not.toHaveBeenCalled();
    const updating = app.update();
    expect(reload).not.toHaveBeenCalled();
    await updating;
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('offers recovery after the worker loses cached files', () => {
    const { app, unrecoverable } = setup();
    unrecoverable.next();
    expect(app.broken()).toBe(true);
    expect(app.prompt()).toBe(true);
    expect(app.readiness()).toBe('UNAVAILABLE');
  });

  it('checks on reconnect and avoids overlapping requests', async () => {
    const { app, checkForUpdate } = setup();
    window.dispatchEvent(new Event('online'));
    await app.check();
    expect(checkForUpdate).toHaveBeenCalledTimes(1);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(app.result()).toBe('CHECK_FAILED');
  });

  it('only reports current after confirmation by the worker', async () => {
    const { app, versionUpdates, checkForUpdate } = setup();
    checkForUpdate.mockRejectedValueOnce(new Error('offline'));
    await app.check();
    expect(app.result()).toBe('CHECK_FAILED');
    const check = app.check();
    versionUpdates.next({ type: 'NO_NEW_VERSION_DETECTED', version });
    await check;
    expect(app.result()).toBe('CURRENT');
  });

  it('ignores requests and events without a worker', async () => {
    const { app, versionUpdates, checkForUpdate } = setup(false);
    versionUpdates.next(ready);
    await app.check();
    expect(app.prompt()).toBe(false);
    expect(checkForUpdate).not.toHaveBeenCalled();
  });
});
