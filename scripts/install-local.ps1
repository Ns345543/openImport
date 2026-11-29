<#
.SYNOPSIS
  Installs the openImport CEP extension directly into the current user's
  Adobe CEP extensions directory for immediate testing in Premiere Pro.
#>
param(
  [switch]$SkipDebugMode
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$sourceDir = Join-Path $repoRoot "extension"
$targetRoot = Join-Path $env:APPDATA "Adobe\CEP\extensions"
$targetDir = Join-Path $targetRoot "com.openimport.sfx"

if (-not (Test-Path $sourceDir)) {
  throw "Extension folder not found at $sourceDir"
}

if (-not $SkipDebugMode) {
  & (Join-Path $PSScriptRoot "enable-debug-mode.ps1")
}

New-Item -ItemType Directory -Force -Path $targetRoot | Out-Null
if (Test-Path $targetDir) {
  Remove-Item -Path $targetDir -Recurse -Force
}

Copy-Item -Path $sourceDir -Destination $targetDir -Recurse -Force
Write-Host "Installed openImport to: $targetDir" -ForegroundColor Green
Write-Host "Restart Adobe Premiere Pro, then open Window > Extensions > openImport." -ForegroundColor Cyan
