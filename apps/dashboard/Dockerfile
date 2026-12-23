FROM node:22-alpine AS build
WORKDIR /gateflow
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/config/package.json packages/config/
RUN npm install -g pnpm@11.25.0 && pnpm install --frozen-lockfile
COPY packages/rate-limiter packages/rate-limiter
COPY apps/dashboard apps/dashboard
RUN pnpm build
FROM nginx:alpine
COPY apps/dashboard/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /gateflow/apps/dashboard/dist /usr/share/nginx/html
