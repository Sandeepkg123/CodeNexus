# Build from the backend/ folder:
#   docker build --platform linux/amd64 -t payment-service -f services/payment/Dockerfile .
FROM node:24-bookworm-slim

WORKDIR /app

# Shared dependencies (express, mongoose, ioredis...) live in backend/package.json,
# so every service resolves the same copy from /app/node_modules.
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY services/payment/package*.json ./services/payment/
RUN cd services/payment && npm ci --omit=dev && npm cache clean --force

COPY shared ./shared
COPY services/payment ./services/payment

WORKDIR /app/services/payment
ENV NODE_ENV=production
USER node
EXPOSE 8006

# node directly (not npm start) so SIGTERM from Docker or ECS reaches the process.
CMD ["node", "index.js"]
