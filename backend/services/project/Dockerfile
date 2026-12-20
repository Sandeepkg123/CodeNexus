# Build from the backend/ folder:
#   docker build --platform linux/amd64 -t project-service -f services/project/Dockerfile .
FROM node:24-bookworm-slim

WORKDIR /app

# Shared dependencies (express, mongoose, ioredis...) live in backend/package.json,
# so every service resolves the same copy from /app/node_modules.
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY services/project/package*.json ./services/project/
RUN cd services/project && npm ci --omit=dev && npm cache clean --force

COPY shared ./shared
COPY services/project ./services/project

WORKDIR /app/services/project
ENV NODE_ENV=production
USER node
EXPOSE 8002

# node directly (not npm start) so SIGTERM from Docker or ECS reaches the process.
CMD ["node", "index.js"]
