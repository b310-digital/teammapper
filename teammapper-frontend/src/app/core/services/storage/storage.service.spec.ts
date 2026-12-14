import localforage from 'localforage';
import { StorageService } from './storage.service';

jest.mock('localforage', () => ({
  getItem: jest.fn(),
  keys: jest.fn(),
  setItem: jest.fn(),
  removeItem: jest.fn(),
  clear: jest.fn(),
}));

describe('StorageService', () => {
  const service = new StorageService();
  const storage = jest.mocked(localforage);
  const error = new Error('Storage failed');

  afterEach(() => jest.resetAllMocks());

  it.each([
    { value: null, exists: false },
    { value: false, exists: true },
    { value: 0, exists: true },
    { value: '', exists: true },
  ])('returns $exists when a read yields $value', async ({ value, exists }) => {
    storage.getItem.mockResolvedValue(value);

    await expect(service.exist('key')).resolves.toBe(exists);
    expect(storage.getItem).toHaveBeenCalledWith('key');
  });

  it('propagates a failed existence check', async () => {
    storage.getItem.mockRejectedValue(error);

    await expect(service.exist('key')).rejects.toBe(error);
  });

  it.each(['getAll', 'getAllEntries'] as const)(
    '%s propagates a failed read',
    async method => {
      storage.keys.mockResolvedValue(['key']);
      storage.getItem.mockRejectedValue(error);

      await expect(service[method]()).rejects.toBe(error);
    }
  );

  it('returns values and entries in storage key order', async () => {
    storage.keys.mockResolvedValue(['b', 'a']);
    storage.getItem.mockImplementation(async key => key.toUpperCase());

    await expect(service.getAll()).resolves.toEqual(['B', 'A']);
    await expect(service.getAllEntries()).resolves.toEqual([
      ['b', 'B'],
      ['a', 'A'],
    ]);
  });

  it.each([
    { method: 'setItem', run: () => service.set('key', 'value') },
    { method: 'removeItem', run: () => service.remove('key') },
    { method: 'clear', run: () => service.clear() },
  ] as const)(
    'waits for $method and propagates errors',
    async ({ method, run }) => {
      const pending = Symbol('pending');
      storage[method].mockReturnValueOnce(
        new Promise(() => {
          // Leave the storage operation pending while checking the service.
        })
      );

      await expect(
        Promise.race([run(), Promise.resolve(pending)])
      ).resolves.toBe(pending);

      storage[method].mockRejectedValueOnce(error);
      await expect(run()).rejects.toBe(error);
    }
  );
});
