FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY index.html vite.config.ts tsconfig.json ./
COPY src ./src
COPY web ./web
COPY db ./db
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node db ./db
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node test/fixtures/sahyadri-stock.csv ./test/fixtures/sahyadri-stock.csv
USER node
EXPOSE 3000
CMD ["node", "--import", "tsx", "src/server.ts"]
