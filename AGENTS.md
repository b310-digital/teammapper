# Agents

This file holds rules for working in this repository. Never use it as a
changelog: git history already records what changed. Every entry states a rule
you have to follow, or a fact you need in order to follow one. Delete an entry
when it stops being true instead of appending a note that supersedes it.

Keep environment-specific setup out of this file. Container names, addresses,
ports, cache directories and endpoints belong in `docker-compose.yml`, the
README, or a gitignored config.

## Vocabulary

`docs/glossary.md` defines every domain concept and fixes one term per concept.
Read it before naming anything, and use its terms in code, comments, commit
messages and documentation. The core object is a **mind map**, short form
**map**. Never call it a board, a canvas, a diagram or a document. The glossary
opens with a table of the other words to avoid.

Add an entry when you introduce a concept, and correct one when a rename makes
it wrong.

Keep glossary entries short and domain-specific, with no code or implementation
details. Use standard mind mapping terms for concepts the glossary does not
yet define.

## Test fixtures

Never write binary data into a test: no byte arrays, no base64 literals, no
buffers filled by hand. A reader cannot tell what such bytes hold. Load a file
the repository already ships instead, such as the TeamMapper logo in
`teammapper-frontend/src/assets/icons/`, and take the smallest variant that
serves the test. `teammapper-backend/test/imageFixtures.ts` loads the logo for
the backend specs. Do not commit a binary file whose only purpose is a test.

## E2E tests

The suite in `teammapper-frontend/e2e` drives a browser in the `playwright`
container, because the `app` container installs none. Two variables on the `app`
service in `docker-compose.yml` wire that up, and
`teammapper-frontend/playwright.config.ts` reads both:

- `TESTING_PLAYWRIGHT_WS_ENDPOINT` makes the config pass `connectOptions`.
  Without it Playwright launches a browser inside the `app` container and every
  test fails with a missing executable. Do not answer that failure with
  `npx playwright install`: no browser belongs in the `app` container.
- `TESTING_PLAYWRIGHT_BASE_URL` sets `baseURL`. Without it the fallback is
  `http://localhost:4200`, which inside the `playwright` container is the
  browser's own loopback, where nothing listens.

A shell can lack both variables even inside the `app` container. When the
browser fails to launch with a missing executable, read the two values from the
`app` service in `docker-compose.yml` and pass them on the command line:
`env TESTING_PLAYWRIGHT_WS_ENDPOINT=<value> TESTING_PLAYWRIGHT_BASE_URL=<value> pnpm run test:e2e`.

Run the suite with `pnpm run test:e2e`. The config declares the backend and the
frontend as `webServer` entries with `reuseExistingServer`, so it adopts servers
already listening on 3000 and 4200 and starts nothing.

The config declares two projects, `webkit` and `chromium`, and every test must
pass in both. CI runs `webkit` alone to keep the job short, so run `chromium`
locally before you push a change to the suite. Point the browser at the `teammapper` network alias of the `app`
service, never at the hostname `app`: Chromium's HSTS preload list covers the
`.app` top-level domain, so it upgrades `http://app:4200` to https and fails
with `ERR_SSL_PROTOCOL_ERROR`. A new alias also needs an entry in
`allowedHosts` of the `serve` target in `teammapper-frontend/angular.json`.

`pnpm run test:e2e:offline` in `teammapper-frontend` runs the suite against
the offline build. `playwright.offline.config.ts` lists the web specs it
reuses plus `e2e-offline/`, and starts the offline dev server alone. Keep it
free of the backend: a spec that needs the server does not belong in the
offline list. When a reused spec holds a test that needs the server, tag that
test by ending its title with `@server`: the offline config excludes the tag,
and the web config runs the test as before.
The offline dev server listens on 4200 like the web one, so stop the web dev
server first, or `reuseExistingServer` tests the web build instead.

Only the offline build may register a service worker. Keep `serviceWorker`
`false` in the base build options. `e2e-offline/service-worker.spec.ts` runs
against the built site, because the worker rejects files the dev server
rewrites. The spec skips itself in the docker setup, where the browser has no
secure context.

Three version strings must match, because the protocol between client and
server is not stable across versions:

1. `@playwright/test` in `teammapper-frontend/package.json`
2. the `mcr.microsoft.com/playwright:vX.Y.Z-noble` image tag in
   `docker-compose.yml`
3. the `playwright@X.Y.Z` that the `playwright` service's `command` runs. The
   image ships browsers but no Playwright package, so an unpinned `npx
   playwright` fetches the newest release, which rejects an older client and
   cannot find the image's browsers.

Bump all three in the same commit.

## Node version

Every `package.json` declares the minimum Node version in `engines.node`.
Change all of them in the same commit. `engineStrict` in `pnpm-workspace.yaml`
makes `pnpm install` fail below that floor.

`NODE_VERSION` in the `Dockerfile` sets the version the image ships. Keep it at
or above the floor.

## Dev server and workspace packages

The `serve` target in `teammapper-frontend/angular.json` sets
`"prebundle": false`. Keep it off. Vite keys its prebundle cache on the lockfile
and the config, so a rebuilt `packages/*/dist` leaves both unchanged and
`ng serve` keeps serving the old build of `@teammapper/mmp`. A fresh checkout,
such as CI, has no cache and runs the current build, so the two disagree.
Excluding the workspace packages from prebundling does not work either: Vite
then resolves the bare imports they leave external, such as `d3`, from the
frontend, which does not depend on them.

## Formatting and lint scope

`.prettierrc` at the repository root is the one prettier config, and every
workspace inherits it. `teammapper-backend/.prettierrc.json` is the only
override, and exists because the backend writes no semicolons. Do not add a
third: prettier applies the nearest file and ignores the rest, so a copy forks
the rules without anyone noticing.

Keep `.editorconfig` in agreement with it. Prettier reads `.editorconfig`
wherever no prettier config applies, so an `indent_size` that disagrees
reformats every workspace that lacks one.

Each workspace defines `format` to write and `format:check` to verify. CI runs
`pnpm run format:check`, which fans out to all of them. Give a new workspace
both scripts, or nothing checks its formatting.

`teammapper-frontend/angular.json` lists the directories `ng lint` reads in
`lintFilePatterns`. A directory left out of that list goes unlinted, whatever
`eslint.config.js` matches.

## TypeScript strictness

Every workspace sets `strict: true` with no flag turned back off. Angular
additionally checks templates with `strictTemplates`,
`strictInjectionParameters` and `strictInputAccessModifiers`.

Follow six rules:

1. Write class fields that pass `strictPropertyInitialization`: initialize them,
   or declare them `T | null` and assign later.
2. Never silence a type error with `!` or `as any`. A non-null assertion moves
   the failure to runtime. Narrow the value, or change the type so the null case
   is representable.
3. TypeORM entity columns are the one exception to rule 2 in shipped code, and
   they take a definite assignment assertion (`name!: string | null`). TypeORM
   assigns them on hydrate and on insert, and an initializer would emit a real
   assignment, which makes the insert write that value instead of letting the
   column default apply. The assertion erases. The emitted JavaScript stays
   identical, and so does the metadata TypeORM derives the schema from. A test
   may also use `!` on a value it created itself a few lines earlier.
4. For a value that is missing only until setup runs, write one accessor that
   throws (see `MmpService.map`, `YjsSyncService.doc` and
   `DialogShareComponent.qrCodeCanvas`) instead of spreading `?.` across every
   use. A view query that resolves after the view exists can instead be a
   signal query: `viewChild.required<ElementRef<HTMLElement>>('map')`.
5. Narrow with `error instanceof Error` before reading `.message`; `catch` binds
   `unknown`.
6. Put the datum on the d3 selection, as in
   `d3.selectAll<SVGPathElement, Node>(...)`. `strictFunctionTypes` rejects an
   annotation on the callback parameter.

Two commands check this:

1. `pnpm run tsc` checks the TypeScript in every workspace. Each workspace's
   `tsc` script must cover its tests too, not just what it ships: the frontend
   and `teammapper-backend` point at `tsconfig.json` rather than at the build
   config, and `packages/shared` has `tsconfig.typecheck.cjs.json` and
   `tsconfig.typecheck.esm.json` for it, because its build configs drop
   `*.spec.ts` to keep tests out of `dist`. It needs both because the backend
   consumes the CommonJS build and the frontend the ESM build, and the two
   module resolutions accept different imports. `packages/mmp` emits ESM only,
   so it needs one build: `tsconfig.json` is the `noEmit` typecheck config that
   includes the specs, and `tsconfig.build.json` extends it to emit without
   them. It compiles under `nodenext`, so a relative import there must carry
   the `.js` extension, and the package's jest config maps that back to `.ts`.
2. `pnpm --filter teammapper-frontend run build:dev` checks the templates, which
   `tsc` skips.

`@typescript-eslint/no-explicit-any` is an error in every linted workspace.
There is no `any` left in the tree; keep it that way rather than reaching for a
suppression. `packages/mermaid-mindmap-parser` is vendored from mermaid (see its
README and LICENSE), so it has no lint config and no `lint` script, and
`pnpm run lint` skips it. Do not add one.

## Logging

The backend never writes a map id, a secret or a whole object to its logs.
`installRedactingLogger` in `teammapper-backend/src/logging` enforces that for
every Nest `Logger`. Call it first in each entry point, and log through
`Logger`: `console` and `process.emitWarning` print past the redaction. When
you add a credential to the environment, add its variable to
`ConfigService.getSecrets`.

## Types and imports

`packages/shared` owns every type that crosses the wire, so import those from
`@teammapper/shared`. Before writing an interface, search the shared package for
one that already describes the payload. A payload typed in two places drifts,
and the copies then disagree about what the server sends.

Derive a variant instead of retyping the fields. `Required<T>` makes every
optional field of `T` mandatory, which is how `UserMapOptions` stays tied to
`MapOptions`. `Required<T>` leaves a declared `| null` alone, so for the node
styling types, whose schemas mark every field `v.nullable`, derive with
`Resolved<T>` instead (see `MapNodeColors`).

Import from the module that declares the symbol. Never re-export one module's
types from another, and never add a barrel file whose only content is a chain of
re-export statements. A re-export hides where a type comes from and gives one
type two import paths, so both end up in use. The package entry points
`packages/shared/src/index.ts` and `packages/mmp/src/index.ts` are the only
exceptions.

`packages/mmp` is the mind map renderer (`@teammapper/mmp`). It draws with d3
into a DOM, so only `teammapper-frontend` may depend on it. Never import it from
`teammapper-backend` or `packages/shared`. Its `exports` map exposes the entry
point alone: import from `@teammapper/mmp`, and when the frontend needs another
symbol, export it from `packages/mmp/src/index.ts` instead of adding a deep
path. The frontend jest config maps the package to `src/test/mocks/mmp.ts`, and
`pnpm --filter @teammapper/mmp run test` runs the library's own specs.
`packages/README.md` lists each workspace package with its purpose and its
consumers. Update it when you add or remove a package or a consumer.
