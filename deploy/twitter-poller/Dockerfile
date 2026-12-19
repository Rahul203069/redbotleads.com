FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY twitter-poller.mjs check-connections.mjs ./
USER node
CMD ["node", "/app/twitter-poller.mjs"]
