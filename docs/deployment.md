# Deployment

## Behind a Reverse Proxy

TeamMapper supports deployment behind a reverse proxy. Here's an example configuration using nginx with docker compose, though other reverse proxy setups will work as well. Add these lines to your docker-compose.yml:

```
nginx:
  image: nginx:latest
  ports:
    - 80:80
  volumes:
    - ./nginx/nginx.conf:/etc/nginx/nginx.conf:ro
```

Then create a `nginx.conf` file in the folder `nginx`, with one of the following setups.

### Reverse Proxy using a Subdomain

```
server {
  listen 80;
  listen [::]:80;
  server_name teammapper.lan.DOMAIN.tld;

  return 301 https://$host$request_uri;
}
server {
  listen 443 ssl;
  listen [::]:443 ssl;
  server_name teammapper.lan.DOMAIN.tld;

  # certificates for ssl, change according to your setup
  # ssl_certificate /etc/letsencrypt/live/lan.DOMAIN.tld/fullchain.pem;
  # ssl_certificate_key /etc/letsencrypt/live/lan.DOMAIN.tld/privkey.pem;

  location / {
      proxy_pass http://teammapper:3000/;
      proxy_http_version 1.1;
      proxy_set_header Host $http_host;
      proxy_set_header X-Real-IP $remote_addr;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header X-Forwarded-Proto $scheme;
      proxy_set_header Access-Control-Allow-Origin *;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection "Upgrade";
  }
}
```

### Reverse Proxy using a Path

When hosting TeamMapper under a path (e.g. /teammapper/), the `<base href>` tag in the HTML needs to be updated to match that path. This ensures TeamMapper can correctly resolve relative URLs for assets, API calls, and navigation. For nginx, this can be achieved using the `sub_filter` directive to dynamically replace the base href. For Apache, the equivalent functionality is provided by the `mod_substitute` module.

```
events {
  worker_connections 1024;
}

http {
  server {
    listen 80;
    server_name localhost;

    location /teammapper/ {
      proxy_pass http://teammapper:3000/;
      sub_filter '<base href="/"/>' '<base href="/teammapper/" />';
      sub_filter_types text/html;
      sub_filter_once on;

      # Add proper proxy headers
      proxy_set_header Host $host;
      proxy_set_header X-Real-IP $remote_addr;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header X-Forwarded-Proto $scheme;

      # WebSocket support
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection "upgrade";
    }
  }
}
```

### Yjs sync limits

These limits apply independently of `FEATURE_YJS_RATE_LIMITING`.

| Backend variable        | Default | Unit         | Limit                                  |
| ----------------------- | ------- | ------------ | -------------------------------------- |
| `YJS_MAP_MAX_BYTES`     | 5242880 | bytes        | Map state, including history           |
| `YJS_MAP_MAX_ENTRIES`   | 100000  | Yjs entries  | Entries in the map                     |
| `YJS_MAP_MAX_NODES`     | 10000   | nodes        | Nodes in the map                       |
| `YJS_MESSAGE_WINDOW_MS` | 10000   | milliseconds | Rate window and reset cooldown         |
| `YJS_MESSAGE_MAX_COUNT` | 100     | messages     | Per window, per connection and per map |
| `YJS_MESSAGE_MAX_BYTES` | 5242880 | bytes        | Per window, per connection and per map |

When a limit is reached:

- **Map size** (`YJS_MAP_*`), or invalid content: the backend discards the
  live map. The client that sent the change stops reconnecting, shows the map
  read-only and tells the user why. Every other client sees a message, reloads
  the saved map after the cooldown, and may lose unsaved edits.
- **Messages per connection**, all messages including presence: the backend
  disconnects that connection.
- **Messages per map**, edits only: the backend disconnects the connection that
  sent the most in the window, and the other peers keep working. At twice the
  limit it disconnects every sender.

A client disconnected by a message limit reconnects after a few hundred
milliseconds and resends any edits the backend did not apply.

`YJS_MAP_MAX_BYTES` also sets the WebSocket message limit: the map limit plus
64 KiB of headroom (5308416 bytes at the default). The backend names the
reason for any message up to that size. A larger message closes with code 1009
before the backend reads it. Keep `YJS_MESSAGE_MAX_BYTES` at or above
`YJS_MAP_MAX_BYTES`, or a large map hits the message budget.

Each connection can buffer one message of that size, so memory grows with the
number of open connections. At the default map limit, 50 connections from one
IP can hold about 253 MiB, and 500 connections about 2.5 GiB. To cap the
connections, set `FEATURE_YJS_RATE_LIMITING=true`. Then size
`WS_GLOBAL_MAX_CONNECTIONS` and `WS_PER_IP_MAX_CONNECTIONS` to the memory of
the host. Without the feature flag, the backend caps neither.

### Redacted logs

The backend redacts everything it logs:

- Every UUID, which covers map ids, admin ids and modification secrets,
  becomes `[redacted]`. A log line cannot be traced back to its map.
- The values of `AI_LLM_TOKEN`, `JWT_SECRET` and `POSTGRES_PASSWORD` become
  `[redacted]` too when they have at least 8 characters.
- Embedded images become `[data URL]`, and very long text is cut.
- Errors keep their message and stack, but not their other fields, such as SQL
  parameters.

The logs of a reverse proxy are not covered. Request paths contain map ids, so
turn off or filter its access log if those must stay private.

### Rejected map updates

The backend logs a rejected change as a WARN line:

```
Rejected map update on map [redacted]: reason=<reason> bytes=<bytes> clients=<count> action=<action> suppressed=<n>
```

- `reason`: the rule that rejected the change, for example `mapTooLarge`,
  `tooManyNodes`, `invalidContent`, `malformedUpdate` or `rateLimited`.
- `bytes`: size of the rejected message. For a message past the WebSocket
  limit, the field shows `>` and that limit, because the backend never reads
  the message.
- `clients`: open connections on the map before the close.
- `action`: what the backend did with the connections:
  - `closed`: disconnected the sender only.
  - `reset`: discarded the live map and disconnected every client.
  - `retry`: disconnected a sender over a message budget. That client
    reconnects and resends its edits.
- `suppressed`: repeats of the same map and reason that the backend dropped
  since the last line. The backend omits the field when it is zero.

The backend writes at most one line per map and reason per minute. It logs
other socket faults at ERROR.

## Verifying the image SBOM

Every release attaches a CycloneDX JSON SBOM per platform image, such as
`teammapper-linux-amd64.cdx.json`, and signs it as an attestation on that
platform image's digest. The attestation is signed by
`.github/workflows/sbom.yml` from the release tag.

The frontend runs as a bundle, so the image build writes the frontend and each
of its runtime dependencies to the CycloneDX file
`/usr/share/teammapper/teammapper-frontend.cdx.json` with `pnpm sbom`.
The SBOM lists those packages from there.
`pnpm sbom` writes each author with the email address, such as
`Jane Doe <jane@example.com>`. The build stage runs
`.github/scripts/sbom/strip-emails.jq` on that output, so the shipped file keeps the
names only. The filter removes addresses from every string except links and
package IDs, and exits with an error when one remains, which fails the image
build. The `jq`
package exists in the build stage only, not in the production image.

The SBOM contains the packages of the runtime image and the bundled frontend
packages. It leaves out build and development dependencies.
It lists packages only, without the files of the image, and names
`post-build` as its lifecycle phase. A package without a version keeps the
version `UNKNOWN`. Syft reports one for an import path that holds its own
`package.json` inside an npm package, such as `rxjs/operators`, next to the
package itself.

Its root component is the application TeamMapper, with the release tag as
version, the license `MIT` and the package URL
`pkg:github/b310-digital/teammapper@v<version>`. b310 digital is named as
supplier and as author of the SBOM. The platform image and its digest follow
as the first entry of the component list.

The release run fails before signing when an SBOM is not CycloneDX JSON or
lacks one of the `requiredPackages` in `.github/sbom.json`, which names
`teammapper-backend` and `teammapper-frontend`. After the upload, the run
fails when the release lacks the SBOM of a built platform.

`.github/workflows/sbom.yml`, `.github/actions/sbom-attest/action.yml` and the
jq filters in `.github/scripts/sbom/` (`set-root-component.jq`,
`strip-emails.jq`) are shared with other b310 and
kitsteam repositories and stay identical across them. The workflow strips the
email addresses a second time with `strip-emails.jq`, and fails when one
remains. `.github/sbom.json` holds the values of this repository: supplier,
license, image and required packages. Only the release workflow signs SBOMs.

A release on a fork publishes the image without an SBOM and shows a warning,
because the fork's `.github/sbom.json` still names the image and supplier of
this repository. To turn the SBOM on, set `images[].image` to the fork's image
and `supplier` to the fork's supplier. In any other repository, the release
run fails when `.github/sbom.json` does not list the repository's image.

List the platform image digests of a release:

```bash
docker buildx imagetools inspect ghcr.io/b310-digital/teammapper:v<version>
```

Verify the attestation of one platform image. `--source-ref` rejects an
attestation signed from any other ref, such as a branch:

```bash
gh attestation verify oci://ghcr.io/b310-digital/teammapper@sha256:<platform digest> \
  --repo b310-digital/teammapper \
  --predicate-type https://cyclonedx.org/bom \
  --signer-workflow b310-digital/teammapper/.github/workflows/sbom.yml \
  --source-ref refs/tags/v<version>
```

Download the SBOMs of a release and scan one with Grype:

```bash
gh release download v<version> --repo b310-digital/teammapper --pattern '*.cdx.json'
```

```bash
grype sbom:teammapper-linux-amd64.cdx.json
```
