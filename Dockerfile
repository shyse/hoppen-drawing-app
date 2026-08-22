# --- Base stage ---
FROM node:20-alpine AS base
WORKDIR /app
COPY package*.json ./

# --- Development stage ---
FROM base AS development
RUN npm install
COPY . .
CMD ["npm", "run", "dev"]

# --- Production Builder stage ---
FROM base AS production-builder
RUN npm install --omit=dev
COPY . .

# --- Production Runner stage ---
FROM node:20-alpine AS production
WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
COPY --from=production-builder /app/node_modules ./node_modules
COPY --from=production-builder /app/server.js ./server.js
COPY --from=production-builder /app/public ./public

EXPOSE 3000
CMD ["npm", "start"]
