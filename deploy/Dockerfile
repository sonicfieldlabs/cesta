FROM node:24.18.0-bookworm-slim AS build

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable && corepack prepare pnpm@10.34.7 --activate

WORKDIR /workspace
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm build:packages \
  && pnpm --filter @cesta/api build \
  && pnpm --filter @cesta/worker build
RUN pnpm --filter @cesta/api deploy --prod --legacy /output/api \
  && pnpm --filter @cesta/worker deploy --prod --legacy /output/worker

FROM node:24.18.0-bookworm-slim AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /output/api/ /app/
COPY --from=build --chown=node:node /workspace/deploy/postgres/migrations/ /app/deploy/postgres/migrations/
RUN mkdir -p /var/lib/cesta/objects && chown -R node:node /var/lib/cesta
USER node
EXPOSE 4310
CMD ["node", "dist/index.js"]

FROM node:24.18.0-bookworm-slim AS worker
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /var/lib/cesta/objects /var/lib/cesta/tmp \
  && chown -R node:node /var/lib/cesta
WORKDIR /app
COPY --from=build --chown=node:node /output/worker/ /app/
USER node
CMD ["node", "dist/index.js"]
