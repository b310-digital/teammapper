ARG NODE_VERSION=24.22.3
ARG ALPINE_VERSION=3.24
ARG PNPM_VERSION=11.29.0

FROM node:${NODE_VERSION}-alpine${ALPINE_VERSION} AS base

ENV APP_PATH=/home/node/app
WORKDIR $APP_PATH

RUN corepack enable \
 && chown node:node $APP_PATH

USER node

ARG PNPM_VERSION
RUN corepack prepare pnpm@${PNPM_VERSION} --activate


FROM base AS builder

# jq reads the dependency tree for the frontend SBOM manifests below.
USER root
RUN apk add --no-cache jq
USER node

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

# The frontend ships as a bundle, so its packages leave no package.json in the
# image and the SBOM scanner misses them. Keep only the package.json of the
# frontend and of each runtime dependency, the workspace packages included.
# The filter reads the `dependencies` of the JSON tree, because the flat
# `--parseable` list also names the dev dependencies of the workspace root.
RUN set -o pipefail \
 && pnpm --filter teammapper-frontend list --prod --depth Infinity --json \
  | jq -r 'def paths: .path, (.dependencies // {} | .[] | paths); .[] | paths' \
  | sed -e "s#^$APP_PATH/##" -e 's#$#/package.json#' \
  | sort -u \
  | tar -cf - -T - \
  | (mkdir -p /home/node/frontend-manifests && tar -xf - -C /home/node/frontend-manifests)


FROM base AS development


# The production image starts from plain Alpine and receives only what the
# container runs. The official Node.js image also carries npm and yarn, which
# nothing here calls, and scanners report their CVEs for every release.
FROM alpine:${ALPINE_VERSION} AS production

ENV APP_PATH=/home/node/app

# libstdc++ is the C++ runtime the node binary links against. The user and the
# group match the ones of the official Node.js image.
RUN apk upgrade --no-cache zlib \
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
# pnpm installs missing dependencies before it runs a script. The image holds
# the complete installation, and a container start must not wait for the
# package registry.
ENV pnpm_config_verify_deps_before_run=false
ENV APP_PROD_PATH=${APP_PATH}/teammapper
WORKDIR $APP_PROD_PATH

COPY --from=builder --chown=node:node /home/node/deploy/ ./
COPY --from=builder /home/node/frontend-manifests/ /usr/share/teammapper/frontend-manifests/
COPY --chown=node:node teammapper-backend/config ./config
COPY --chown=node:node --chmod=755 entrypoint.prod.sh ./

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["/home/node/app/teammapper/entrypoint.prod.sh"]
