#!/bin/sh
# Synology DSM 작업 스케줄러용 자동 업데이트 스크립트 (root 권한 실행)
# 사용 예 (DSM 작업 스케줄러 사용자 정의 스크립트):
#   /volume1/docker/familycalender/scripts/nas-auto-update.sh
set -eu
export PATH="/usr/syno/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

PROJECT_DIR="${1:-$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)}"
cd "$PROJECT_DIR"

if [ -f "compose.ghcr.yaml" ]; then
  COMPOSE_FILE="compose.ghcr.yaml"
else
  COMPOSE_FILE="compose.yaml"
fi

# 1. 최신 GHCR 이미지 내려받기
docker compose -f "$COMPOSE_FILE" pull -q calendar

# 2. 현재 실행 중인 컨테이너가 이미 최신 이미지면 아무것도 하지 않고 종료
CID="$(docker compose -f "$COMPOSE_FILE" ps -q calendar 2>/dev/null | head -n 1 || true)"
if [ -n "$CID" ]; then
  RUNNING="$(docker inspect --format '{{.State.Running}}' "$CID" 2>/dev/null || echo false)"
  IMAGE_REF="$(docker inspect --format '{{.Config.Image}}' "$CID" 2>/dev/null || true)"
  CUR_IMG="$(docker inspect --format '{{.Image}}' "$CID" 2>/dev/null || true)"
  NEW_IMG=""
  if [ -n "$IMAGE_REF" ]; then
    NEW_IMG="$(docker image inspect --format '{{.Id}}' "$IMAGE_REF" 2>/dev/null || true)"
  fi

  if [ "$RUNNING" = "true" ] && [ -n "$CUR_IMG" ] && [ "$CUR_IMG" = "$NEW_IMG" ]; then
    exit 0
  fi

  # 3. 새 이미지가 있을 때만 DSM Container Manager API로 먼저 정상 중지
  #    (CLI docker compose up -d가 실행 중인 컨테이너를 바로 종료하면 DSM이
  #     종료 코드 0이어도 "예기치 않게 중지됨" 경고를 띄우는 문제를 방지)
  if [ "$RUNNING" = "true" ] && command -v synowebapi >/dev/null 2>&1; then
    CNAME="$(docker inspect --format '{{.Name}}' "$CID" 2>/dev/null | sed 's#^/##')"
    if [ -n "$CNAME" ]; then
      synowebapi --exec api=SYNO.Docker.Container version=1 method=stop name="\"${CNAME}\"" >/dev/null 2>&1 || true
      i=0
      while [ "$i" -lt 15 ]; do
        STATE="$(docker inspect --format '{{.State.Running}}' "$CID" 2>/dev/null || echo false)"
        [ "$STATE" != "true" ] && break
        sleep 1
        i=$((i + 1))
      done
    fi
  fi
fi

# 4. 새 이미지로 컨테이너 재생성 및 시작
docker compose -f "$COMPOSE_FILE" up -d --remove-orphans calendar

# 5. 이전에 사용하던 famical 구버전 미사용 이미지만 정리 (다른 앱 이미지는 건드리지 않음)
docker image prune -f --filter "label=org.opencontainers.image.source=https://github.com/6k5duh/famical" >/dev/null 2>&1 || true
