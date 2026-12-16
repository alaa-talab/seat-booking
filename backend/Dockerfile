# One image for migrations, API and worker. The command decides which one runs.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY web/package.json web/
RUN npm ci -w backend --no-audit --no-fund
COPY backend backend
RUN npm run build -w backend

# Also used by `docker compose run --rm tests` and `... run --rm load`.
FROM build AS tools
WORKDIR /app/backend

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY web/package.json web/
RUN npm ci -w backend --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/backend/dist backend/dist
COPY backend/migrations backend/migrations
WORKDIR /app/backend
USER node
CMD ["node", "dist/main.js"]
