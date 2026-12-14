import { test as base, expect, Page } from '@playwright/test';
import { createMap } from '../e2e/helpers';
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
