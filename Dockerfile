# Better Simulator — 정적 번들을 만들어 nginx로 내보내는 2단계 빌드.
#   docker compose up -d --build   (docker-compose.yml 참고)

# ── 1) 빌드: 타입 검사 + 번들
# 빌드 도구(TypeScript 7, Rolldown, Lightning CSS)가 플랫폼별 네이티브 바이너리를 쓰므로
# musl(alpine)이 아니라 glibc 기반 이미지에서 만든다. 이 단계는 최종 이미지에 남지 않는다.
FROM node:22-bookworm-slim AS build
WORKDIR /app

# 의존성 층을 먼저 만든다 — 소스만 바뀌면 설치를 다시 하지 않는다
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build

# ── 2) 실행: dist/만 들고 가는 nginx
FROM nginx:stable-alpine AS runtime
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/healthz || exit 1
