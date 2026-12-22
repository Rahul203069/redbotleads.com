FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production DATABASE_POOL_MAX=1
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY linkedin-worker.mjs ./
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 CMD node --max-old-space-size=16 -e "const fs=require('node:fs');process.exit(Date.now()-Number(fs.readFileSync('/tmp/linkedin-worker-heartbeat','utf8'))<90000?0:1)"
CMD ["node", "--max-old-space-size=128", "/app/linkedin-worker.mjs"]
