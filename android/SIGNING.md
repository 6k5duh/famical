# Android 릴리스 서명

달력 v2.7.1부터 소유자가 보관하는 전용 키로 APK를 서명합니다. 아래 1~2단계는 처음 한 번, 3단계는 새 APK가 필요할 때, 4단계는 기존 서명에서 전환하는 휴대전화마다 한 번 진행합니다. NAS 설정은 그대로 사용할 수 있습니다.

## 1. Windows PC에서 전용 키 만들기

**Windows PowerShell**을 엽니다. `keytool`과 `gh` 명령이 이미 동작하면 설치는 건너뛰세요. 필요한 도구는 아래 명령으로 설치한 뒤 PowerShell을 새로 열면 됩니다.

```powershell
winget install --id EclipseAdoptium.Temurin.17.JDK -e
winget install --id GitHub.cli -e
```

다음 블록을 실행합니다. 키는 내 Windows 사용자 폴더 아래 `FamicalSigning\famical-release.p12`에 만들어집니다. 이미 생성한 키가 있다면 기존 파일로 2단계부터 진행하세요.

```powershell
$keyDir = Join-Path $env:USERPROFILE 'FamicalSigning'
$keyFile = Join-Path $keyDir 'famical-release.p12'
New-Item -ItemType Directory -Force $keyDir | Out-Null
if (Test-Path $keyFile) { throw "기존 키가 있습니다. 이 파일을 보관하고 2단계로 진행하세요." }
keytool -genkeypair -keystore "$keyFile" -storetype PKCS12 -alias famical-release -keyalg RSA -keysize 3072 -validity 12000 -dname "CN=Famical Android Release"
```

비밀번호를 물으면 비밀번호 관리자로 생성한 20자 이상의 영문·숫자 조합을 두 번 입력합니다. 입력 내용이 화면에 표시되지 않는 것이 정상입니다. 생성한 **.p12 파일은 별도 백업 장치에**, **비밀번호는 비밀번호 관리자에** 보관하세요. 다음 버전을 같은 앱 위에 업데이트하려면 이 키가 필요합니다. GitHub Secrets에 등록한 값은 다시 내려받을 수 없습니다.

## 2. GitHub Actions에 키와 비밀번호 등록하기

같은 PowerShell 창에서 아래 명령을 실행합니다. `gh auth login`에서는 **GitHub.com → HTTPS → 브라우저 로그인**을 선택하고 저장소 관리자 계정으로 로그인하세요. 이미 로그인했다면 첫 줄을 건너뛰어도 됩니다.

```powershell
gh auth login
$keyFile = Join-Path $env:USERPROFILE 'FamicalSigning\famical-release.p12'
[Convert]::ToBase64String([IO.File]::ReadAllBytes($keyFile)) | gh secret set FAMICAL_KEYSTORE_BASE64 --repo 6k5duh/famical
gh secret set FAMICAL_KEYSTORE_PASSWORD --repo 6k5duh/famical
```

마지막 명령이 값을 물으면 **1단계에서 정한 비밀번호**를 입력하고 Enter를 누릅니다. 첫 번째 값은 명령이 파일에서 읽어 직접 전달합니다. `gh secret list --repo 6k5duh/famical`에서 두 이름이 보이면 등록 완료입니다. 키와 비밀번호는 소스, 이슈, 채팅에 붙여 넣지 마세요.

## 3. APK 빌드 및 확인

1. GitHub 저장소의 **Actions → Android signed APK → Run workflow**에서 브랜치 **main**을 선택하고 실행합니다. [워크플로 열기](https://github.com/6k5duh/famical/actions/workflows/android-release.yml)
2. 초록색 체크가 뜨면 실행 결과 하단 **Artifacts → famical-android-signed**를 다운로드합니다. GitHub에 로그인해야 합니다. ZIP을 풀면 설치할 `app-release.apk`가 나옵니다.
3. **Build and verify signed APK** 단계 마지막의 인증서 SHA-256과 아래 명령이 출력하는 로컬 인증서의 SHA-256을 처음 한 번 대조하세요. 대소문자와 콜론을 제외한 숫자·문자열이 같아야 합니다. 이후 업데이트에서도 이 지문을 사용합니다.

```powershell
keytool -list -v -storetype PKCS12 -keystore "$env:USERPROFILE\FamicalSigning\famical-release.p12" -alias famical-release
```

가족에게 공개 배포할 때는 확인한 APK를 GitHub Release에 첨부하고 APK 파일 자체의 SHA-256을 [배포 목록](../downloads/SHA256SUMS)에 기록합니다. Actions 실행만으로 공개 다운로드가 교체되지는 않습니다.

## 4. 기존 휴대전화에서 전환

1. 새 APK를 먼저 준비하세요. 각 기기에서 기존 달력 앱을 인터넷에 연결하고 하단 상태 줄을 눌러 동기화합니다. 미전송·충돌을 해결한 뒤 웹 달력에 **동일 계정**으로 로그인해 마지막으로 추가하거나 수정한 일정까지 보이는지 확인합니다. 미전송 일정은 앱 삭제 시 함께 지워지므로 동기화가 안 되면 기존 앱을 유지하세요.
2. 기존 앱의 위젯·휴대전화 캘린더 연동·SMS 자동 등록 설정을 확인해 둡니다. 기존 공개판(v2.7.0까지)에서 전용 키 서명판으로 바꿀 때는 기존 **달력** 앱을 한 번 삭제한 뒤 새 APK를 설치합니다. 삼성 기본 캘린더는 그대로 두세요.
3. 같은 서버와 계정으로 로그인해 동기화한 뒤 필요한 권한, 위젯과 연동 설정을 다시 적용합니다. 이후에는 같은 전용 키로 서명한 새 버전을 기존 앱 위에 설치할 수 있습니다.

## PC에서 직접 빌드하는 경우

GitHub Actions를 쓰면 Android SDK를 PC에 설치할 필요가 없습니다. 로컬에서 빌드하려면 JDK 17과 Android SDK 35를 준비하고 저장소의 `android` 폴더에서 아래 명령을 실행합니다. 비밀번호는 현재 프로세스에만 전달합니다.

```powershell
$env:FAMICAL_KEYSTORE_PATH = Join-Path $env:USERPROFILE 'FamicalSigning\famical-release.p12'
$secret = Read-Host "서명 키 비밀번호" -AsSecureString
try {
    $env:FAMICAL_KEYSTORE_PASSWORD = [System.Net.NetworkCredential]::new('', $secret).Password
    .\gradlew.bat --no-daemon --no-configuration-cache :app:assembleRelease
} finally {
    Remove-Item Env:FAMICAL_KEYSTORE_PASSWORD -ErrorAction SilentlyContinue
    $secret.Dispose()
}
```

결과 파일은 `android/app/build/outputs/apk/release/app-release.apk`입니다. 개발용 `assembleDebug`와 `testDebugUnitTest`는 전용 키 없이 실행할 수 있습니다.
