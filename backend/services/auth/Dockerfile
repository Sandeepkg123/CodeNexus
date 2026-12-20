# Build from the backend/ folder:
#   docker build --platform linux/amd64 -t auth-service -f services/auth/Dockerfile .
FROM node:24-bookworm-slim

WORKDIR /app

# Shared dependencies (express, mongoose, ioredis...) live in backend/package.json,
# so every service resolves the same copy from /app/node_modules.
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY services/auth/package*.json ./services/auth/
RUN cd services/auth && npm ci --omit=dev && npm cache clean --force

COPY shared ./shared
COPY services/auth ./services/auth

WORKDIR /app/services/auth
ENV NODE_ENV=production
USER node
EXPOSE 8001

# node directly (not npm start) so SIGTERM from Docker or ECS reaches the process.
CMD ["node", "index.js"]
