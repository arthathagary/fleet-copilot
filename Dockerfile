FROM node:24-bookworm-slim AS base
WORKDIR /fleet
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm install -g pnpm@10.34.10
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile
USER node
FROM base AS web
USER root
RUN pnpm build && chown -R node apps/web/.next
USER node
CMD ["pnpm","web"]
