# The harness only. Holds the upstream Twelve Data socket and the browser
# WebSockets, so it needs a long-lived container, not a serverless function.
FROM node:22-slim

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable && corepack prepare pnpm@12.4.1 --activate

WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/harness/package.json packages/harness/
COPY packages/chart/package.json packages/chart/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

ENV NODE_ENV=production
# PORT comes from the platform (Render injects 10000); env.ts reads it.
EXPOSE 8787
CMD ["pnpm", "start"]
