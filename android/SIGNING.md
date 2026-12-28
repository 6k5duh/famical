# Android 릴리스 자동 서명 설정 (GitHub Actions + GitHub Secrets)

GitHub Actions에서 매번 새 임시 디버그 키로 서명하면 휴대폰에서 업데이트할 때 서명 불일치로 기존 앱을 삭제해야 합니다. 전용 서명 키(Keystore)를 GitHub Secrets에 한 번만 등록해 두면 이후 모든 `main` 푸시·릴리스 APK가 동일한 키로 자동 서명되어 **기존 앱 위에 바로 덮어쓰기 업데이트**가 가능합니다.

## 1. 서명 키 생성 (최초 1회, 본인 PC에서 실행)

이미 사용 중인 키스토어(`.jks` 또는 `.p12`)가 있다면 이 단계를 건너뛰고 2단계로 가세요.

### Windows (PowerShell)

```powershell
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\FamicalSigning" | Out-Null
keytool -genkeypair -v `
  -keystore "$env:USERPROFILE\FamicalSigning\famical-release.p12" `
  -storetype PKCS12 `
  -alias famical-release `
  -keyalg RSA -keysize 2048 -validity 10000 `
  -dname "CN=Famical, OU=Family, O=Famical, C=KR"
```

### macOS / Linux

```sh
mkdir -p "$HOME/FamicalSigning"
keytool -genkeypair -v \
  -keystore "$HOME/FamicalSigning/famical-release.p12" \
  -storetype PKCS12 \
  -alias famical-release \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -dname "CN=Famical, OU=Family, O=Famical, C=KR"
```

> **중요**: 생성된 `.p12` 파일과 비밀번호는 Git에 올리지 말고 안전한 별도 공간(클라우드 개인 금고·USB·비밀번호 관리자 등)에 반드시 백업해 두세요.

## 2. GitHub Secrets 등록

저장소 **Settings → Secrets and variables → Actions → New repository secret**에서 아래 시크릿을 등록합니다.

| Secret 이름 | 필수 여부 | 설명 |
| --- | --- | --- |
| `ANDROID_KEYSTORE_BASE64` | **필수** | 키스토어 파일을 Base64로 인코딩한 문자열 |
| `ANDROID_KEYSTORE_PASSWORD` | **필수** | 키스토어 비밀번호 |
| `ANDROID_KEY_ALIAS` | 선택 | 키 별칭 (비워 두면 키스토어의 첫 `PrivateKeyEntry`를 자동 감지, 기본 `famical-release`) |
| `ANDROID_KEY_PASSWORD` | 선택 | 키 비밀번호 (비워 두면 `ANDROID_KEYSTORE_PASSWORD` 사용) |

### 방법 A: `gh` CLI로 한 번에 등록 (PowerShell)

```powershell
$keyFile = "$env:USERPROFILE\FamicalSigning\famical-release.p12"
[Convert]::ToBase64String([IO.File]::ReadAllBytes($keyFile)) | gh secret set ANDROID_KEYSTORE_BASE64 --repo 6k5duh/famical
gh secret set ANDROID_KEYSTORE_PASSWORD --repo 6k5duh/famical
gh secret set ANDROID_KEY_ALIAS --body "famical-release" --repo 6k5duh/famical
```

### 방법 B: Base64 문자열만 복사해서 GitHub 웹에 붙여넣기 (PowerShell)

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$env:USERPROFILE\FamicalSigning\famical-release.p12")) | Set-Clipboard
```

클립보드에 복사된 값을 GitHub의 `ANDROID_KEYSTORE_BASE64`에 붙여넣으세요.

## 3. 자동 서명 빌드 실행 및 확인

1. GitHub Secrets 등록 후 `main`에 새 커밋을 푸시하거나, **Actions → Release NAS ZIP, Android APK, and Windows App → Run workflow**를 실행합니다.
2. `build-android` 로그에서 `Verified release APK certificate SHA-256: ...` 메시지가 출력되고, Release 노트에 **`전용 릴리스 키 서명`**으로 표시되면 완료입니다.
3. 기존 디버그 서명 APK에서 전용 서명 APK로 처음 전환할 때만 휴대폰에서 기존 **달력** 앱을 한 번 삭제한 뒤 새 APK를 설치하세요. (일정 데이터는 NAS 서버에 안전하게 보관되어 있으므로 로그인하면 즉시 복구됩니다.) 이후 버전부터는 삭제 없이 바로 업데이트 설치됩니다.
