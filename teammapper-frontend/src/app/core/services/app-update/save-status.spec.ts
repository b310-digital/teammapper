import { SaveStatus } from './save-status';

it('keeps a failed save visible when another map finishes writing', () => {
  const saves = new SaveStatus();
  const first = {};
  const second = {};
  saves.set(first, 'SAVING');
  expect(saves.label()).toBe('OFFLINE_MODE.SAVING');
  saves.set(first, 'UNSAVED');
  saves.set(second, 'SAVING');
  saves.set(second, 'SAVED');
  expect(saves.label()).toBe('OFFLINE_MODE.UNSAVED');
  saves.set(first, 'SAVED');
  expect(saves.saved()).toBe(true);
});
