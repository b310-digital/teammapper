import { isAppCached } from './offline-cache';

it('requires every prefetched file in the latest cache for this site', async () => {
  const scope = 'https://example.org/maps/';
  const files = ['./index.html', './main.js'];
  const manifest = { assetGroups: [{ name: 'app', urls: files }] };
  const keys = [{ url: scope + 'index.html' }, { url: scope + 'old.js' }];
  const storage = {
    match: jest.fn(async (path: string) => ({
      json: async () =>
        path === '/latest' ? { latest: 'new' } : { new: manifest },
    })),
    has: async () => true,
    open: jest.fn(async () => ({ keys: async () => keys })),
  };
  const original = Object.getOwnPropertyDescriptor(window, 'caches');
  Object.defineProperty(window, 'caches', {
    configurable: true,
    value: storage,
  });
  try {
    expect(await isAppCached(scope)).toBe(false);
    expect(storage.match).toHaveBeenCalledWith('/manifests', {
      cacheName: 'ngsw:/maps/:db:control',
    });
    expect(storage.open).toHaveBeenCalledWith(
      'ngsw:/maps/:new:assets:app:cache'
    );
    keys.push({ url: scope + 'main.js' });
    expect(await isAppCached(scope)).toBe(true);
  } finally {
    if (original) Object.defineProperty(window, 'caches', original);
    else Reflect.deleteProperty(window, 'caches');
  }
});
