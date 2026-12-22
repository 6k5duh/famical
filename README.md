# 달력

[현재 NAS 서버 버전](VERSION) · [NAS 배포 파일](https://github.com/6k5duh/famical/releases?q=nas-v)

Synology DS920+에서 Docker로 실행하고, 갤럭시·iPhone 브라우저와 홈 화면 앱으로 함께 쓰는 가족 캘린더입니다.

Windows와 Android는 네이티브 달력·기기 저장·오프라인 편집·재연결 동기화를 지원합니다. NAS 웹앱도 같은 계정과 일정으로 사용할 수 있습니다.

[Windows 설치 파일과 안내](https://github.com/6k5duh/famical/blob/main/windows/README.md) · [Android APK와 안내](https://github.com/6k5duh/famical/blob/main/android/README.md)

기존 사용자는 NAS 서버를 먼저 업데이트한 뒤 각 앱을 설치합니다. 기존 데이터 볼륨과 `initial-admin.env`를 유지하고 앱에서 첫 로그인·동기화를 진행하세요.

**처음 설치:** [Synology A to Z 설치 안내](setupmanual.md)

**안드로이드 앱·위젯:** [APK 설치 및 사용 안내](https://github.com/6k5duh/famical/blob/main/android/README.md) · [앱 다운로드](https://github.com/6k5duh/famical/releases)

**iPhone 앱·위젯 소스:** [iOS 설치·서명 조건 및 빌드 안내](https://github.com/6k5duh/famical/blob/main/ios/README.md) — 서명된 iPhone 설치 파일은 아직 제공하지 않습니다.

현재 구성은 폴더 `docker/famical`, 배포 이미지 `famical:<VERSION 파일의 값>`, 컨테이너 `famical`, 데이터 볼륨 `famical-data`를 사용합니다. 이전 버전의 `family-calendar-data`는 자동으로 연결하지 않습니다. 기존 계정·일정을 유지하려면 볼륨을 별도로 이전해야 하며, 이 안내서는 새 설치 기준입니다.

## 기능

- 가족별 로그인, 관리자 화면에서 추가 가족 계정 생성
- 초기 설정 파일로 최초 관리자 생성 (기본 비밀번호 없음)
- 일정별 모두에게 / 나에게만 공개 범위 선택, 전체/내 일정 보기
- 일정 구분에서 **개인**을 선택하면 공개 범위가 **나에게만 보이기**로 고정됩니다. 작성한 계정으로 로그인하면 웹·Windows·Android에서 조회할 수 있습니다. 개인 일정은 Android 홈 화면 위젯 및 휴대전화 외부 캘린더 연동에서 제외됩니다.
- 비공개 일정은 관리자에게도 숨김, 공유 일정은 작성자·관리자가 수정·삭제
- 종료일을 포함한 최대 366일 기간 일정과 16가지 색상 막대
- A/B조 평일 교대 음영과 ON/OFF, 사진에 맞춘 주말 분홍색
- 날짜 숫자 옆 한국 음력, 양력·음력 선택과 매년 반복
- 로그인 전후 화면 하단 버전 표시, `/api/version` 상태 확인

## Docker 시작

`initial-admin.env.example`을 `initial-admin.env`로 복사하고 본인 관리자 아이디·표시 이름·12자 이상 비밀번호를 설정한 뒤 실행합니다. 실제 비밀번호 파일은 GitHub에 올리지 않습니다.

```sh
cp initial-admin.env.example initial-admin.env
# Edit initial-admin.env and set your own INITIAL_ADMIN_PASSWORD.
docker compose up -d --build
```

기본 연결은 NAS의 `127.0.0.1:8090`이며 HTTPS 역방향 프록시로 접속합니다. 자세한 DNS·인증서·로그인·가족 계정 생성 순서는 설치 안내를 참고하세요.

### 이미지 버전과 배포 ZIP

DSM용 릴리스 ZIP에는 `VERSION`에서 이미지 태그와 빌드 인자를 채운 `compose.yaml`이 포함됩니다. ZIP의 파일을 풀어 Container Manager에서 빌드하면 이미지 태그와 OCI 라벨 `org.opencontainers.image.version`이 앱의 버전과 일치합니다. [NAS 릴리스 목록](https://github.com/6k5duh/famical/releases?q=nas-v)

Git 체크아웃에서 `docker compose up -d --build`를 그대로 실행하면 개발용 태그 `famical:local`이 붙습니다. 버전 태그와 라벨을 붙이려면 관리자 설정 파일을 준비하고 다음 명령을 실행합니다.

```sh
FAMICAL_VERSION="$(cat VERSION)" docker compose up -d --build
```

NAS 서버를 릴리스할 때는 루트의 `VERSION`을 수정한 뒤 `node --no-warnings=ExperimentalWarning scripts/package_nas.mjs /tmp/famical-dist`를 실행합니다. 출력된 `famical-nas-<버전>.zip`을 해당 버전의 GitHub Release에 첨부하세요. Windows 및 Android 앱 버전은 각 앱의 배포 기준을 따릅니다.

`main` 브랜치에 푸시하면 GitHub Actions가 `ghcr.io/6k5duh/famical:latest` 이미지도 자동으로 빌드·배포합니다. Synology NAS에서 [compose.ghcr.yaml](compose.ghcr.yaml)과 [nas-auto-update.sh](scripts/nas-auto-update.sh)를 사용하면 포트 개방 없이 자동 업데이트할 수 있습니다. ([설정 방법](setupmanual.md#github-커밋-시-자동-업데이트-ghcr--dsm-작업-스케줄러-권장))

## 로컬 개발

Node.js 22 기준입니다. 아래 쿠키 설정은 로컬 HTTP 개발용입니다.

```sh
npm ci
export DATA_DIR="$PWD/data"
export COOKIE_SECURE=false
npm run account -- add-user admin --name '관리자' --admin
npm start
```

http://127.0.0.1:3000 에 접속합니다. 관리자 로그인 후 가족 계정 관리에서 계정을 추가합니다. 초기 환경 변수는 계정이 하나도 없을 때만 사용하며 기존 비밀번호를 덮어쓰지 않습니다.

## 테스트

```sh
npm run build
npm test
```

테스트는 `createApp({ dataDir: 임시_디렉터리 })`로 앱마다 별도 SQLite와 세션 키를 생성합니다. 실제 비밀번호·일정 DB·세션 키는 저장소에 포함하지 않습니다.

서버를 시작하면 `src/store.ts`의 마이그레이션이 SQLite의 `PRAGMA user_version`을 읽고 필요한 변경을 한 트랜잭션에서 적용합니다. 새 스키마가 필요하면 기존 마이그레이션 뒤에 추가합니다.

## 제한

한국 음력은 1900~2050년을 지원하며, 해당 음력 날짜·윤달이 없는 해는 건너뜁니다. 기간 일정 양 끝에 같은 양력/음력 기준과 윤달 여부를 적용합니다. 반복 일정 수정·삭제는 시리즈 전체에 적용합니다. 웹 계정 관리는 목록 조회·신규 생성 기능입니다. 알림·오프라인 편집·공휴일 자동 표시는 포함하지 않습니다.

## 웹 기능

로그인 실패 횟수는 최근 15분 동안 접속 IP와 계정 조합별로 10회, 같은 IP의 모든 계정을 합해 30회까지 허용합니다. DSM 역방향 프록시 설정과 업데이트 절차는 [설치 안내](setupmanual.md#f-외부-도메인과-https-연결)를 참고하세요.

상세 일정의 시작일이나 종료일을 누르면 작은 달력이 열립니다. 위쪽 년·월·일 다이얼을 조절한 뒤 날짜를 선택하세요. 시작일을 고르면 이어서 종료일을 선택하며, 같은 날을 두 번 선택하면 하루 일정이 됩니다. **숫자 입력**으로 직접 입력할 수도 있습니다. 각 다이얼 위에서 마우스 휠을 돌리면 값이 바뀝니다.

날짜 숫자 확대, `(10.19)` 형태의 음력 표기, 둥근 날짜 칸·버튼, 동기화 시각 숨김을 적용했습니다. 자동 새로고침은 30초 주기로 유지하며 연결 오류는 표시합니다. 마우스로 날짜 칸의 빈 공간을 더블클릭하면 회사·나에게만 공개 기본값의 빠른 입력창을 엽니다. 한 줄에 하나씩 일정을 입력하고 상세에서 기간·공개 범위 등을 바꿀 수 있습니다. Esc는 저장 없이 창을 닫습니다. 날짜 숫자 클릭과 모바일 터치는 기존 상세 입력을 엽니다.

일반 웹은 기존 가족·공유 기본값을 유지합니다. `/?view=desktop`은 상단 제목을 숨기고 한 화면에 달력을 맞추는 어두운 달력 전용 보기입니다. Android의 SMS 자동 등록·약칭은 앱에서 처리하고 생성된 일정을 웹에서도 동기화해 표시합니다. 웹브라우저 자체의 SMS 수신, Windows 트레이·창 위치 복원은 제공하지 않습니다.

업데이트 시 기존 Container Manager 프로젝트의 소스를 교체하고 빌드·재생성하세요. 기존 데이터 볼륨·환경 설정·포트 연결은 유지합니다. `/api/version`이 [VERSION](VERSION) 파일과 일치하는지 확인하고 브라우저를 새로고침하세요. 자세한 절차는 [설치 안내](setupmanual.md#k-이후-업데이트와-데이터-관리)를 참고하세요.
