ARG NODE_IMAGE=node:24.18.0-bookworm-slim@sha256:6f7b03f7c2c8e2e784dcf9295400527b9b1270fd37b7e9a7285cf83b6951452d
ARG CADDY_IMAGE=caddy:2.11.9-alpine@sha256:0bbb055bda6793c999bde78b1b5ce3e89f829fb031af2cf50056ea1246559fee
ARG VITE_GATHER_MAP_PREVIEW=false

FROM ${NODE_IMAGE} AS build
WORKDIR /workspace
ARG VITE_PROXIMITY_VOICE_ENABLED=true
ARG VITE_GATHER_MAP_PREVIEW=false
ENV VITE_GATHER_MAP_PREVIEW=${VITE_GATHER_MAP_PREVIEW}
ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}
RUN apt-get update \
    && apt-get install --yes --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm build:packages \
    && pnpm --filter @gather/api build \
    && pnpm --filter @gather/worker build \
    && pnpm --filter @gather/web build

FROM ${NODE_IMAGE} AS node-runtime
WORKDIR /workspace
ENV NODE_ENV=production

FROM node-runtime AS api-runtime
COPY --from=build --chown=node:node /workspace/node_modules ./node_modules
COPY --from=build --chown=node:node /workspace/packages ./packages
COPY --from=build --chown=node:node /workspace/apps/shared ./apps/shared
COPY --from=build --chown=node:node /workspace/apps/api/package.json ./apps/api/package.json
COPY --from=build --chown=node:node /workspace/apps/api/node_modules ./apps/api/node_modules
COPY --from=build --chown=node:node /workspace/apps/api/dist ./apps/api/dist
USER node
CMD ["node", "apps/api/dist/main.js"]

FROM node-runtime AS worker-runtime
COPY --from=build --chown=node:node /workspace/node_modules ./node_modules
COPY --from=build --chown=node:node /workspace/packages ./packages
COPY --from=build --chown=node:node /workspace/apps/worker/package.json ./apps/worker/package.json
COPY --from=build --chown=node:node /workspace/apps/worker/node_modules ./apps/worker/node_modules
COPY --from=build --chown=node:node /workspace/apps/worker/dist ./apps/worker/dist
USER node
CMD ["node", "apps/worker/dist/main.js"]

FROM ${CADDY_IMAGE} AS web-runtime
COPY --from=build /workspace/apps/web/dist /srv
ARG CADDYFILE=infra/Caddyfile
COPY ${CADDYFILE} /etc/caddy/Caddyfile
EXPOSE 8443

FROM api-runtime AS media-guard-runtime
COPY --from=build --chown=node:node /workspace/spikes/media-enforcement/guard-process.mjs ./spikes/media-enforcement/guard-process.mjs
COPY --from=build --chown=node:node /workspace/spikes/media-enforcement/signaling-guard.mjs ./spikes/media-enforcement/signaling-guard.mjs
COPY --from=build --chown=node:node /workspace/spikes/media-enforcement/source-grants.mjs ./spikes/media-enforcement/source-grants.mjs
COPY --from=build --chown=node:node /workspace/spikes/media-enforcement/application-token-authorization.mjs ./spikes/media-enforcement/application-token-authorization.mjs
COPY --from=build --chown=node:node /workspace/spikes/media-enforcement/permit-state.mjs ./spikes/media-enforcement/permit-state.mjs
COPY --from=build --chown=node:node /workspace/spikes/media-enforcement/policy-pull.mjs ./spikes/media-enforcement/policy-pull.mjs
COPY --from=build --chown=node:node /workspace/spikes/media-enforcement/retirement-store.mjs ./spikes/media-enforcement/retirement-store.mjs
COPY --from=build --chown=node:node /workspace/spikes/media-enforcement/sfu-generation-retirement.mjs ./spikes/media-enforcement/sfu-generation-retirement.mjs
COPY --from=build --chown=node:node /workspace/spikes/media-enforcement/sfu-stable-roster-reconciliation.mjs ./spikes/media-enforcement/sfu-stable-roster-reconciliation.mjs
COPY --chown=node:node infra/media/local-guard-entry.mjs ./infra/media/local-guard-entry.mjs
USER node
RUN node --input-type=module -e "import net from 'node:net'; process.env.CP07_KEY = 'build-smoke-key'; process.env.CP07_SECRET = 'build-smoke-secret'; process.env.CP07_ORIGIN = 'https://build-smoke.invalid'; process.env.CP07_RETIREMENTS = '/tmp/gather-media-guard-build-smoke'; process.env.CP07_GUARD_HOST = '127.0.0.1'; process.env.CP07_GUARD_PORT = '27885'; await import('./infra/media/local-guard-entry.mjs'); await new Promise((resolve, reject) => { const socket = net.connect(27885, '127.0.0.1'); socket.setTimeout(1000); socket.once('connect', () => { socket.end(); resolve(); }); socket.once('error', reject); socket.once('timeout', () => reject(new Error('media guard did not start'))); }); process.exit(0);"
CMD ["node", "infra/media/local-guard-entry.mjs"]
