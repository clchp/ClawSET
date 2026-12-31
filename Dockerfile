# ClawSET — Imagen de producción (Node.js 24 + Express + Frontend en el mismo origen)
# Construir siempre desde la raíz del repositorio:
#   docker build -t clawset .

FROM node:24-slim

ENV NODE_ENV=production

WORKDIR /app

# 1. Instalar únicamente dependencias de producción del backend (incluye node-pg-migrate para migrate:prod)
COPY backend/package.json backend/package-lock.json ./backend/
RUN cd /app/backend && npm ci --omit=dev && npm cache clean --force

# 2. Copiar código del backend, migraciones y frontend estático preservando la estructura ../../frontend
COPY backend/src ./backend/src
COPY backend/migrations ./backend/migrations
COPY frontend ./frontend

# 3. Preparar directorio de almacenamiento local (si se usa STORAGE_DRIVER=local con volumen) y permisos no-root
RUN mkdir -p /app/backend/private_storage && chown -R node:node /app

USER node

WORKDIR /app/backend

EXPOSE 3000

CMD ["node", "src/server.js"]
