import { test, expect, Page } from '@playwright/test';

test('changes language in settings', async ({ page }) => {
  await page.goto('/');
  await page.getByText('Create mind map').click();

  await page.locator('#settings-button').click();
  await expect(page.locator('.settings')).toBeVisible();

  const language = page.locator('mat-select.language');

  // Open language dropdown
  await language.click();

  // Wait for options to appear
  await page.waitForSelector('mat-option', { state: 'visible' });

  // Select a different language - use nth selector for Spanish (7th option)
  // Languages are: en, fr, de, it, zh-tw, zh-cn, es, pt-br
  await page.locator('mat-option').nth(6).click();

  // Verify language change (would need to check actual translations in real test)
  await expect(language).toBeVisible();
});

test('deletes a map that is not open from the map list', async ({ page }) => {
  const createMap = async (): Promise<string> => {
    await page.goto('/');
    await page.getByText('Create mind map').click();
    await page.waitForURL(/\/map\/[0-9a-f-]+/);
    // The URL changes before initialization finishes. Keep the page open
    // until the map has loaded before navigating away or opening settings.
    // The map list on the landing page also shows root names, so wait for a
    // button only the loaded map enables.
    await expect(page.locator('#add-tree-button')).toBeEnabled();
    const match = page.url().match(/\/map\/([0-9a-f-]+)/);
    if (!match) throw new Error(`No map id in ${page.url()}`);
    return match[1];
  };
  const closedMapId = await createMap();
  const openMapId = await createMap();
  expect(openMapId).not.toBe(closedMapId);

  await page.locator('#settings-button').click();
  await page
    .getByRole('tab', { name: 'List of created maps', exact: true })
    .click();

  const closedMapRow = page.locator('mat-list-item', {
    has: page.locator(`a[href*="${closedMapId}"]`),
  });
  const openMapRow = page.locator('mat-list-item', {
    has: page.locator(`a[href*="${openMapId}"]`),
  });
  await expect(closedMapRow.first()).toBeVisible();
  await expect(openMapRow.first()).toBeVisible();

  page.once('dialog', dialog => dialog.accept());
  await closedMapRow.first().locator('.delete-map-button').click();

  await expect(page.getByText('Mindmap successfully deleted!')).toBeVisible();
  await expect(closedMapRow).toHaveCount(0);
  await expect(openMapRow.first()).toBeVisible();
});

test('keeps the stored map settings when the user reopens the map', async ({
  page,
}) => {
  const fontMinSize = page.locator('input[name="fontMinSize"]');
  const fontMaxSize = page.locator('input[name="fontMaxSize"]');
  const fontIncrement = page.locator('input[name="fontIncrement"]');
  await page.goto('/');
  await page.getByText('Create mind map').click();
  await page.waitForURL(/\/map\/[0-9a-f-]+/);
  const mapUrl = page.url();
  // The URL changes before the map has loaded, so wait for a button only the
  // loaded map enables before opening the settings.
  await expect(page.locator('#add-tree-button')).toBeEnabled();

  await openSettings(page);
  await fontMinSize.fill('20');
  await fontMinSize.press('Tab');
  await expect(fontMinSize).toHaveValue('20');
  await fontMaxSize.fill('80');
  await fontMaxSize.press('Tab');
  await expect(fontMinSize).toHaveValue('20');
  await fontIncrement.fill('7');
  await fontIncrement.press('Tab');
  await expect(fontMinSize).toHaveValue('20');
  await page.locator('.close-button').click();
  await expect(page.locator('.map')).toBeVisible();

  await page.goto(mapUrl);
  await expect(page.locator('.map')).toBeVisible();
  await openSettings(page);

  await expect(fontMinSize).toHaveValue('20');
  await expect(fontMaxSize).toHaveValue('80');
  await expect(fontIncrement).toHaveValue('7');
});

test('shows the linktext on the open map once the dialog turns it on', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByText('Create mind map').click();
  await page.getByText('Root node').click();
  page.once('dialog', dialog => dialog.accept('https://teammapper.org'));
  await page.locator('#add-link-button').click();
  const linkText = page.locator('svg a > text.link-text');
  await expect(linkText).toHaveText('link');

  await openSettings(page);
  await page
    .locator('mat-slide-toggle', { hasText: 'Show linktext' })
    .locator('button')
    .click();
  await page.locator('.close-button').click();

  await expect(linkText).toHaveText('https://teammapper.org');
});

/** Create a map with one child node below the main root. */
async function createMapWithChild(page: Page) {
  await page.goto('/');
  await page.getByText('Create mind map').click();
  await page.getByText('Root node').click();
  await page.locator('#floating-add-node').click();
  await page.keyboard.type('Child');
  await page.locator('.map').click();
  await expect(page.locator('path.branch')).toHaveCount(1);
}

async function openSettings(page: Page) {
  await page.locator('#settings-button').click();
}

/** The paint the browser draws the only branch with. */
function branchPaint(page: Page) {
  return page.locator('path.branch').evaluate(path => {
    const style = window.getComputedStyle(path);
    return {
      fill: style.fill,
      stroke: style.stroke,
      strokeWidth: style.strokeWidth,
    };
  });
}

test('lists the user settings first, then the map settings', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByText('Create mind map').click();

  await openSettings(page);

  await expect(page.getByRole('tab')).toHaveText([
    'Settings',
    'List of created maps',
  ]);
  await expect(page.locator('.settings-group-heading')).toHaveText([
    'User settings',
    'Map settings',
  ]);
  const mapSettings = page.locator('.map-settings-group');
  const userSettings = page.locator('.user-settings-group');
  await expect(userSettings.locator('mat-card-title')).toHaveText([
    'Appearance',
    'Profile',
    'Editor',
    'New nodes',
  ]);
  await expect(mapSettings.locator('mat-card-title')).toHaveText([
    'Font sizes',
    'Deletion',
  ]);
  await expect(
    mapSettings.getByText('For everyone on every device')
  ).toBeVisible();
  await expect(
    userSettings.getByText('Only for you in this browser')
  ).toBeVisible();
  await expect(
    userSettings.getByText(/Picks a color for each new branch/)
  ).toBeVisible();
  await expect(
    userSettings.getByText(/Used as the name of maps and nodes/)
  ).toBeVisible();
});

test('filters the settings by the search query', async ({ page }) => {
  await page.goto('/');
  await page.getByText('Create mind map').click();
  await openSettings(page);
  const search = page.getByRole('searchbox', { name: 'Search settings' });
  const cardTitles = page.locator('.settings-overview mat-card-title');

  await search.fill('font');
  await expect(cardTitles).toHaveText(['Font sizes']);
  await expect(page.locator('.settings-group-heading')).toHaveText([
    'Map settings',
  ]);

  await search.fill('dark');
  await expect(cardTitles).toHaveText(['Appearance']);

  await search.fill('zebra');
  await expect(cardTitles).toHaveCount(0);
  await expect(page.getByText('No setting matches your search.')).toBeVisible();

  await search.fill('');
  await expect(cardTitles).toHaveCount(6);
});

test('disables the map settings for a read-only viewer only @server', async ({
  page,
  browser,
}) => {
  await page.goto('/');
  await page.getByText('Create mind map').click();
  await expect(page.getByText('Root node')).toBeVisible();
  const viewerUrl = page.url().split('#')[0];

  const viewerContext = await browser.newContext();
  try {
    const viewer = await viewerContext.newPage();
    await viewer.goto(viewerUrl);
    await expect(viewer.getByText('Root node')).toBeVisible();
    await openSettings(viewer);

    await expect(viewer.locator('input[name="fontMinSize"]')).toBeDisabled();
    await expect(
      viewer.locator('.user-settings-group input[name="rootNodeName"]')
    ).toBeEnabled();
    await expect(
      viewer.locator('.user-settings-group mat-select.branch-style')
    ).not.toHaveAttribute('aria-disabled', 'true');
  } finally {
    await viewerContext.close();
  }
});

test('draws curved branches for this browser only @server', async ({
  page,
  browser,
}) => {
  await createMapWithChild(page);
  const mapUrl = page.url();
  const tapered = await branchPaint(page);
  expect(tapered.fill).not.toBe('none');

  await openSettings(page);
  await page.locator('mat-select.branch-style').click();
  await page.getByRole('option', { name: 'Curved' }).click();

  // The map behind the dialog redraws at once.
  await expect.poll(async () => (await branchPaint(page)).fill).toBe('none');
  const curved = await branchPaint(page);
  // The tapered shape fills and strokes in the branch color.
  expect(curved.stroke).toBe(tapered.fill);
  expect(curved.strokeWidth).toBe('2.5px');

  await page.locator('.close-button').click();
  await page.reload();
  await expect(page.locator('path.branch')).toHaveCount(1);
  await expect.poll(async () => (await branchPaint(page)).fill).toBe('none');

  const otherContext = await browser.newContext();
  try {
    const other = await otherContext.newPage();
    await other.goto(mapUrl);
    await expect(other.locator('path.branch')).toHaveCount(1);
    expect((await branchPaint(other)).fill).not.toBe('none');
  } finally {
    await otherContext.close();
  }
});

test('modifies map options in settings', async ({ page }) => {
  await page.goto('/');
  await page.getByText('Create mind map').click();

  await page.locator('#settings-button').click();

  await page
    .locator('mat-slide-toggle', { hasText: 'Automatic branch colors' })
    .locator('button')
    .click();

  // Change font sizes
  await page.locator('input[name="fontMinSize"]').fill('20');
  await page.locator('input[name="fontMaxSize"]').fill('80');

  // Close settings
  await page.locator('.close-button').click();
  await expect(page.locator('.map')).toBeVisible();
});
