# --- Base stage ---
# Node.js 20 は EOL 済みのため、サポート中の LTS (Node.js 24 Alpine) を使用
FROM node:25-alpine AS base
WORKDIR /app
COPY package.json package-lock.json ./

# --- Development stage ---
FROM base AS development
# package-lock.json に厳密に従った再現性の高いインストールを行う
RUN npm ci
COPY . .
CMD ["npm", "run", "dev"]

# --- Production Builder stage ---
FROM base AS production-builder
# 本番依存のみをロックファイル通りにクリーンインストール
RUN npm ci --omit=dev && npm cache clean --force

# --- Production Runner stage ---
FROM node:25-alpine AS production
WORKDIR /app
ENV NODE_ENV=production

# 実行ファイル群は root 所有のまま読み取り専用とし、永続化対象の /app/data のみ node ユーザーに書き込み権限を付与
RUN mkdir -p /app/data && chown node:node /app/data

COPY package.json package-lock.json ./
COPY --from=production-builder /app/node_modules ./node_modules
COPY server.js ./server.js
COPY public ./public

# セキュリティ強化のため root ではなく公式イメージ同梱の非特権ユーザーで実行
USER node

EXPOSE 3000

# curl 等の追加パッケージを入れず、Node.js 標準の fetch でヘルスチェックを行う
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000)).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# npm を介さず直接 node を起動し、SIGTERM 等のシグナルを適切に処理できるようにする
CMD ["node", "server.js"]
