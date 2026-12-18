FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-fund --no-audit --omit=dev
COPY *.mjs *.html telemetry.ts ./
USER node
CMD ["node","--experimental-strip-types","server.mjs"]
