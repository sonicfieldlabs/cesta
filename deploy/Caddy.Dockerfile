FROM node:24.18.0-bookworm-slim AS build

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable && corepack prepare pnpm@10.34.7 --activate

WORKDIR /workspace
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm build:packages && pnpm --filter @cesta/web build

FROM caddy:2.11.4-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /workspace/apps/web/dist /srv
COPY --from=build /workspace/apps/web/dist/index.html /etc/caddy/index.template
COPY deploy/scripts/serve.sh /etc/caddy/serve.sh
ENTRYPOINT ["/bin/sh", "/etc/caddy/serve.sh"]
