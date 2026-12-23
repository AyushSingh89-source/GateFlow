FROM node:22-alpine AS ui
WORKDIR /ui
RUN npm install --no-save --ignore-scripts --no-audit --no-fund swagger-ui-dist@5.29.0
FROM nginx:alpine
COPY --from=ui /ui/node_modules/swagger-ui-dist/swagger-ui.css /ui/node_modules/swagger-ui-dist/swagger-ui-bundle.js /usr/share/nginx/html/
COPY index.html init.js /usr/share/nginx/html/
COPY nginx.conf /etc/nginx/conf.d/default.conf
