# Node 24 runs TypeScript directly, so the server image needs no build step.
FROM node:24-alpine AS server
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/
RUN npm ci --omit=dev --workspaces=false --include-workspace-root
COPY contract contract
COPY db db
COPY server server
USER node

FROM node:24-alpine AS web-build
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/
RUN npm ci
COPY contract contract
COPY web web
RUN npm run build -w web

FROM nginx:1.29-alpine AS web
COPY web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /app/web/dist /usr/share/nginx/html
