# 달력 다운로드

## 최신 자동 릴리스 고정 링크 (GitHub Releases `latest`)

- [NAS 웹앱 최신 ZIP 다운로드](https://github.com/6k5duh/famical/releases/latest/download/famical-nas-latest.zip) · [설치 안내](../setupmanual.md)
- [Android 최신 APK 다운로드](https://github.com/6k5duh/famical/releases/latest/download/famical-android-latest.apk) · [Android 설치 안내](../android/README.md)
- [Windows x64 최신 ZIP 다운로드](https://github.com/6k5duh/famical/releases/latest/download/famical-windows-x64-latest.zip) · [Windows 설치 안내](../windows/README.md)

## 기존 릴리스 직접 다운로드

[Android v2.7.0 APK 다운로드](https://github.com/6k5duh/famical/releases/download/apps-2026-12-08/famical-android-2.7.0.apk) · [Android 설치 안내](../android/README.md)

[Windows v2.2.1 x64 ZIP 다운로드 (공휴일 9pt)](https://github.com/6k5duh/famical/releases/download/apps-2026-12-08/famical-windows-x64-9pt.zip) · [Windows 설치 안내](../windows/README.md)

Android v2.7.0은 휴대전화의 주간·야간 설정을 기본으로 따릅니다. 앱 **설정 → 화면 모드**에서 일반 모드나 다크 모드로 고정할 수 있습니다.

공휴일명은 음력 날짜 오른쪽의 남은 공간에 가운데 정렬됩니다. Windows에서는 생략된 이름 위에 마우스를 올려 전체 이름을 확인할 수 있습니다.

Windows v2.2.0 · Android v2.6.0 · NAS 웹 v2.2.0에서 시작일부터 종료일까지 작은 달력으로 연이어 선택할 수 있습니다. Windows와 웹은 년·월·일 다이얼 위에서 마우스 휠을 지원합니다.

Android v2.5.2는 홈 화면 달력 아이콘의 모서리와 날짜 칸을 둥글게 다듬었습니다. 테마 아이콘을 사용하는 경우에도 둥근 달력 모양이 표시됩니다.

Android v2.5.1에서는 상단 연월을 누르면 오늘 날짜로 돌아갑니다.

Android v2.5.0은 메인 화면의 연월을 가운데 정렬합니다. 왼쪽 일정 필터에서 모든 일정·회사 일정·가족 일정·개인 일정을 선택하면 달력과 날짜별 목록이 함께 바뀝니다.

NAS v2.1.0으로 업데이트하면 웹·Windows·Android에서 **개인** 일정을 등록하고 작성한 계정으로만 조회할 수 있습니다. Windows에서는 오늘 버튼 옆 필터에서 **개인일정만**을 선택합니다.

Android v2.1.2은 좌우 월 이동 슬라이드와 달력 접기·펼치기의 부드러운 높이 전환을 제공합니다. 접힌 달력 아래에는 선택한 날짜의 일정 3줄을 표시하며 추가 일정은 목록을 스크롤해 확인합니다. 달력을 아래로 밀면 다시 펼칩니다.

일정 막대 색상 16가지를 제공하며, 색상 선택창에서 실제 색상 견본을 확인합니다. 달력 배경에 사용하는 색상값은 선택지에서 제외했습니다.

NAS를 v2.0.1으로 먼저 업데이트하고 기존 데이터 볼륨·관리자 설정 파일을 유지하세요. 앱 설치 후 가족 계정으로 첫 로그인·동기화를 진행합니다. 기본 서버는 `https://famical.ymsh.synology.me/`입니다.

Windows와 Android는 기기에서 달력을 그리며, 기기 저장 일정으로 오프라인 조회·추가·수정·삭제를 지원합니다. 재연결 시 변경을 전송하며, 동시에 수정된 일정은 확인 후 적용합니다. 기존 웹앱도 같은 계정과 일정으로 사용할 수 있습니다.

음력·연간 반복·교대조·회사/가족·공개 범위·평일 연속 일수·인접 달 날짜 표시를 지원합니다. Windows는 크기·투명도 조절, 트레이, Alt+Tab 제외와 간편/상세 입력을 제공합니다. Android는 기존 위젯과 삼성·휴대전화 캘린더 연동을 유지합니다.

APK는 R8·리소스 축소를 적용한 릴리스 빌드이며 기존 APK와 같은 개발용 인증서로 서명했습니다. Windows는 .NET Framework 4.8을 사용합니다.

[이전 버전 APK·ZIP 전체 목록](https://github.com/6k5duh/famical/releases/tag/apps-archive-2026-12-08) · [체크섬](SHA256SUMS) · [빌드·검증 정보](build-info.json)

서버 자동 테스트, Android Robolectric 테스트, Windows C# 핵심 모델·통신의 Flask 연동 테스트와 웹 브라우저 검증을 완료했습니다. 실제 Windows UI와 삼성 기기에서의 실행은 확인이 필요합니다.

iPhone은 기존 웹앱과 Scriptable 위젯을 사용할 수 있습니다. [Scriptable 위젯 파일](FamicalCalendar.scriptable) · [iPhone 안내](../ios/scriptable/README.md)

이전 Android APK는 [v1.2.1](https://github.com/6k5duh/famical/releases/download/apps-archive-2026-12-08/famical-android-1.2.1-debug.apk), 이전 Windows 웹 화면 앱은 [v1.1.1](https://github.com/6k5duh/famical/releases/download/apps-archive-2026-12-08/famical-windows-1.1.1-x64.zip)에서 받을 수 있습니다.

Android v2.1.2에서는 홈 화면 위젯의 날짜 칸을 누르면 해당 월·날짜를 선택하고 하단에 그날의 일정 목록을 엽니다. 이미 앱이 실행 중이어도 적용됩니다. APK 업데이트 후 위젯의 갱신 버튼을 한 번 누르세요. NAS가 v2.0.1이면 서버 재설치는 필요 없습니다.

Windows v2.0.2에서는 날짜 칸의 빈 공간을 더블클릭하면 해당 날짜의 간편 입력창을 엽니다. 새 일정 기본값은 회사·나에게만 보이기이며 상세 버튼으로 변경합니다. NAS가 v2.0.1이면 서버 재빌드는 필요 없습니다.

Windows v2.0.3에서는 빠른 일정 추가창에서 Esc를 누르면 저장하지 않고 취소합니다. 상세를 펼친 상태에서도 적용됩니다.

Windows v2.0.4에서는 창 위치·크기·최대화 상태·투명도를 자동 저장하고 다시 실행할 때 복원합니다. 업데이트 후 원하는 위치와 크기로 한 번 조절하세요. NAS 재빌드는 필요 없습니다.

Android v2.2.0 / Windows v2.0.5의 표시 이름은 **달력**입니다. 기존 설치와 같은 식별자·저장 경로를 유지합니다. Android 설정에서 SMS 자동 등록을 켜고 권한을 허용하면 지정 번호의 휴가승인 요청을 회사·개인 일정으로 자동 등록합니다. [SMS 설정과 지원 범위](../android/README.md#휴가-요청-sms-자동-등록-v220)를 확인하세요. 앱 기능에는 NAS 재빌드가 필요 없으며, 웹의 제목 변경은 NAS 소스 업데이트·재빌드 후 적용됩니다.

Android v2.2.1은 휴가 요청 SMS의 9가지 종류를 지정한 약칭(년차·생휴·경조·향군·유급·무급·출산·돌봄·유결)으로 등록합니다. 사진의 괄호 설명이 붙은 종류도 인식합니다. 기존 앱 위에 업데이트 설치하면 자동 등록 설정이 유지되며 NAS/Windows 업데이트는 필요 없습니다.

Android v2.2.2와 Windows v2.0.6은 달력 하단의 동기화 시각을 숨깁니다. 실제 동기화는 유지합니다. Windows는 둥근 창·날짜 칸·버튼과 2포인트 커진 날짜 숫자를 적용했습니다. NAS 재빌드는 필요 없습니다.

Windows v2.0.7은 날짜 숫자를 v2.0.6보다 4포인트 더 키우고 음력을 `(10.19)`처럼 월·일만 표시합니다. NAS·Android 업데이트는 필요 없습니다.

웹/NAS v2.0.2는 날짜 확대·간결한 음력·둥근 모서리·동기화 시각 숨김과 빈칸 더블클릭 빠른 입력을 반영했습니다. 웹 변경은 NAS 프로젝트의 소스 교체 후 빌드·컨테이너 재생성이 필요합니다. 데이터 볼륨과 기존 설정을 유지하세요.

Android v2.2.3은 위젯 버전·상태 문구를 숨기고 상단 날짜를 4sp 키웠습니다. 업데이트 후 위젯에서 갱신을 누르면 적용됩니다.

Windows v2.0.8은 빠른 일정 입력창의 날짜를 16pt로 키우고 평일은 흰색, 주말·공휴일·등록된 회사 휴무일은 빨간색으로 표시합니다.

Windows v2.0.9, Android v2.2.4(앱·위젯), 웹/NAS v2.0.3과 iPhone 위젯 소스에 일반 토요일 파란색 RGB(0,0,255)를 적용했습니다. 공휴일·회사 휴무일은 빨간색이 우선합니다. 웹은 NAS 소스 교체 후 재빌드하고, Scriptable은 최신 스크립트를 다시 가져오세요. iOS 네이티브 위젯은 소스만 업데이트했으며 새 IPA를 빌드하지 않았습니다.

Windows v2.0.10 / Android v2.2.5 / 웹 v2.0.4와 iPhone 위젯은 토요일 숫자의 명암 대비를 높이고 일반 토요일에 주간·야간 배경을 적용합니다. 공휴일·회사 휴무일은 휴무 표시가 우선하며 회사 연속 일정에서는 여전히 토·일을 제외합니다.

Android v2.3.0에서는 위젯 상단 날짜를 가운데 정렬했습니다. ‹와 ›를 누르면 위젯마다 이전·다음 달로 이동합니다. 이번 달에는 오늘 날짜와 요일, 다른 달에는 보고 있는 연월이 표시됩니다. 날짜 칸을 누르면 그날의 일정 목록을 엽니다.
