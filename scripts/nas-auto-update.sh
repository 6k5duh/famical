#!/bin/sh
# Synology DSM 작업 스케줄러용 자동 업데이트 스크립트
# 사용 예 (DSM 작업 스케줄러 사용자 정의 스크립트):
#   /volume1/docker/famical/scripts/nas-auto-update.sh
set -eu
export PATH="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

PROJECT_DIR="${1:-$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)}"
cd "$PROJECT_DIR"

if [ -f "compose.ghcr.yaml" ]; then
  COMPOSE_FILE="compose.ghcr.yaml"
else
  COMPOSE_FILE="compose.yaml"
fi

# 1. 최신 GHCR 이미지 확인 및 내려받기 (변경 없으면 컨테이너를 재시작하지 않음)
docker compose -f "$COMPOSE_FILE" pull -q calendar
docker compose -f "$COMPOSE_FILE" up -d --remove-orphans calendar

# 2. 이전에 사용하던 famical 구버전 미사용 이미지만 정리 (다른 앱 이미지는 건드리지 않음)
docker image prune -f --filter "label=org.opencontainers.image.source=https://github.com/6k5duh/famical" >/dev/null 2>&1 || true
