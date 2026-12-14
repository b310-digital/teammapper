import type { AppUpdateService } from '../app-update/app-update.service';
import { InjectionToken } from '@angular/core';

/** Whether the app keeps its maps in the browser instead of on a backend. */
export const OFFLINE_MODE = new InjectionToken<boolean>('OFFLINE_MODE');

/** The address SettingsService fetches the default settings from. */
export const SETTINGS_URL = new InjectionToken<string>('SETTINGS_URL');

/** No worker dependency in the web build. */
export const OFFLINE_UPDATES = new InjectionToken<AppUpdateService>(
  'OFFLINE_UPDATES'
);
