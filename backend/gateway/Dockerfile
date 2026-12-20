# Build from the backend/ folder:
#   docker build --platform linux/amd64 -t gateway-service -f gateway/Dockerfile .
FROM node:24-bookworm-slim

WORKDIR /app

# Shared dependencies (express, mongoose, ioredis...) live in backend/package.json,
# so every service resolves the same copy from /app/node_modules.
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY gateway/package*.json ./gateway/
RUN cd gateway && npm ci --omit=dev && npm cache clean --force

COPY shared ./shared
COPY gateway ./gateway

WORKDIR /app/gateway
ENV NODE_ENV=production
USER node
EXPOSE 8000

# node directly (not npm start) so SIGTERM from Docker or ECS reaches the process.
CMD ["node", "index.js"]
