# AXM-LANG v0.5.1-beta Windows Universal Installer (x86_64 / arm64)
# Usage:
#   irm https://raw.githubusercontent.com/hackoilll000/AXM-LANG/main/install.ps1 | iex
param(
  [string]$Version = $(if ($env:AXM_VERSION) { $env:AXM_VERSION } else { "v0.5.1-beta" }),
  [string]$Prefix = $(if ($env:AXM_INSTALL_DIR) { $env:AXM_INSTALL_DIR } else { "$env:LOCALAPPDATA\axm\bin" }),
  [switch]$DryRun,
  [switch]$LocalOnly
)

$ErrorActionPreference = "Stop"
$Repo = "hackoilll000/AXM-LANG"
$RawArch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
$Arch = switch ($RawArch) {
  "x64"   { "x86_64" }
  "arm64" { "arm64" }
  default { throw "Unsupported Windows architecture: $RawArch" }
}
$Asset = "axm-$Version-windows-$Arch.zip"
$BaseUrl = "https://github.com/$Repo/releases/download/$Version"
$AssetUrl = "$BaseUrl/$Asset"
$SumsUrl = "$BaseUrl/SHA256SUMS.txt"

Write-Host "AXM-LANG Installer $Version"
Write-Host "  Detected : windows/$Arch"
Write-Host "  Asset    : $Asset"
Write-Host "  URL      : $AssetUrl"
Write-Host "  Prefix   : $Prefix"

if ($DryRun) {
  Write-Host "Dry-run complete (no files downloaded or modified)."
  exit 0
}

function Install-FromDir([string]$SrcDir) {
  New-Item -ItemType Directory -Force -Path $Prefix | Out-Null
  Copy-Item (Join-Path $SrcDir "axmc.exe") "$Prefix\axmc.exe.tmp" -Force
  Move-Item "$Prefix\axmc.exe.tmp" "$Prefix\axmc.exe" -Force
  Copy-Item "$Prefix\axmc.exe" "$Prefix\axm.exe" -Force
  Set-Content -Path "$Prefix\axm-lsp.cmd" -Value "@echo off`r`n`"%~dp0axmc.exe`" lsp %*" -Encoding Ascii
  Write-Host "Installed axmc.exe, axm.exe, and axm-lsp.cmd into $Prefix"
}

if ($LocalOnly) {
  if (-not (Test-Path "release\axmc.exe")) {
    throw "release\axmc.exe not found for -LocalOnly install."
  }
  Install-FromDir "release"
  exit 0
}

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("axm-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null
try {
  $ZipPath = Join-Path $TmpDir $Asset
  $SumsPath = Join-Path $TmpDir "SHA256SUMS.txt"
  Invoke-WebRequest -Uri $AssetUrl -OutFile $ZipPath -UseBasicParsing
  Invoke-WebRequest -Uri $SumsUrl -OutFile $SumsPath -UseBasicParsing
  $ExpectedLine = Get-Content $SumsPath | Where-Object { $_ -match "\s$([regex]::Escape($Asset))$" } | Select-Object -First 1
  if (-not $ExpectedLine) {
    throw "Checksum entry for $Asset not found in SHA256SUMS.txt"
  }
  $Expected = ($ExpectedLine -split "\s+")[0].ToUpperInvariant()
  $Actual = (Get-FileHash -Algorithm SHA256 -Path $ZipPath).Hash.ToUpperInvariant()
  if ($Actual -ne $Expected) {
    throw "SHA-256 mismatch for $Asset (expected $Expected, got $Actual)"
  }
  $PkgDir = Join-Path $TmpDir "pkg"
  Expand-Archive -Path $ZipPath -DestinationPath $PkgDir -Force
  Install-FromDir $PkgDir
} catch {
  if (Test-Path "release\axmc.exe") {
    Write-Warning "GitHub Release download failed ($($_.Exception.Message)); falling back to local release\axmc.exe."
    Install-FromDir "release"
  } else {
    throw "Failed to install AXM-LANG $Version from $AssetUrl : $($_.Exception.Message)"
  }
} finally {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $TmpDir
}
