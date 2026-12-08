ARG NODE_VERSION=24.22.3
ARG ALPINE_VERSION=3.24
ARG PNPM_VERSION=12.25.1

FROM node:${NODE_VERSION}-alpine${ALPINE_VERSION} AS base

ENV APP_PATH=/home/node/app
WORKDIR $APP_PATH

RUN corepack enable \
 && chown node:node $APP_PATH

USER node

ARG PNPM_VERSION
RUN corepack prepare pnpm@${PNPM_VERSION} --activate


FROM base AS builder

ENV APP_BACKEND_PATH=${APP_PATH}/teammapper-backend
ENV APP_FRONTEND_PATH=${APP_PATH}/teammapper-frontend

COPY --chown=node:node package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY --chown=node:node packages ./packages/
COPY --chown=node:node teammapper-backend/package.json $APP_BACKEND_PATH/
COPY --chown=node:node teammapper-frontend/package.json $APP_FRONTEND_PATH/
RUN pnpm install --frozen-lockfile

RUN pnpm --filter @teammapper/* run build

COPY --chown=node:node teammapper-backend $APP_BACKEND_PATH/
RUN pnpm --filter teammapper-backend run build

COPY --chown=node:node teammapper-frontend $APP_FRONTEND_PATH/
RUN GENERATE_SOURCEMAP=false pnpm --filter teammapper-frontend run build:prod \
 && mv $APP_FRONTEND_PATH/dist $APP_BACKEND_PATH/client

RUN pnpm --filter teammapper-backend deploy --prod --legacy /home/node/deploy

# The frontend is deployed as a bundle, so the image contains no package.json
# of its packages and the SBOM scanner misses them. pnpm writes the frontend
# and its runtime dependencies, the workspace packages included, to a
# CycloneDX file, which the scanner reads from the image.
# pnpm 12 writes each author with the email address, such as
# "Jane Doe <jane@example.com>". The jq filter removes the addresses from every
# string except links and package IDs, and exits with an error when one
# remains, so the build fails instead of shipping an address. jq exists in this
# stage only.
USER root
RUN apk add --no-cache jq
USER node
COPY --chown=node:node .github/scripts/sbom/strip-emails.jq /home/node/strip-emails.jq
RUN pnpm --filter teammapper-frontend sbom --prod --sbom-format cyclonedx \
  --sbom-type application --out /home/node/teammapper-frontend.raw.cdx.json \
 && jq -f /home/node/strip-emails.jq /home/node/teammapper-frontend.raw.cdx.json \
  > /home/node/teammapper-frontend.cdx.json \
 && rm /home/node/teammapper-frontend.raw.cdx.json


FROM base AS development


# The production image starts from plain Alpine and receives only what the
# container runs. The official Node.js image also carries npm and yarn, which
# nothing here calls, and scanners report their CVEs for every release.
FROM alpine:${ALPINE_VERSION} AS production

ENV APP_PATH=/home/node/app

# libstdc++ is the C++ runtime the node binary links against. The user and the
# group match the ones of the official Node.js image.
# The upgrade installs the patched zlib, OpenSSL and BusyBox packages, because
# the base image still contains the releases before the security fixes.
RUN apk upgrade --no-cache zlib libssl3 libcrypto3 busybox busybox-binsh ssl_client \
 && apk add --no-cache libstdc++ tini postgresql-client \
 && addgroup -g 1000 node \
 && adduser -u 1000 -G node -s /bin/sh -D node \
 && install -d -o node -g node $APP_PATH

# The binary the build stages ran, so NODE_VERSION sets the version once.
COPY --from=base /usr/local/bin/node /usr/local/bin/node

# The entrypoint and the maintenance commands in the README run their scripts
# through pnpm. Corepack is the pnpm command, and it loads the pnpm that the
# base stage stored in the home directory of the user.
COPY --from=base /usr/local/lib/node_modules/corepack/ /usr/local/lib/node_modules/corepack/
COPY --from=base --chown=node:node /home/node/.cache/node/corepack/ /home/node/.cache/node/corepack/
RUN ln -s ../lib/node_modules/corepack/dist/pnpm.js /usr/local/bin/pnpm

USER node

ENV NODE_ENV=production
# pnpm installs missing dependencies before it runs a script. The image
# contains the complete installation, and a container start must not wait for
# the package registry.
ENV pnpm_config_verify_deps_before_run=false
ENV APP_PROD_PATH=${APP_PATH}/teammapper
WORKDIR $APP_PROD_PATH

COPY --from=builder --chown=node:node /home/node/deploy/ ./
COPY --from=builder /home/node/teammapper-frontend.cdx.json /usr/share/teammapper/
COPY --chown=node:node teammapper-backend/config ./config
COPY --chown=node:node --chmod=755 entrypoint.prod.sh ./

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["/home/node/app/teammapper/entrypoint.prod.sh"]
