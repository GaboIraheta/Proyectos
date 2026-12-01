# syntax=docker/dockerfile:1

# ===========================================================================
# Dockerfile multi-stage para el frontend Next.js.
#
# Usa `output: "standalone"` (ver next.config.ts): Next genera un servidor
# mínimo con solo las dependencias que necesita, así la imagen final no lleva
# node_modules completo ni TypeScript.
#
# API_URL se necesita al CONSTRUIR (next.config.ts la usa en el rewrite de
# /uploads, que queda fijo en el build) y al ARRANCAR (lib/config.ts). Debe
# ser el mismo valor en ambos momentos, por eso se pasa como build arg y se
# deja como ENV de la imagen. Aun así, el servicio `web` del docker-compose del
# VPS (/opt/arre) también la define (API_URL=http://api:3000/api/v1), igual al
# build arg que usa el workflow de CI/CD al publicar la imagen.
#
# PORT: la imagen usa 3001 por defecto, igual que el servicio `web` del VPS
# (publicado en 127.0.0.1:3001 detrás de Nginx).
# ===========================================================================

# --- Etapa 1: dependencias -------------------------------------------------
FROM node:24-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci

# --- Etapa 2: build --------------------------------------------------------
FROM node:24-alpine AS builder
WORKDIR /app

ARG API_URL
ENV API_URL=${API_URL}
ENV NEXT_TELEMETRY_DISABLED=1

COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN test -n "$API_URL" || (echo "Falta el build arg API_URL" && exit 1)
RUN npm run build

# --- Etapa 3: runtime ------------------------------------------------------
FROM node:24-alpine AS runner
WORKDIR /app

ARG API_URL
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV API_URL=${API_URL}
ENV PORT=3001
# Sin esto el servidor escucha solo en localhost y no es alcanzable desde fuera
# del contenedor.
ENV HOSTNAME=0.0.0.0

# Los archivos de la app quedan de root (solo lectura para `node`). El único
# directorio escribible es .next/cache, donde next/image guarda las imágenes
# optimizadas.
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
RUN mkdir -p .next/cache && chown node:node .next/cache

USER node

EXPOSE 3001

# Pide el ícono de la app (app/icon.svg): no pasa por el proxy ni depende del
# backend, así el contenedor solo se marca unhealthy si el servidor de Next no
# responde. No se usa /favicon.ico porque app/favicon.ico ya no existe y da 404.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/icon.svg').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# El servidor standalone lee PORT y HOSTNAME directamente del entorno, así que
# no necesita scripts/next-con-puerto.mjs.
CMD ["node", "server.js"]
