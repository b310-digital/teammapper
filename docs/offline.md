# Offline build

The offline build is a static copy of the TeamMapper frontend that runs without
a backend. It stores every map in the visitor's browser. Any static host can
serve it. A service worker caches the site, so after the first visit the site
also loads without a network.

## Build

```bash
pnpm install
pnpm --filter teammapper-frontend run build:offline
```

The script builds the workspace packages, generates the settings, and compiles
the frontend with the `production` and `offline` configurations. The site lands
in `teammapper-frontend/dist-offline/browser`.

`scripts/generate-offline-settings.mjs` writes the settings. The system
settings start from `DEFAULT_SYSTEM_SETTINGS` in `packages/shared`, the
defaults the server uses, with the version from
`teammapper-backend/package.json` and with sharing, pictograms and AI off.
The user settings come from `teammapper-backend/config/settings.default.json`. `IMPRINT_URL` and `PRIVACY_URL` in the environment of
the build set the legal links. To change any other setting, edit the defaults
or the script and rebuild.

## Host

Copy the contents of `dist-offline/browser` to the static host. The site needs
no server logic.

- The site uses hash routing, so a visitor's reload or bookmark never asks the
  host for a path that does not exist. The host needs no rewrite rules.
- The site uses `<base href="./">`, so it works from the root of a domain and
  from a subpath such as `https://example.org/teammapper/`.

The `website-offline` branch contains the IONOS Deploy Now workflows.
Its `teammapper-build.yaml` runs `build:offline-site` and publishes
`teammapper-frontend/dist-offline/browser`. Keep the deployment files on
that branch when bringing in a reviewed release from `main`.

Keep the origin (scheme, host and port) of the site fixed. The browser ties
stored maps to the origin, so a new domain starts empty and leaves the maps
under the old origin orphaned.

Serve over HTTPS or localhost. Revalidate `index.html`, `ngsw.json` and
`ngsw-worker.js` so clients can discover releases. Keep previous hashed
assets available while older tabs are open. Use a separate origin for
staging because paths on the same origin share browser storage.

## Verify a release

1. Run the frontend unit tests and the offline Playwright suite before
   promoting the build. The `offline-mode` label enables the browser tests
   on pull requests.
2. On the start page, verify the displayed version against the bundled
   settings. Wait for **Ready offline**, disconnect and reopen a saved map.
   Worker registration alone does not mean all required files are cached.
3. Reconnect or choose **Check for updates**. On a map, click the save
   status beside **Offline mode** to open these controls. **Later** keeps
   this tab open. Check again to reopen the prompt. **Update now** waits
   for pending writes and reloads only when they succeed.

The worker uses `teammapper-frontend/ngsw-config.json`. Readiness checks
the prefetched app files in one scoped Angular cache. When upgrading Angular,
run the production service worker tests to verify its cache names and layout.

## Where the data lives

By default the browser stores maps in IndexedDB under the origin of the site:

- Map records and node images live in the database `teammapper-offline`.
- The content of each map lives in its own database, `teammapper-map-<uuid>`.

When IndexedDB is unavailable, the app falls back to localStorage. It uses
Web Locks to save edits from different tabs in turn. If the browser provides
neither IndexedDB nor Web Locks, edit each map in one tab at a time.

Another domain, another browser, another device or a private window sees none
of these maps. Clearing the browser data for the site deletes them.

The build limits an image to 150,000 bytes and the images of one map to
2,000,000 bytes.

## Change how maps are stored

Each map stores the format number of the build that saved it. To change how
maps are stored, add a data migration to
`teammapper-frontend/src/app/core/services/map-backend/local/migrations/`:

1. Write it in its own file, such as `0002-<what-it-changes>.ts`.
2. Append it to `DATA_MIGRATIONS` in `data-migrations.ts`. One plus the length
   of that list sets the format number of the build.
3. Never edit or remove a released migration.
4. Write the migration so that a second run on the same map changes nothing.

Only storage changes need a format increase. The frontend CI tests require
consecutive migration numbers starting at 2. They open unstamped and format 1
maps from `src/test/offline-map-fixtures.ts` twice with the current migration
list. Add a fixture for each new layout without rewriting earlier examples.
Keep the JSON import and export version separate from the browser format.

A build migrates a map when it opens the map. First it asks open tabs of
older builds to stop saving, and waits up to ten seconds for them. Tabs reach
each other through the lock `teammapper-offline-writers-<format number>` and
the channel `teammapper-offline-format`. Never rename either: released builds
use them.

An older tab stops editing and commits its pending changes before releasing
its lock. A failed save keeps the lock until a retry succeeds or the tab
closes. A browser without Web Locks cannot safely raise the format of existing
maps. Use HTTPS from the first deployment.

## Recover from a failed update

- **Save failed.** Keep the tab open. Export the map as JSON before closing
  it. Free space without clearing this site's data and click the save warning
  to retry. The next edit also retries pending changes. Unsaved changes live
  only in that tab.
- **Another tab blocked the update.** Visit each older tab, resolve any save
  warning and close it. Reload the new tab and open the map again.
- **Migration failed.** The app checks the main root, parent links and arrow
  endpoints on a working copy. A failed check or aborted transaction leaves
  the stored map unchanged. Reopen it after installing a corrected release.

## Roll back a deployment

Keep the previous production artifact. If the storage format is unchanged,
redeploy it on the same origin. After a format increase, ship a corrective
build that retains the highest released format and its migrations. Revert
the affected application changes and add a forward repair step for maps
already converted. Test both an untouched map and an upgraded map. Never
lower the stored format marker or clear browser data. The marker can advance
before any individual map migrates, so an older build can refuse access
even after a timeout.

## Back up

Export a map as JSON from the export dialog and keep the file. Import the file
on the start page to restore the map in the same or another browser. The
notice on the map list reminds visitors of this.

## Switched off

The offline build has no backend, so these features are off:

- Sharing and duplication
- Pictograms
- AI generation
- The deletion date: maps stay until the visitor deletes them
- Collaboration: only one visitor edits a map

The app shows an "Offline mode" badge in two places:

- On the start page, in the header and under the heading. The badge under the
  heading states that nobody else sees the maps and changes do not sync with
  peers.
- On the map screen, after the client list. The badge's tooltip shows the
  same statement.

## Known limit

Two tabs on the same map do not sync. A tab shows the edits of the other tab
after a reload.
