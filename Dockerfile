FROM node:22-alpine
WORKDIR /gateflow
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/config/package.json packages/config/
RUN npm install -g pnpm@11.25.0 && pnpm install --prod --frozen-lockfile
COPY apps apps
COPY database database
COPY scripts/database.ts scripts/
COPY packages/config/index.ts packages/config/
COPY packages/rate-limiter packages/rate-limiter
COPY services services
CMD ["node","apps/gateway/server.ts"]
