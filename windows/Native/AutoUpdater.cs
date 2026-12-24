using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Famical.Windows
{
    internal sealed class UpdateManifest
    {
        public string version = "";
        public string url = "";
        public string sha256 = "";
    }

    internal enum UpdateStatus
    {
        UpToDate,
        ReadyToApply,
        Busy,
        Failed
    }

    internal sealed class UpdateResult
    {
        public readonly UpdateStatus Status;
        public readonly string RemoteVersion;
        public readonly string StagingDir;
        public readonly string Message;

        public UpdateResult(UpdateStatus status, string remoteVersion = "", string stagingDir = "", string message = "")
        {
            Status = status;
            RemoteVersion = remoteVersion;
            StagingDir = stagingDir;
            Message = message;
        }
    }

    internal sealed class AutoUpdater : IDisposable
    {
        private const string ManifestUrl = "https://github.com/6k5duh/famical/releases/latest/download/windows-update.json";
        private const string AllowedDownloadPrefix = "https://github.com/6k5duh/famical/releases/";

        private readonly string updatesRoot;
        private readonly HttpClient http;
        private int checking;

        internal static Version CurrentVersion
        {
            get
            {
                var v = typeof(Program).Assembly.GetName().Version ?? new Version(0, 0, 0);
                return new Version(v.Major, v.Minor, Math.Max(0, v.Build));
            }
        }

        internal static string CurrentVersionText => "v" + CurrentVersion.ToString(3);

        internal AutoUpdater(string dataDir)
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            updatesRoot = Path.Combine(dataDir, "updates");
            http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = true })
            {
                Timeout = TimeSpan.FromSeconds(45)
            };
            http.DefaultRequestHeaders.UserAgent.ParseAdd("Famical-Windows/" + CurrentVersion.ToString(3));
        }

        internal async Task<UpdateResult> CheckAndStageAsync()
        {
            if (Interlocked.CompareExchange(ref checking, 1, 0) != 0)
                return new UpdateResult(UpdateStatus.Busy, message: "이미 업데이트를 확인 중입니다.");

            try
            {
                string manifestJson;
                using (var response = await http.GetAsync(ManifestUrl + "?t=" + DateTimeOffset.UtcNow.ToUnixTimeSeconds()).ConfigureAwait(false))
                {
                    if (!response.IsSuccessStatusCode)
                        return new UpdateResult(UpdateStatus.Failed, message: $"업데이트 확인 실패 (HTTP {(int)response.StatusCode})");
                    manifestJson = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                }

                var manifest = Almanac.Json.Deserialize<UpdateManifest>(manifestJson);
                if (manifest == null || !TryParseVersion(manifest.version, out var remoteVersion))
                    return new UpdateResult(UpdateStatus.Failed, message: "업데이트 버전 정보를 읽을 수 없습니다.");

                if (remoteVersion <= CurrentVersion)
                    return new UpdateResult(UpdateStatus.UpToDate, remoteVersion.ToString(3), message: $"최신 버전({CurrentVersionText})을 사용 중입니다.");

                if (string.IsNullOrWhiteSpace(manifest.url) ||
                    !manifest.url.StartsWith(AllowedDownloadPrefix, StringComparison.OrdinalIgnoreCase))
                    return new UpdateResult(UpdateStatus.Failed, message: "허용되지 않은 업데이트 다운로드 주소입니다.");

                string expectedHash = (manifest.sha256 ?? "").Trim().ToLowerInvariant();
                if (!IsSha256Hex(expectedHash))
                    return new UpdateResult(UpdateStatus.Failed, message: "업데이트 무결성 해시가 올바르지 않습니다.");

                string exePath = typeof(Program).Assembly.Location;
                string targetDir = Path.GetDirectoryName(exePath);
                if (string.IsNullOrEmpty(targetDir) || !CanWriteDirectory(targetDir))
                    return new UpdateResult(UpdateStatus.Failed, remoteVersion.ToString(3), message: "앱 폴더에 쓰기 권한이 없어 자동 적용할 수 없습니다.");

                string versionDir = Path.Combine(updatesRoot, "v" + remoteVersion.ToString(3));
                string stagingDir = Path.Combine(versionDir, "staging");
                string zipPath = Path.Combine(versionDir, "update.zip");
                string zipTmpPath = zipPath + ".tmp";

                Directory.CreateDirectory(versionDir);
                bool cachedValid = File.Exists(zipPath) &&
                    string.Equals(ComputeSha256(zipPath), expectedHash, StringComparison.OrdinalIgnoreCase);

                if (!cachedValid)
                {
                    if (File.Exists(zipTmpPath))
                        File.Delete(zipTmpPath);

                    using (var response = await http.GetAsync(manifest.url, HttpCompletionOption.ResponseHeadersRead).ConfigureAwait(false))
                    {
                        if (!response.IsSuccessStatusCode)
                            return new UpdateResult(UpdateStatus.Failed, message: $"업데이트 다운로드 실패 (HTTP {(int)response.StatusCode})");
                        using (var input = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                        using (var output = new FileStream(zipTmpPath, FileMode.Create, FileAccess.Write, FileShare.None))
                        {
                            await input.CopyToAsync(output).ConfigureAwait(false);
                        }
                    }

                    string actualHash = ComputeSha256(zipTmpPath);
                    if (!string.Equals(actualHash, expectedHash, StringComparison.OrdinalIgnoreCase))
                    {
                        SafeDeleteFile(zipTmpPath);
                        return new UpdateResult(UpdateStatus.Failed, message: "다운로드한 업데이트 파일의 해시가 일치하지 않습니다.");
                    }

                    if (File.Exists(zipPath))
                        File.Delete(zipPath);
                    File.Move(zipTmpPath, zipPath);
                }

                if (Directory.Exists(stagingDir))
                    Directory.Delete(stagingDir, true);
                Directory.CreateDirectory(stagingDir);

                ExtractSafely(zipPath, stagingDir);
                string stagedExe = Path.Combine(stagingDir, "Famical.exe");
                if (!File.Exists(stagedExe) || new FileInfo(stagedExe).Length == 0)
                    return new UpdateResult(UpdateStatus.Failed, message: "업데이트 패키지에 Famical.exe가 없습니다.");

                return new UpdateResult(UpdateStatus.ReadyToApply, remoteVersion.ToString(3), stagingDir, $"새 버전 v{remoteVersion.ToString(3)} 준비 완료");
            }
            catch (Exception ex)
            {
                return new UpdateResult(UpdateStatus.Failed, message: "업데이트 확인 중 오류: " + ex.Message);
            }
            finally
            {
                Interlocked.Exchange(ref checking, 0);
            }
        }

        internal void LaunchApplyHelper(string stagingDir, bool relaunchInTray)
        {
            string exePath = typeof(Program).Assembly.Location;
            string targetDir = Path.GetDirectoryName(exePath);
            if (string.IsNullOrEmpty(targetDir))
                throw new InvalidOperationException("실행 파일 경로를 확인할 수 없습니다.");

            Directory.CreateDirectory(updatesRoot);
            string scriptPath = Path.Combine(updatesRoot, "apply-update.ps1");
            File.WriteAllText(scriptPath, ApplyScript, new UTF8Encoding(true));

            int pid = Process.GetCurrentProcess().Id;
            string relaunchArgs = relaunchInTray ? "--tray" : "";
            string args = string.Join(" ",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy", "Bypass",
                "-WindowStyle", "Hidden",
                "-File", QuoteArg(scriptPath),
                "-ParentPid", pid.ToString(),
                "-StagingDir", QuoteArg(stagingDir.TrimEnd('\\')),
                "-TargetDir", QuoteArg(targetDir.TrimEnd('\\')),
                "-ExeName", QuoteArg("Famical.exe"),
                "-RelaunchArgs", QuoteArg(relaunchArgs));

            Process.Start(new ProcessStartInfo
            {
                FileName = "powershell.exe",
                Arguments = args,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            });
        }

        private static string QuoteArg(string value) => "\"" + (value ?? "").Replace("\"", "\\\"") + "\"";

        private static bool TryParseVersion(string raw, out Version parsed)
        {
            parsed = null;
            if (string.IsNullOrWhiteSpace(raw))
                return false;
            string trimmed = raw.Trim();
            if (trimmed.StartsWith("v", StringComparison.OrdinalIgnoreCase))
                trimmed = trimmed.Substring(1);
            if (!Version.TryParse(trimmed, out var v))
                return false;
            parsed = new Version(v.Major, v.Minor, Math.Max(0, v.Build));
            return true;
        }

        private static bool IsSha256Hex(string value)
        {
            if (value == null || value.Length != 64)
                return false;
            foreach (char c in value)
            {
                bool hex = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
                if (!hex) return false;
            }
            return true;
        }

        private static string ComputeSha256(string filePath)
        {
            using (var sha = SHA256.Create())
            using (var stream = File.OpenRead(filePath))
            {
                return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
            }
        }

        private static bool CanWriteDirectory(string directory)
        {
            string probe = Path.Combine(directory, ".famical-write-test-" + Guid.NewGuid().ToString("N"));
            try
            {
                File.WriteAllText(probe, "ok");
                File.Delete(probe);
                return true;
            }
            catch
            {
                SafeDeleteFile(probe);
                return false;
            }
        }

        private static void SafeDeleteFile(string path)
        {
            try { if (File.Exists(path)) File.Delete(path); } catch { }
        }

        private static void ExtractSafely(string zipPath, string destinationDir)
        {
            string fullRoot = Path.GetFullPath(destinationDir);
            if (!fullRoot.EndsWith(Path.DirectorySeparatorChar.ToString(), StringComparison.Ordinal))
                fullRoot += Path.DirectorySeparatorChar;

            using (var archive = ZipFile.OpenRead(zipPath))
            {
                foreach (var entry in archive.Entries)
                {
                    if (string.IsNullOrEmpty(entry.Name))
                        continue;
                    string destPath = Path.GetFullPath(Path.Combine(fullRoot, entry.FullName));
                    if (!destPath.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("잘못된 압축 경로가 포함되어 있습니다.");
                    string parent = Path.GetDirectoryName(destPath);
                    if (!string.IsNullOrEmpty(parent))
                        Directory.CreateDirectory(parent);
                    entry.ExtractToFile(destPath, true);
                }
            }
        }

        private const string ApplyScript = @"param(
  [int]$ParentPid,
  [string]$StagingDir,
  [string]$TargetDir,
  [string]$ExeName,
  [string]$RelaunchArgs
)
$ErrorActionPreference = 'Stop'
try {
  Wait-Process -Id $ParentPid -Timeout 25 -ErrorAction SilentlyContinue
} catch {}
Start-Sleep -Milliseconds 350

$targetExe = Join-Path $TargetDir $ExeName
$versionRoot = [System.IO.Path]::GetDirectoryName($StagingDir)
$backupDir = Join-Path $versionRoot 'backup'
if (Test-Path -LiteralPath $backupDir) {
  Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue
}
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null

$stagedFiles = Get-ChildItem -LiteralPath $StagingDir -File
$applied = $false
for ($attempt = 0; $attempt -lt 25; $attempt++) {
  try {
    foreach ($f in $stagedFiles) {
      $dest = Join-Path $TargetDir $f.Name
      if (Test-Path -LiteralPath $dest) {
        Copy-Item -LiteralPath $dest -Destination (Join-Path $backupDir $f.Name) -Force
      }
    }
    foreach ($f in $stagedFiles) {
      $dest = Join-Path $TargetDir $f.Name
      Copy-Item -LiteralPath $f.FullName -Destination $dest -Force
    }
    $applied = $true
    break
  } catch {
    Start-Sleep -Milliseconds 400
  }
}

if (-not $applied) {
  Get-ChildItem -LiteralPath $backupDir -File -ErrorAction SilentlyContinue | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $TargetDir $_.Name) -Force -ErrorAction SilentlyContinue
  }
}

if (Test-Path -LiteralPath $targetExe) {
  if ([string]::IsNullOrWhiteSpace($RelaunchArgs)) {
    Start-Process -FilePath $targetExe -WorkingDirectory $TargetDir
  } else {
    Start-Process -FilePath $targetExe -ArgumentList $RelaunchArgs -WorkingDirectory $TargetDir
  }
}

try {
  if (Test-Path -LiteralPath $versionRoot) {
    Remove-Item -LiteralPath $versionRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
} catch {}
";

        public void Dispose() => http.Dispose();
    }
}
