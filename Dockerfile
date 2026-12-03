ARG NODE_VERSION=24.22.3
ARG ALPINE_VERSION=3.24
ARG PNPM_VERSION=10.34.9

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


FROM base AS production

USER root
RUN apk upgrade --no-cache zlib \
 && apk add --no-cache tini postgresql-client
USER node

ENV NODE_ENV=production
ENV APP_PROD_PATH=${APP_PATH}/teammapper
WORKDIR $APP_PROD_PATH

COPY --from=builder --chown=node:node /home/node/deploy/ ./
COPY --from=builder /home/node/frontend-manifests/ /usr/share/teammapper/frontend-manifests/
COPY --chown=node:node teammapper-backend/config ./config
COPY --chown=node:node --chmod=755 entrypoint.prod.sh ./

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["/home/node/app/teammapper/entrypoint.prod.sh"]
