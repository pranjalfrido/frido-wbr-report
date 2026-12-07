# Builds the WBR (cut-off = now, IST) and emails it. Used by Windows Task Scheduler.
# Usage: powershell -ExecutionPolicy Bypass -File scheduling\run_weekly.ps1 [-DryRun]
param([switch]$DryRun)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
New-Item -ItemType Directory -Force (Join-Path $root 'reports') | Out-Null
$log = Join-Path $root ("reports\run_" + (Get-Date -Format 'yyyy-MM-dd_HHmm') + '.log')

# Load .env into this process
Get-Content (Join-Path $root '.env') | ForEach-Object {
  if ($_ -match '^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$') { Set-Item -Path "env:$($Matches[1])" -Value $Matches[2].Trim() }
}
$istNow = [System.TimeZoneInfo]::ConvertTimeBySystemTimeZoneId((Get-Date), 'India Standard Time')
$cutoff = $istNow.ToString('yyyy-MM-dd HH:mm:ss')
$stamp = $istNow.ToString('yyyy-MM-dd')

"Cut-off $cutoff" | Tee-Object -FilePath $log
& node scripts/wbr/build.mjs --fixes --cutoff $cutoff 2>&1 | Tee-Object -FilePath $log -Append
if ($LASTEXITCODE -ne 0) { throw "build failed, see $log" }

# build.mjs saves the workbook in the folder root; move it to reports/
Get-ChildItem $root -Filter "WBR_*_asof_$stamp.xlsx" | Move-Item -Destination (Join-Path $root 'reports') -Force

$sendArgs = @('scripts/send_email.mjs')
if ($DryRun) { $sendArgs += '--dry-run' }
& node @sendArgs 2>&1 | Tee-Object -FilePath $log -Append
if ($LASTEXITCODE -ne 0) { throw "email step failed (exit $LASTEXITCODE), see $log" }
