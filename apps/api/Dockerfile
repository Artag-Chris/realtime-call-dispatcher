# Stage 1: Build API
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN npm ci --workspace=apps/api --include-workspace-root

COPY apps/api ./apps/api
RUN npm --workspace=apps/api run build

# Stage 2: Production runtime
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN npm ci --omit=dev --workspace=apps/api --include-workspace-root

COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/api/sql ./apps/api/sql

WORKDIR /app/apps/api
EXPOSE 3001

CMD ["sh", "-c", "node dist/infrastructure/database/migrate.js && node dist/infrastructure/database/seed.js && node dist/main.js"]
