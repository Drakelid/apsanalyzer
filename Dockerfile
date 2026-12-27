# Builds the app and serves it as static files. Health data only passes through this server when
# someone connects to a T1Pal site, and is not stored. See deploy/Caddyfile.
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
# The build tools are development packages. They are needed even if the host sets NODE_ENV=production.
RUN pnpm install --frozen-lockfile --prod=false
COPY . .
RUN pnpm build

FROM caddy:2.11-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv
# Plain HTTP, for a proxy in front that handles HTTPS. Set SITE_ADDRESS to a domain name to let
# Caddy handle HTTPS itself, as deploy/compose.yaml does.
ENV SITE_ADDRESS=:80
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8081/ || exit 1
