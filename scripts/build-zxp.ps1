<#
.SYNOPSIS
  Packages and signs the openImport CEP extension into dist\openImport.zxp
  using Adobe's official ZXPSignCmd utility so it can be installed through
  any CEP/ZXP installer (ZXPInstaller, Anastasiy's Extension Manager, ExManCmd).
#>
param(
  [string]$CertPassword = "openimport-local-cert",
  [string]$TimestampUrl = ""
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$extensionDir = Join-Path $repoRoot "extension"
$toolsDir = Join-Path $repoRoot ".tools"
$distDir = Join-Path $repoRoot "dist"
$stagingDir = Join-Path $distDir "_staging"
$zxpPath = Join-Path $distDir "openImport.zxp"
$certPath = Join-Path $toolsDir "openimport-selfsigned.p12"
$zxpSignExe = Join-Path $toolsDir "ZXPSignCmd.exe"
$zxpSignUrl = "https://raw.githubusercontent.com/Adobe-CEP/CEP-Resources/master/ZXPSignCMD/4.1.103/win64/ZXPSignCmd.exe"

if (-not (Test-Path $extensionDir)) {
  throw "Missing extension directory: $extensionDir"
}

New-Item -ItemType Directory -Force -Path $toolsDir | Out-Null
New-Item -ItemType Directory -Force -Path $distDir | Out-Null

if (-not (Test-Path $zxpSignExe)) {
  Write-Host "Downloading Adobe ZXPSignCmd.exe..." -ForegroundColor Cyan
  curl.exe -fsSL $zxpSignUrl -o $zxpSignExe
  if (-not (Test-Path $zxpSignExe)) {
    throw "Failed to download ZXPSignCmd.exe from $zxpSignUrl"
  }
}

if (-not (Test-Path $certPath)) {
  Write-Host "Generating self-signed certificate for ZXP packaging..." -ForegroundColor Cyan
  & $zxpSignExe -selfSignedCert "US" "CA" "openImport" "openImport CEP" $CertPassword $certPath
  if ($LASTEXITCODE -ne 0) {
    throw "ZXPSignCmd failed to generate certificate (exit $LASTEXITCODE)."
  }
}

if (Test-Path $stagingDir) {
  Remove-Item -Path $stagingDir -Recurse -Force
}
Copy-Item -Path $extensionDir -Destination $stagingDir -Recurse -Force

# Remove any OS metadata or symlink artifacts before signing (per Adobe 2024 ZXP guidance)
Get-ChildItem -Path $stagingDir -Recurse -Force | Where-Object {
  $_.Name -in @(".DS_Store", "Thumbs.db", "desktop.ini", "__MACOSX")
} | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

$symlinks = Get-ChildItem -Path $stagingDir -Recurse -Force | Where-Object {
  $_.Attributes -band [System.IO.FileAttributes]::ReparsePoint
}
if ($symlinks) {
  throw "Symlinks detected inside extension staging directory. Remove symlinks before packaging."
}

if (Test-Path $zxpPath) {
  Remove-Item -Path $zxpPath -Force
}

Write-Host "Signing package into $zxpPath..." -ForegroundColor Cyan
if ($TimestampUrl) {
  & $zxpSignExe -sign $stagingDir $zxpPath $certPath $CertPassword -tsa $TimestampUrl
} else {
  & $zxpSignExe -sign $stagingDir $zxpPath $certPath $CertPassword
}
if ($LASTEXITCODE -ne 0) {
  throw "ZXPSignCmd -sign failed (exit $LASTEXITCODE)."
}

& $zxpSignExe -verify $zxpPath
if ($LASTEXITCODE -ne 0) {
  throw "ZXPSignCmd -verify failed (exit $LASTEXITCODE)."
}

Remove-Item -Path $stagingDir -Recurse -Force
Write-Host "Successfully built and verified: $zxpPath" -ForegroundColor Green
