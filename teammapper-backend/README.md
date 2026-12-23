# Backend for TeamMapper

## Description

Backend for TeamMapper, build with [Nest](https://github.com/nestjs/nest)

## Installation

-  Install dependencies
```bash
$ npm install
```

- Duplicate and rename `.env.default`

```bash
cp .env.default .env
```

Change variables according to your preference

## Running the app

```bash
# development
$ pnpm run start

# watch mode
$ pnpm run start:dev

# start backend and frontend at the same time
# frontend is accessible via localhost:4200
$ pnpm run dev

# production mode
$ pnpm run start:prod
```

## Test

```bash
# unit and e2e tests
$ pnpm run test

# test coverage
$ pnpm run test:cov
```

## Environment Variables

Copy `.env.default` to `.env` and configure the variables below.

### Required

| Variable | Description |
|---|---|
| `POSTGRES_HOST` | PostgreSQL host |
| `POSTGRES_PORT` | PostgreSQL port |
| `POSTGRES_USER` | PostgreSQL user |
| `POSTGRES_PASSWORD` | PostgreSQL password |
| `POSTGRES_DATABASE` | PostgreSQL database name |

### Application

| Variable | Description | Default |
|---|---|---|
| `PORT` | Server port | `3000` |
| `MODE` | Sets the default log level: `debug` with `DEV`, `log` with any other value | unset |
| `DELETE_AFTER_DAYS` | Days before unused maps are deleted; the server logs it with an example date at startup | `30` |

The [README](../README.md#system-settings) lists the variables for feature flags, legal links and pictograms.

### PostgreSQL (optional)

| Variable | Description | Default |
|---|---|---|
| `POSTGRES_SSL` | Enable SSL for database connections | `true` |
| `POSTGRES_SSL_REJECT_UNAUTHORIZED` | Reject unauthorized SSL certificates | `true` |
| `POSTGRES_QUERY_TIMEOUT` | Query timeout in ms | `100000` |
| `POSTGRES_STATEMENT_TIMEOUT` | Statement timeout in ms | `100000` |

### Yjs Real-time Collaboration

| Variable | Description | Default |
|---|---|---|
| `FEATURE_YJS_RATE_LIMITING` | Enable WebSocket connection rate limiting | `false` |
| `WS_TRUST_PROXY` | Trust the `X-Forwarded-For` header for client IP resolution behind a reverse proxy: `false`, `true`, or the number of proxies in front of the backend | `false` |
| `WS_GLOBAL_MAX_CONNECTIONS` | Maximum total WebSocket connections | `500` |
| `WS_PER_IP_MAX_CONNECTIONS` | Maximum WebSocket connections per IP | `50` |
| `WS_PER_IP_RATE_LIMIT` | Maximum connection attempts per IP within the rate window | `10` |
| `WS_PER_IP_RATE_WINDOW_MS` | Sliding window duration for rate limiting in ms | `10000` |

`WS_TRUST_PROXY` also sets Express `trust proxy`, so the image upload rate limit reads the same client IP. Its values:

- `false` reads the client IP from the socket and leaves Express `trust proxy` unset.
- A number, such as `1` behind one nginx or `2` behind a CDN and nginx, skips that many proxies from the right of `X-Forwarded-For`. A client cannot spoof its IP this way, and the proxy addresses may change. Prefer this value.
- `true` takes the leftmost `X-Forwarded-For` entry. A client can send that entry itself and dodge the rate limits, unless the proxy overwrites the header, as nginx does with `proxy_set_header X-Forwarded-For $remote_addr`.

### Node images

| Variable | Description | Default |
|---|---|---|
| `MAX_IMAGE_BYTES_PER_MAP` | Total bytes of the images one map may hold; the server answers 413 to an upload above it | `2000000` |
| `UPLOAD_IMAGE_MAX_SIZE_BYTES` | Largest single image upload in bytes; the server answers 413 to a larger file | `150000` |
| `UPLOAD_IMAGE_RATE_LIMIT` | Maximum image uploads per client IP within the rate window | `30` |
| `UPLOAD_IMAGE_RATE_WINDOW_MS` | Window of the image upload rate limit in ms | `60000` |

Map duplication allows 5 requests per minute per backend process and one active duplication across instances. Configure the shared rate with `DUPLICATE_MAP_RATE_LIMIT` and `DUPLICATE_MAP_RATE_WINDOW_MS`. The server answers 413 when the images of a map, inline images included, exceed `MAX_IMAGE_BYTES_PER_MAP`, and duplicates nothing.

### AI / LLM Integration

| Variable | Description | Default |
|---|---|---|
| `AI_LLM_URL` | LLM service URL | - |
| `AI_LLM_TOKEN` | LLM API token | - |
| `AI_LLM_PROVIDER` | LLM provider (`openai` or `openai-compatible`) | `openai` |
| `AI_LLM_MODEL` | LLM model name | - |
| `AI_LLM_TPM` | Tokens per minute limit (per-process, soft) | - |
| `AI_LLM_TPD` | Tokens per day limit (DB-backed, hard ceiling across restarts/instances) | - |
| `AI_LLM_RPM` | Requests per minute limit (per-process) | - |
| `AI_LLM_MAX_OUTPUT_TOKENS` | Per-call cap on generated tokens, reasoning included | `4096` |
| `AI_LLM_TIMEOUT_MS` | Per-call abort timeout in ms | `60000` |

> **Migration note:** The previous `stackit` provider value for `AI_LLM_PROVIDER` has been replaced by `openai-compatible`. If you were using `AI_LLM_PROVIDER=stackit`, change it to `AI_LLM_PROVIDER=openai-compatible`.

> **Migration note:** Each call now reserves its full output cap against
> `AI_LLM_TPM` and `AI_LLM_TPD` until the LLM reports its real usage. With the
> default cap, one call reserves about 4300 tokens, so a lower `AI_LLM_TPM` or
> `AI_LLM_TPD` rejects every call, and a limit of `0` rejects every call on
> purpose. A model without a reasoning phase needs less: 1024 tokens and 30000 ms
> were the defaults before reasoning models. `LOG_LEVEL=debug` logs the token
> counts of each call.

### Authentication

| Variable | Description | Default |
|---|---|---|
| `JWT_SECRET` | Secret for signing JWT tokens | - |

### Testing

| Variable | Description | Default |
|---|---|---|
| `POSTGRES_TEST_HOST` | Test database host | - |
| `POSTGRES_TEST_PORT` | Test database port | `5432` |
| `POSTGRES_TEST_USER` | Test database user | - |
| `POSTGRES_TEST_PASSWORD` | Test database password | - |
| `POSTGRES_TEST_DATABASE` | Test database name | - |

## Static File Serving & SPA Routing

In production, the compiled frontend is copied into the backend's `client/` directory and served by NestJS:

- **`/assets/*`** — Served directly by Express static middleware with cache headers (24h for images/fonts).
- **All other known routes** — Served by `ServeStaticModule` which returns `index.html` for client-side routing.

The `ServeStaticModule` uses a `renderPath` regex to restrict the SPA fallback to known frontend routes only:

```
/            → About page
/map         → Map landing
/map/:id     → Map editor
/app/settings   → Not-found page (retired, kept so old links reach the SPA)
/app/shortcuts  → Not-found page (retired, kept so old links reach the SPA)
```

**Why `renderPath` is needed:** Without it, any unknown path returns `index.html` with HTTP 200. This causes bots and crawlers that ignore `<base href="/">` to resolve the relative asset paths in the HTML against the current URL, creating infinitely nesting request loops (e.g. `/map/assets/icons/assets/icons/...`).

**When adding new frontend routes:** If a new top-level route is added to the Angular router (in `root.routes.ts`), the `renderPath` regex in `app.module.ts` must be updated to include it.

## Typeorm
For a list of commands check https://github.com/typeorm/typeorm/blob/master/docs/using-cli.md

Some useful commands include:

Drop schema

```bash
pnpm run dev:typeorm schema:drop
```

Run migrations in development:

```bash
pnpm run dev:typeorm migration:run
```

Run migrations in production (see https://github.com/typeorm/typeorm/blob/master/docs/migrations.md):

```bash
pnpm run prod:typeorm:migrate
```

The production image contains no pnpm. Inside the container, node runs the same script:

```bash
node --run prod:typeorm:migrate
```

Generate new migration based on current changes

```bash
pnpm run dev:typeorm migration:generate AddSomethingHere
```

## License

Nest and teammapper are [MIT licensed](LICENSE).
