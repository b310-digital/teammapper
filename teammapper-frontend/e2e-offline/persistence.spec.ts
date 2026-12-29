import { test, expect, Page } from '@playwright/test';
import path from 'path';
import { readFileSync } from 'node:fs';
import { parseMapFile } from '@teammapper/shared';
import {
  addChild,
  arrows,
  connectWithArrow,
  createMap,
  createMapWithTwoChildren,
} from '../e2e/helpers';

const IMAGE_PATH = path.join(
  __dirname,
  '..',
  'e2e',
  'fake-data',
  'radial-tree.png'
);
const MAP_FILE_PATH = path.join(
  __dirname,
  '..',
  'e2e',
  'fake-data',
  'test-map.json'
);

/** The arrows flag ships off and gates the connect button. */
async function enableArrows(page: Page) {
  await page.route('**/settings.offline.json', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.systemSettings.featureFlags.arrows = true;
    await route.fulfill({ response, json });
  });
}

/** Wait for the IndexedDB transaction before reloading the page. */
async function waitForSavedImage(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const id = location.hash.split('/')[2]?.split('#')[0];
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('teammapper-offline-json');
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        try {
          return await new Promise<boolean>((resolve, reject) => {
            const transaction = db.transaction(['maps', 'images']);
            const map = transaction.objectStore('maps').get(id);
            const images = transaction.objectStore('images').get(id);
            transaction.oncomplete = () => {
              const json: string = map.result?.json ?? '';
              resolve(
                json.includes('image:') &&
                  !json.includes('data:image/') &&
                  images.result?.size === 1
              );
            };
            transaction.onabort = () => reject(transaction.error);
          });
        } finally {
          db.close();
        }
      })
    )
    .toBe(true);
}

async function reloadMap(page: Page) {
  await waitForSavedImage(page);
  await page.reload();
  await expect(page.locator('#add-tree-button')).toBeEnabled();
}

/** Selects the node named `name` and gives it the test image. */
async function addImage(page: Page, name: string) {
  await page.getByText(name, { exact: true }).click();
  await page.locator('#image-upload').setInputFiles(IMAGE_PATH);
  await expect(page.locator('svg image')).toHaveCount(1);
}

/** Imports the JSON map file through the toolbar. */
async function importJson(page: Page) {
  await page.locator('#menu-import').click();
  const fileChooser = page.waitForEvent('filechooser');
  await page.getByText('JSON').click();
  await (await fileChooser).setFiles(MAP_FILE_PATH);
  await expect(page.getByText('test', { exact: true })).toBeVisible();
}

/** Exports the map through the toolbar button titled `title`. */
async function exportMap(page: Page, title: string) {
  await page.locator('#menu-export').click();
  const download = page.waitForEvent('download');
  await page.locator(`button[title='${title}']`).click();
  expect(await (await download).failure()).toBeNull();
}

/** Records the URL of every request and websocket the page opens. */
function recordTraffic(page: Page): URL[] {
  const urls: URL[] = [];
  page.on('request', request => urls.push(new URL(request.url())));
  page.on('websocket', socket => urls.push(new URL(socket.url())));
  return urls;
}

/**
 * True when `url` leaves the site or reaches the server's endpoints. The
 * browser answers a data: or blob: URL itself.
 */
function needsServer(url: URL, siteHost: string): boolean {
  if (url.protocol === 'data:' || url.protocol === 'blob:') return false;
  return url.host !== siteHost || /^\/(api|yjs)(\/|$)/.test(url.pathname);
}

test('keeps edits, a node image and an arrow across a reload', async ({
  page,
}) => {
  await enableArrows(page);
  await createMapWithTwoChildren(page);
  await addChild(page, 'Alpha', 'Alpha child');
  await connectWithArrow(page, 'Alpha', 'Beta');
  await expect(arrows(page)).toHaveCount(1);
  await addImage(page, 'Beta');

  await reloadMap(page);

  await expect(page.getByText('Alpha child', { exact: true })).toBeVisible();
  await expect(page.getByText('Beta', { exact: true })).toBeVisible();
  await expect(arrows(page)).toHaveCount(1);
  await expect(page.locator('svg image')).toHaveCount(1);
  await expect(page.locator('svg image')).toHaveAttribute('href', /^blob:/);
});

test('hands edit access to a waiting tab with the latest saved map', async ({
  page,
}) => {
  await createMap(page);
  const secondTab = await page.context().newPage();
  await secondTab.goto(page.url());
  await expect(secondTab.getByText('Root node', { exact: true })).toBeVisible();
  await expect(secondTab.locator('#add-tree-button')).toBeDisabled();

  await addChild(page, 'Root node', 'From the first tab');
  await addImage(page, 'From the first tab');
  await expect(
    secondTab.getByText('From the first tab', { exact: true })
  ).toHaveCount(0);
  // Leaving the map within the app flushes pending edits before handing off.
  await page.evaluate(() => (location.hash = '/'));
  await expect(secondTab.locator('#add-tree-button')).toBeEnabled();
  await expect(
    secondTab.getByText('From the first tab', { exact: true })
  ).toBeVisible();
  await expect(secondTab.locator('svg image')).toHaveAttribute(
    'href',
    /^blob:/
  );
  await addChild(secondTab, 'Root node', 'From the second tab');
});

test('downloads and restores a map from the offline map list', async ({
  page,
}, testInfo) => {
  await enableArrows(page);
  await createMapWithTwoChildren(page);
  await connectWithArrow(page, 'Alpha', 'Beta');
  await addImage(page, 'Beta');
  const original = page.url();
  await waitForSavedImage(page);
  await page.evaluate(() => (location.hash = '/'));

  const downloaded = page.waitForEvent('download');
  await page
    .getByRole('button', { name: 'Download backup: Root node' })
    .click();
  const backupPath = testInfo.outputPath('backup.json');
  await (await downloaded).saveAs(backupPath);

  await page
    .locator('input[accept=".json,application/json"]')
    .setInputFiles(backupPath);
  const maps = page.getByRole('link', { name: 'Root node', exact: true });
  await expect(maps).toHaveCount(2);
  const links = await maps.evaluateAll(links =>
    links.map(link => (link as HTMLAnchorElement).href)
  );
  const restored = links.find(url => url !== original);
  if (!restored) throw new Error('Missing restored map');
  await page.goto(restored);
  await expect(page.getByText('Beta', { exact: true })).toBeVisible();
  await expect(arrows(page)).toHaveCount(1);
  await expect(page.locator('svg image')).toHaveAttribute('href', /^blob:/);
});

test('positions nodes when restoring an older JSON file without coordinates', async ({
  page,
}) => {
  const { nodes } = parseMapFile(readFileSync(MAP_FILE_PATH, 'utf8'));
  const legacyNodes = nodes.map(node => ({ ...node, coordinates: undefined }));

  await page.goto('/');
  await page.locator('input[accept=".json,application/json"]').setInputFiles({
    name: 'older-map.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(legacyNodes)),
  });
  await page.getByRole('link', { name: 'Root node', exact: true }).click();

  const root = page.locator('g.node').filter({ hasText: 'Root node' });
  const child = page.locator('g.node').filter({ hasText: 'test' });
  await expect(root).toBeVisible();
  await expect(child).toBeVisible();
  expect(await child.getAttribute('transform')).not.toBe(
    await root.getAttribute('transform')
  );
});

test('requests nothing from a server', async ({ page, baseURL }) => {
  if (!baseURL) throw new Error('The offline suite needs a base URL');
  const traffic = recordTraffic(page);

  await createMapWithTwoChildren(page);
  await addImage(page, 'Alpha');
  await reloadMap(page);
  await expect(page.getByText('Beta', { exact: true })).toBeVisible();
  await importJson(page);
  await exportMap(page, 'Exports the map as JSON');
  await exportMap(page, 'Exports the map as PNG');

  expect(traffic.length).toBeGreaterThan(0);
  const siteHost = new URL(baseURL).host;
  expect(
    traffic.filter(url => needsServer(url, siteHost)).map(url => url.href)
  ).toEqual([]);
});
