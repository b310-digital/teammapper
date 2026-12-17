import { test as base, expect, Page } from '@playwright/test';
import { addChild, createMap } from '../e2e/helpers';
import { PRODUCTION_BUILD_PORT } from '../playwright.offline.config';

/** Points every page at the static server of the production offline build. */
const test = base.extend({
  baseURL: async ({ baseURL }, use) => {
    if (!baseURL) throw new Error('The offline suite needs a base URL');
    const url = new URL(baseURL);
    url.port = String(PRODUCTION_BUILD_PORT);
    await use(url.href);
  },
});

interface WorkerManifest {
  assetGroups: { name: string; urls: string[] }[];
}

/** Counts the files the worker's cache of the `app` asset group holds. */
function countCachedAppFiles(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const names = (await caches.keys()).filter(name =>
      name.endsWith(':assets:app:cache')
    );
    const counts = await Promise.all(
      names.map(async name => (await (await caches.open(name)).keys()).length)
    );
    return counts.reduce((sum, count) => sum + count, 0);
  });
}

/**
 * Waits until the worker has cached every prefetched file. `ready` resolves
 * earlier.
 */
async function waitForCachedSite(page: Page) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  const manifest: WorkerManifest = await (
    await page.request.get('ngsw.json')
  ).json();
  const appFiles = manifest.assetGroups.find(group => group.name === 'app');
  if (!appFiles) throw new Error('ngsw.json lists no app asset group');
  await expect
    .poll(() => countCachedAppFiles(page), { timeout: 60 * 1000 })
    .toBe(appFiles.urls.length);
}

test('loads the site and creates a map without a network', async ({ page }) => {
  // The worker registers once the app is stable, or after 30 seconds.
  test.setTimeout(120 * 1000);
  await page.goto('/');
  // CI reaches the site on localhost, so a skip there would hide a failure.
  test.skip(
    !process.env.CI && !(await page.evaluate(() => window.isSecureContext)),
    'A browser registers a service worker in a secure context only'
  );
  await waitForCachedSite(page);
  await expect(page.getByText('Ready offline', { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByText(/TeamMapper \d+\./)).toBeVisible();

  // WebKit can fail navigation before the worker handles it when Playwright
  // emulates offline mode. Disconnect this context at the test server instead.
  await page
    .context()
    .addCookies([{ name: 'offline', value: '1', url: page.url() }]);
  const reachable = await page.evaluate(() =>
    fetch('/?ngsw-bypass').then(
      () => true,
      () => false
    )
  );
  expect(reachable).toBe(false);
  // createMap navigates to the site. Start from a fresh tab with no loaded app.
  await createMap(await page.context().newPage());
});

/** Fail only map updates, leaving the map list and worker cache available. */
async function failWrites(page: Page, failure: 'abort' | 'quota') {
  await page.evaluate(kind => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (
        this.name !== 'maps' ||
        this.transaction.db.name !== 'teammapper-offline-json'
      )
        return put.call(this, value, key);
      if (kind === 'quota')
        throw new DOMException('Full', 'QuotaExceededError');
      const request = put.call(this, value, key);
      this.transaction.abort();
      return request;
    };
    window.addEventListener(
      'restore-storage',
      () => {
        IDBObjectStore.prototype.put = put;
      },
      { once: true }
    );
  }, failure);
}

for (const failure of ['abort', 'quota'] as const) {
  test(
    'waits for the JSON map to save before updating the app: ' + failure,
    async ({ page, context }) => {
      test.setTimeout(120_000);
      await createMap(page);
      test.skip(
        !process.env.CI && !(await page.evaluate(() => window.isSecureContext)),
        'Requires a secure origin'
      );
      await waitForCachedSite(page);
      // Bring the tab under the first worker before publishing the next build.
      await page.reload();
      await expect(page.locator('#add-tree-button')).toBeEnabled();
      await context.addCookies([
        { name: 'upgrade-test', value: 'next', url: page.url() },
      ]);
      const status = page.locator('teammapper-offline-badge .save');
      await expect(status).toContainText('Saved');
      await status.click();
      const check = page.getByRole('button', { name: 'Check for updates' });
      await check.click();
      const update = page.getByRole('button', { name: 'Update now' });
      await expect(update).toBeVisible({ timeout: 60000 });
      await page.getByRole('button', { name: 'Later' }).click();
      await expect(update).toBeHidden();
      await status.click();
      await check.click();
      await expect(update).toBeVisible();
      await failWrites(page, failure);
      await addChild(page, 'Root node', 'Last edit');
      const retry = page.getByText('Keep this tab open', { exact: false });
      await expect(retry).toBeVisible();
      await expect(status).toContainText('Not saved');
      await update.click();
      await expect(page.getByText('Last edit', { exact: true })).toBeVisible();
      await page.evaluate(() =>
        window.dispatchEvent(new Event('restore-storage'))
      );
      await retry.click();
      await expect(retry).not.toBeVisible();
      await Promise.all([page.waitForEvent('load'), update.click()]);
      await expect(page.getByText('Last edit', { exact: true })).toBeVisible();
    }
  );
}

test('offers a downloaded update on reconnect and reopens the saved map', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await createMap(page);
  test.skip(
    !process.env.CI && !(await page.evaluate(() => window.isSecureContext)),
    'Requires a secure origin'
  );
  await waitForCachedSite(page);
  await page.reload();
  await expect(page.locator('#add-tree-button')).toBeEnabled();
  await addChild(page, 'Root node', 'Before reconnect');
  await context.addCookies([
    { name: 'upgrade-test', value: 'next', url: page.url() },
  ]);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const update = page.getByRole('button', { name: 'Update now' });
  await expect(update).toBeVisible({ timeout: 60_000 });
  await Promise.all([page.waitForEvent('load'), update.click()]);
  await expect(page.getByText('Root node', { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(
    page.getByText('Before reconnect', { exact: true })
  ).toBeVisible();
});
