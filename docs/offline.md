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

Choose a static host, domain and deployment workflow that fit your setup.
Hosting options include

- IONOS static hosting
- GitHub Pages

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

The offline build stores each map as a versioned JSON map file in the
`teammapper-offline-json` IndexedDB database. The file stores image references,
arrows, map settings, creation date and last modification date. Image bytes
live in a separate store. A single transaction commits the map and any
changes to its images. Where IndexedDB is unavailable, the browser can use
localStorage with image data saved under separate keys.

Editing uses Web Locks, which requires HTTPS or localhost. Each map has
one editable tab. Additional tabs show the last saved copy read-only. When
the editor leaves the map, the next waiting tab reloads the committed copy
before it enables editing.

Another domain, another browser, another device or a private window sees none
of these maps. Clearing the browser data for the site deletes them.

Image uploads are limited to 150,000 bytes per image and 2,000,000 bytes per map.

### Maps from earlier offline builds

The JSON map list only shows maps saved in the JSON format. Earlier offline
builds stored Yjs updates and map records in separate browser storage.
To bring those maps into this build, open the previous build on the same
origin, export each map as JSON and restore the files from the map list.

### Recover from a failed save

Keep the editor tab open. The browser keeps the last committed copy. Free
space without clearing this site's data and click the save warning to retry.
The next edit also retries the pending changes. To save unsaved changes in a
separate file, export the open map as JSON.

## Back up and restore

Use **Download backup** beside a map or **Download all backups** in the map
list. These downloads contain the last committed edits, including node images,
arrows, map settings and dates. You can download backups without opening maps.

Use **Restore backup** in the map list to load either file on this browser or
another device. Restored maps get new addresses, and existing maps stay in
the list. Standard TeamMapper JSON exports also work with **Restore backup**.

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
