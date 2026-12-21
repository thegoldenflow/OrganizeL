# NextStep 生产镜像：一个容器同时提供页面和 API（server/index.ts 会托管 dist/）。
#
#   docker build -t wsyjh8/nextstep:v0.1.0 .
#
# 后端的 .ts 文件直接用 Node 运行（Node 22.18 起默认支持），不需要编译，所以运行阶段只带 server/ 和 dist/。
# 数据库连接串通过环境变量 DATABASE_URL 传入，镜像里不放任何密码。

# ---- 1. 构建：类型检查 + vite build ----
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src
COPY server ./server
RUN npm run build

# ---- 2. 只装运行时依赖（express、pg） ----
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# ---- 3. 运行 ----
FROM node:22-slim
ENV NODE_ENV=production \
    PORT=8787
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.ts"]
