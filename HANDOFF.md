# 달력 개발 인수인계

네이티브 앱의 배포 기준 커밋은 [ae18fc3](https://github.com/6k5duh/famical/commit/ae18fc35d73dac5d7d16897913187384ff0f3c09)입니다. 이후 작업을 시작할 때는 `main`의 최신 커밋과 이 기준점 사이의 변경부터 확인하세요.

## 현재 배포본

| 대상 | 배포 상태 | 다운로드 및 설치 |
| --- | --- | --- |
| Windows x64 | 프로젝트 버전 2.2.1. 최신 ZIP에는 월간 달력 공휴일 이름을 9pt로 키운 수정이 들어 있습니다. | [9pt 적용 ZIP 직접 다운로드](https://github.com/6k5duh/famical/releases/download/apps-2026-12-08/famical-windows-x64-9pt.zip) · [실행 안내](windows/README.md) |
| Android | 2.7.0 (versionCode 25). 화면 모드는 기본으로 휴대전화 설정을 따르며 앱에서 일반·다크 모드를 선택할 수 있습니다. | [APK 직접 다운로드](https://github.com/6k5duh/famical/releases/download/apps-2026-12-08/famical-android-2.7.0.apk) · [설치 안내](android/README.md) |
| Synology NAS 웹앱 | 배포 버전은 [VERSION](VERSION)에서 확인합니다. DSM 역프록시의 접속 IP로 로그인 실패를 제한합니다. Container Manager의 Compose 서비스 이름은 `calendar`입니다. | [처음 설치 및 기존 프로젝트 업데이트](setupmanual.md) |

Windows의 기존 `famical-windows-2.2.1-x64.zip`과 9pt 수정본은 파일명이 다릅니다. 업데이트할 때는 트레이에서 앱을 **종료**하고 위 9pt ZIP을 풀어 `Famical.exe`를 실행합니다. 이 수정은 Windows 화면에만 적용되므로 NAS 재빌드는 필요 없습니다.

## 어디에서 수정하나요?

| 작업 | 시작할 파일 |
| --- | --- |
| 웹 화면과 월간 일정 배치 | [HTML](templates/index.html), [화면 동작](static/app.js), [일정 막대 배치](static/calendar-layout.mjs), [기본 스타일](static/style.css), [데스크톱 스타일](static/desktop.css) |
| NAS 앱 초기화 | [Flask 팩토리](app.py) |
| NAS 계정·세션·권한 | [인증](server/auth.py) |
| NAS SQLite 스키마·마이그레이션 | [데이터베이스](server/database.py) |
| NAS 날짜 계산·일정·동기화 | [일정 API](server/events.py), [네이티브 동기화 API](native_sync.py), [휴대전화 캘린더 연동 API](calendar_sync.py) |
| 공휴일·2027년 회사 휴무 | [공휴일 규칙](calendar_holidays.py), [네이티브용 달력 데이터 생성](native/build_calendar.py) |
| Windows 달력·간편 입력·트레이 | [달력 화면](windows/Native/CalendarView.cs), [기간 선택기](windows/Native/DateRangePicker.cs), [트레이와 창](windows/Program.cs), [오프라인 저장](windows/Native/NativeStore.cs) |
| Android 달력·화면 모드·위젯 | [메인 화면](android/app/src/main/java/org/famical/calendar/MainActivity.java), [월간 화면](android/app/src/main/java/org/famical/calendar/NativeMonthView.java), [테마 리소스](android/app/src/main/res), [위젯](android/app/src/main/java/org/famical/calendar/CalendarWidget.java) |

Windows 공휴일 글씨를 다시 조정하려면 `CalendarView.cs`에서 `Text = holiday`를 찾으세요. WPF의 `FontSize = 12`는 9pt입니다. 공휴일명은 음력 월일과 교대조 표시 사이의 남은 공간에 가운데 정렬됩니다. 창을 좁히면 긴 이름은 말줄임되고, 마우스를 올리면 전체 이름이 보입니다.

## 다음 변경에서 지킬 동작

- 공통 기능은 NAS 웹·Windows·Android에서 함께 확인합니다. 특정 플랫폼을 지목한 변경은 그 범위를 따릅니다. Apple 소스 업데이트는 사용자가 다시 요청할 때 재개합니다.
- Windows와 Android는 달력을 기기에서 그리고 오프라인 편집을 저장합니다. 기본 서버는 `https://famical.ymsh.synology.me/`입니다. 동기화를 수정하면 오프라인 저장 → 재연결 → 다른 기기 조회까지 확인하고, 같은 변경을 재전송해도 일정이 중복되지 않는지 확인합니다.
- 개인 일정은 작성 계정만 조회할 수 있으며 Android 홈 위젯과 휴대전화 캘린더 연동에서 제외합니다. 권한을 변경할 때는 작성자·다른 가족·관리자 계정으로 서버 응답도 확인합니다. Windows의 시작 필터는 **회사일정만**, 간편 입력 기본값은 **회사 · 나에게만 보이기**입니다.
- 회사의 여러 날 일정은 토·일을 건너뛰어 일수를 셉니다. 2026년 11월 20일~24일은 금요일 (1/3), 월요일 (2/3), 화요일 (3/3)입니다. 교대조의 기준 주는 2026년 11월 17일 A조 야간·B조 주간이며, 23일 월요일에 바뀝니다. 일반 토요일은 해당 주의 교대조 배경색을 따릅니다.
- 공휴일 규칙을 고치면 Python 의존성을 설치한 환경에서 `python native/build_calendar.py`를 실행해 [공유 데이터](native/assets/calendar.dat)를 갱신하세요. 웹은 서버 규칙을 읽고 두 네이티브 앱은 빌드에 포함한 데이터를 읽습니다.

## 빌드와 검증

**NAS 웹과 서버.** 저장소 루트에서 Python 가상환경을 활성화한 뒤 아래 명령을 실행합니다. Python 테스트는 임시 데이터베이스를 사용합니다.

```sh
python -m pip install -r requirements.txt
python -m unittest -v test_app test_native_sync
node --test test_calendar_layout.mjs test_preferences.cjs
```

NAS 릴리스는 루트의 `VERSION`을 갱신한 뒤 GitHub Actions의 **NAS source release**를 `main`에서 실행합니다. 같은 소스 버전으로 이미지 태그와 OCI 버전 라벨이 지정된 DSM용 ZIP, 체크섬, 릴리스 태그가 생성됩니다. [NAS 릴리스 워크플로](.github/workflows/nas-release.yml)

NAS의 기존 설치는 현재 Compose 프로젝트 디렉터리에서 `docker compose up -d --build calendar`로 갱신합니다. 계정과 일정이 있는 `famical-data` 볼륨 및 실제 `initial-admin.env`를 보존하고, 배포 후 `/api/version`에서 서버 버전을 확인합니다. [NAS 설치 안내](setupmanual.md)

**Windows.** .NET 8 SDK로 저장소 루트에서 `dotnet build windows/Famical.csproj -c Release`를 실행합니다. 배포 ZIP에는 `windows/bin/Release/net48/`의 `Famical.exe`, `Famical.exe.config`, `THIRD_PARTY_NOTICES.txt`를 넣습니다. 실제 화면 확인에는 Windows 10/11 x64와 .NET Framework 4.8이 필요합니다. 9pt 수정본은 Release 빌드와 ZIP 다운로드를 확인했고, 실제 Windows에서의 글자 크기와 말줄임은 확인할 항목으로 남아 있습니다.

**Android.** JDK 17과 Android SDK 35를 준비하고 다음 명령을 실행합니다. APK는 `android/app/build/outputs/apk/release/`에 생성됩니다. 기존 앱 위에 설치할 배포본은 기존 서명 인증서를 사용해야 합니다. [Android 빌드 및 업데이트 안내](android/README.md)

```sh
cd android
./gradlew testDebugUnitTest assembleRelease
```

새 버전의 APK·ZIP은 빌드한 커밋을 가리키는 GitHub Release에 첨부합니다. 배포 파일의 SHA-256을 [체크섬 목록](downloads/SHA256SUMS)에 추가하고, [다운로드 안내](downloads/README.md)와 플랫폼별 안내의 최신 링크를 갱신하세요. 공개 링크에서 내려받은 파일의 해시가 일치하는지 확인합니다.
