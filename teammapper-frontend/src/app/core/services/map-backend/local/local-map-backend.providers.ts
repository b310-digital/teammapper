import { EnvironmentProviders, makeEnvironmentProviders } from '@angular/core';
import {
  MAP_CONNECTION_FACTORY,
  MapConnectionFactory,
} from '../map-connection';
import { MAP_STORE } from '../map-store';
import { MAP_BACKUPS } from '../map-backups';
import {
  OFFLINE_MODE,
  OFFLINE_UPDATES,
  SETTINGS_URL,
} from '../map-backend-config';
import {
  AppUpdateService,
  SAVE_BEFORE_RELOAD,
} from '../../app-update/app-update.service';
import { LocalMapStore } from './local-map-store';

const connectLocally =
  (store: LocalMapStore): MapConnectionFactory =>
  (mapId, doc, secret) =>
    store.connect(mapId, doc, secret);

/** Keeps maps in the browser and reads the bundled default settings. */
export function provideLocalMapBackend(): EnvironmentProviders {
  return makeEnvironmentProviders([
    LocalMapStore,
    AppUpdateService,
    { provide: OFFLINE_UPDATES, useExisting: AppUpdateService },
    {
      provide: SAVE_BEFORE_RELOAD,
      useFactory: (store: LocalMapStore) => () => store.flush(),
      deps: [LocalMapStore],
    },
    { provide: MAP_STORE, useExisting: LocalMapStore },
    { provide: MAP_BACKUPS, useExisting: LocalMapStore },
    {
      provide: MAP_CONNECTION_FACTORY,
      useFactory: connectLocally,
      deps: [LocalMapStore],
    },
    { provide: SETTINGS_URL, useValue: 'assets/settings.offline.json' },
    { provide: OFFLINE_MODE, useValue: true },
  ]);
}
