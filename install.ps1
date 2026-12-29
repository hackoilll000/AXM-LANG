# AXM-LANG 1-line installer for Windows (x64)
# Usage: irm https://raw.githubusercontent.com/hackoilll000/AXM-LANG/main/install.ps1 | iex
$ErrorActionPreference = "Stop"

$Repo = "hackoilll000/AXM-LANG"
$Version = if ($env:AXM_VERSION) { $env:AXM_VERSION } else { "latest" }
$InstallDir = if ($env:AXM_INSTALL_DIR) { $env:AXM_INSTALL_DIR } else { Join-Path $env:USERPROFILE ".axm\bin" }
$Asset = "axm-windows-x64.zip"

if ($Version -eq "latest") {
  $BaseUrl = "https://github.com/$Repo/releases/latest/download"
} else {
  $BaseUrl = "https://github.com/$Repo/releases/download/$Version"
}

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("axm-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null

try {
  $ArchivePath = Join-Path $TmpDir $Asset
  $SumsPath = Join-Path $TmpDir "SHA256SUMS.txt"

  Write-Host "[axm-install] Downloading $BaseUrl/$Asset ..."
  Invoke-WebRequest -Uri "$BaseUrl/$Asset" -OutFile $ArchivePath -UseBasicParsing
  Write-Host "[axm-install] Downloading $BaseUrl/SHA256SUMS.txt ..."
  Invoke-WebRequest -Uri "$BaseUrl/SHA256SUMS.txt" -OutFile $SumsPath -UseBasicParsing

  $ExpectedLine = Get-Content $SumsPath | Where-Object { $_ -match "\s+\*?$([regex]::Escape($Asset))$" } | Select-Object -First 1
  if (-not $ExpectedLine) {
    throw "Could not find checksum entry for $Asset in SHA256SUMS.txt"
  }
  $ExpectedHash = ($ExpectedLine -split '\s+')[0].ToLowerInvariant()
  $ActualHash = (Get-FileHash -Path $ArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()

  if ($ActualHash -ne $ExpectedHash) {
    throw "SHA-256 mismatch for $Asset (expected $ExpectedHash, got $ActualHash)"
  }
  Write-Host "[axm-install] SHA-256 verified: $ActualHash"

  $ExtractDir = Join-Path $TmpDir "extract"
  Expand-Archive -Path $ArchivePath -DestinationPath $ExtractDir -Force

  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  $BinSrc = Get-ChildItem -Path $ExtractDir -Filter "axm.exe" -Recurse | Select-Object -First 1
  if (-not $BinSrc) {
    $BinSrc = Get-ChildItem -Path $ExtractDir -Filter "axmc.exe" -Recurse | Select-Object -First 1
  }
  if (-not $BinSrc) {
    throw "Archive did not contain axm.exe or axmc.exe"
  }

  Copy-Item -Path $BinSrc.FullName -Destination (Join-Path $InstallDir "axm.exe") -Force
  foreach ($tool in @("axmgrep.exe", "axmjq.exe")) {
    $toolSrc = Get-ChildItem -Path $ExtractDir -Filter $tool -Recurse | Select-Object -First 1
    if ($toolSrc) {
      Copy-Item -Path $toolSrc.FullName -Destination (Join-Path $InstallDir $tool) -Force
    }
  }

  # Persist to user PATH if missing
  $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
  if (-not $UserPath) { $UserPath = "" }
  $PathEntries = $UserPath -split ';' | Where-Object { $_ -ne "" }
  if ($PathEntries -notcontains $InstallDir) {
    $NewPath = if ($UserPath) { "$UserPath;$InstallDir" } else { $InstallDir }
    [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
    Write-Host "[axm-install] Added $InstallDir to your user PATH. Restart your terminal to use 'axm'."
  } else {
    Write-Host "[axm-install] $InstallDir is already in your PATH."
  }

  Write-Host "[axm-install] Installed AXM-LANG to $InstallDir\axm.exe"
} catch {
  Write-Error "[axm-install] Prebuilt release unavailable or verification failed: $($_.Exception.Message). You can build from source with MSYS2/WSL via 'bash scripts/bootstrap.sh'."
  exit 1
} finally {
  Remove-Item -Path $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
