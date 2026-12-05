# syntax=docker/dockerfile:1
# ---- build: compile server (tsc) + SPA (vite) ----
FROM --platform=linux/amd64 node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev

# ---- runtime: pure JS deps only, no native compilation ----
FROM --platform=linux/amd64 node:22-slim
ENV NODE_ENV=production PORT=8080 DATA_DIR=/tmp/snagloop
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/web/public/samples ./web/public/samples
USER node
EXPOSE 8080
CMD ["node", "dist/server/index.js"]
