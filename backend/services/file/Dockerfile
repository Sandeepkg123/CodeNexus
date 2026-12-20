# Build from the backend/ folder:
#   docker build --platform linux/amd64 -t file-service -f services/file/Dockerfile .
FROM node:24-bookworm-slim

WORKDIR /app

# Shared dependencies (express, mongoose, ioredis...) live in backend/package.json,
# so every service resolves the same copy from /app/node_modules.
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY services/file/package*.json ./services/file/
RUN cd services/file && npm ci --omit=dev && npm cache clean --force

COPY shared ./shared
COPY services/file ./services/file

WORKDIR /app/services/file
ENV NODE_ENV=production
USER node
EXPOSE 8003

# node directly (not npm start) so SIGTERM from Docker or ECS reaches the process.
CMD ["node", "index.js"]
