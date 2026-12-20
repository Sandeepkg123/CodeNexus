# Build from the backend/ folder:
#   docker build --platform linux/amd64 -t ai-service -f services/ai/Dockerfile .
FROM node:24-bookworm-slim

WORKDIR /app

# Shared dependencies (express, mongoose, ioredis...) live in backend/package.json,
# so every service resolves the same copy from /app/node_modules.
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY services/ai/package*.json ./services/ai/
RUN cd services/ai && npm ci --omit=dev && npm cache clean --force

COPY shared ./shared
COPY services/ai ./services/ai

WORKDIR /app/services/ai
ENV NODE_ENV=production
USER node
EXPOSE 8004

# node directly (not npm start) so SIGTERM from Docker or ECS reaches the process.
CMD ["node", "index.js"]
