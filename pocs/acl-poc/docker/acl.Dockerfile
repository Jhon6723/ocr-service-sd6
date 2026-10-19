# Build context: pocs/acl-poc (repo-relative)
FROM node:22-alpine AS build
WORKDIR /app
COPY acl-service/package.json acl-service/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY acl-service/tsconfig.json ./
COPY acl-service/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY acl-service/package.json ./
EXPOSE 3010
CMD ["node", "dist/main.js"]
