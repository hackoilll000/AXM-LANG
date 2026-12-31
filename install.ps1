# AXM-LANG 0.5.0-beta Windows x64 Installer
$ErrorActionPreference = "Stop"
$Prefix = if ($env:AXM_INSTALL_DIR) { $env:AXM_INSTALL_DIR } else { "$env:LOCALAPPDATA\axm\bin" }
New-Item -ItemType Directory -Force -Path $Prefix | Out-Null
Write-Host "Installing AXM-LANG 0.5.0-beta to $Prefix"
if (Test-Path "release\axmc.exe") {
  Copy-Item "release\axmc.exe" "$Prefix\axmc.exe.tmp" -Force
  Move-Item "$Prefix\axmc.exe.tmp" "$Prefix\axmc.exe" -Force
  Copy-Item "$Prefix\axmc.exe" "$Prefix\axm.exe" -Force
  Write-Host "Installed axmc.exe and axm.exe"
} else {
  Write-Error "release\axmc.exe not found. Build with --target=win-x64 or download a release binary."
}
