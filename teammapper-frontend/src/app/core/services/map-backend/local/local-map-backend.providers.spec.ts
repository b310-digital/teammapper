import { TestBed } from '@angular/core/testing';
import { ToastrService } from 'ngx-toastr';
import * as Y from 'yjs';
import { createMockUtilsService } from '../../../../../test/mocks/utils-service.mock';
import { UtilsService } from '../../utils/utils.service';
import { MAP_CONNECTION_FACTORY } from '../map-connection';
import { MAP_BACKUPS } from '../map-backups';
import { MAP_STORE } from '../map-store';
import { OFFLINE_MODE, SETTINGS_URL } from '../map-backend-config';
import { LocalMapConnection } from './local-map-connection';
import { provideLocalMapBackend } from './local-map-backend.providers';
import { LocalMapStore } from './local-map-store';

describe('provideLocalMapBackend', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideLocalMapBackend(),
        { provide: ToastrService, useValue: { error: jest.fn() } },
        { provide: UtilsService, useValue: createMockUtilsService() },
      ],
    });
  });

  it('reads the default settings from the bundled file', () => {
    expect(TestBed.inject(SETTINGS_URL)).toBe('assets/settings.offline.json');
  });

  it('reports that the app runs offline', () => {
    expect(TestBed.inject(OFFLINE_MODE)).toBe(true);
  });

  it('keeps maps in browser storage', () => {
    expect(TestBed.inject(MAP_STORE)).toBeInstanceOf(LocalMapStore);
  });

  it('opens connections that keep the doc in browser storage', () => {
    const store = TestBed.inject(LocalMapStore);
    const doc = new Y.Doc();
    const local = { destroy: jest.fn() } as unknown as LocalMapConnection;
    const connect = jest.spyOn(store, 'connect').mockReturnValue(local);

    expect(TestBed.inject(MAP_CONNECTION_FACTORY)('map-1', doc, 'secret')).toBe(
      local
    );
    expect(connect).toHaveBeenCalledWith('map-1', doc, 'secret');
    doc.destroy();
  });

  it('backs up and restores the maps in browser storage', () => {
    expect(TestBed.inject(MAP_BACKUPS)).toBe(TestBed.inject(MAP_STORE));
  });
});
