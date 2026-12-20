# Build from the backend/ folder:
#   docker build --platform linux/amd64 -t terminal-service -f services/terminal/Dockerfile .
FROM node:24-bookworm-slim

# node-pty has no Linux prebuild, so it compiles during npm ci (python3, make, g++).
# bash and git are for users of the terminal.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ bash git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Shared dependencies (express, mongoose, ioredis...) live in backend/package.json,
# so every service resolves the same copy from /app/node_modules.
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY services/terminal/package*.json ./services/terminal/
RUN cd services/terminal && npm ci --omit=dev && npm cache clean --force

COPY shared ./shared
COPY services/terminal ./services/terminal

WORKDIR /app/services/terminal
ENV NODE_ENV=production
USER node
EXPOSE 8005

# node directly (not npm start) so SIGTERM from Docker or ECS reaches the process.
CMD ["node", "index.js"]
