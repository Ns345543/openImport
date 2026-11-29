<#
.SYNOPSIS
  Enables Adobe CEP PlayerDebugMode for self-signed/local extensions on Windows.
#>
$ErrorActionPreference = "Stop"

$csxsVersions = @("9", "10", "11", "12", "13", "14", "15", "16")
foreach ($ver in $csxsVersions) {
  $keyPath = "HKCU:\Software\Adobe\CSXS.$ver"
  if (-not (Test-Path $keyPath)) {
    New-Item -Path $keyPath -Force | Out-Null
  }
  New-ItemProperty -Path $keyPath -Name "PlayerDebugMode" -Value "1" -PropertyType String -Force | Out-Null
}

Write-Host "Enabled PlayerDebugMode=1 for CSXS.9 through CSXS.16 under HKCU:\Software\Adobe." -ForegroundColor Green
