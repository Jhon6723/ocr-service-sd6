# ==========================================
# Etapa 1: Build (Instalación y Compilación)
# ==========================================
FROM node:20-alpine AS builder

WORKDIR /app

# Copiar dependencias
COPY package.json package-lock.json ./

# Instalar todas las dependencias (incluyendo devDependencies para compilar)
RUN npm ci

# Copiar código fuente
COPY tsconfig.json tsconfig.build.json ./
COPY src/ ./src/

# Compilar TypeScript a JavaScript en /app/dist
RUN npm run build

# ==========================================
# Etapa 2: Producción (Imagen liviana y limpia)
# ==========================================
FROM node:20-alpine AS production

WORKDIR /app

# Establecer entorno de producción
ENV NODE_ENV=production

# Copiar package files
COPY package.json package-lock.json ./

# Instalar únicamente dependencias de producción
RUN npm ci --omit=dev && npm cache clean --force

# Copiar artefactos compilados desde la etapa de builder
COPY --from=builder /app/dist ./dist

# Exponer puerto para la API (por defecto 3000 o la variable PORT)
EXPOSE 3000

# Nota de despliegue en Railway:
# - Para el servicio de API usaras el comando de inicio: node dist/main.js
# - Para el servicio de Worker usaras el comando de inicio: node dist/worker/main.js
CMD ["node", "dist/main.js"]
