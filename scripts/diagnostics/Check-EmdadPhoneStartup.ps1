<#
.SYNOPSIS
  EmdadPhone startup diagnostic (read-only by default).

.DESCRIPTION
  Collects the evidence needed to explain "the app does not open" on a client PC:
  OS build/edition, installed files, running processes, userData state, Windows
  Event Log + WER crash reports, Defender/SmartScreen traces, and a live launch test.

  Only the -KillProcesses / -Relaunch / -ResetGpuCache switches change anything,
  and -ResetGpuCache renames (never deletes) so it can be undone.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\Check-EmdadPhoneStartup.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\Check-EmdadPhoneStartup.ps1 -KillProcesses -Relaunch
#>
[CmdletBinding()]
param(
  [switch]$KillProcesses,
  [switch]$Relaunch,
  [switch]$ResetGpuCache,
  [string]$OutDir = ([Environment]::GetFolderPath('Desktop'))
)

$ErrorActionPreference = 'Continue'
$report = New-Object System.Collections.Generic.List[string]

function Add-Section {
  param([string]$Title)
  $script:report.Add('')
  $script:report.Add('==================== ' + $Title + ' ====================')
}

function Add-Line {
  param([string]$Text)
  $script:report.Add($Text)
  Write-Host $Text
}

function Write-Object {
  param($InputObject)
  $text = ($InputObject | Out-String).Trim()
  if ($text) { $text -split "`r?`n" | ForEach-Object { Add-Line $_ } }
}

Add-Line ('EmdadPhone startup report - ' + (Get-Date).ToString('s') + ' - ' + $env:USERNAME + '@' + $env:COMPUTERNAME)

# ---------------------------------------------------------------- OS
Add-Section 'OS'
$os = Get-CimInstance Win32_OperatingSystem
Write-Object ($os | Select-Object Caption, Version, BuildNumber, @{n = 'DisplayVersion'; e = { $_.DisplayVersion } }, InstallDate)
$winVer = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction SilentlyContinue
if ($winVer) {
  Add-Line ('EditionId=' + $winVer.EditionID + '  ProductName=' + $winVer.ProductName + '  ReleaseId=' + $winVer.ReleaseId + '  UBR=' + $winVer.UBR)
}
# Windows "N" editions ship without media features -> Electron can die at launch (mfplat.dll).
$mfplat = Join-Path $env:SystemRoot 'System32\mfplat.dll'
Add-Line ('mfplat.dll present (Media Feature Pack): ' + (Test-Path $mfplat))
Add-Line ('VC runtime present: ' + ((Get-ChildItem "$env:SystemRoot\System32\vcruntime140*.dll" -ErrorAction SilentlyContinue | Measure-Object).Count))

# ---------------------------------------------------------------- Install
Add-Section 'Installed app'
$candidates = @(
  (Join-Path $env:LOCALAPPDATA 'Programs\EmdadPhone'),
  (Join-Path $env:ProgramFiles 'EmdadPhone'),
  (Join-Path ${env:ProgramFiles(x86)} 'EmdadPhone')
) | Where-Object { $_ }
$installDir = $null
foreach ($dir in $candidates) {
  $exe = Join-Path $dir 'EmdadPhone.exe'
  if (Test-Path $exe) { $installDir = $dir; break }
  Add-Line ('not found: ' + $dir)
}
if (-not $installDir) {
  Add-Line 'RESULT: EmdadPhone.exe is NOT installed for this user - the update did not land. Re-run the setup exe from GitHub Releases.'
}
else {
  $exe = Join-Path $installDir 'EmdadPhone.exe'
  $fi = Get-Item $exe
  Add-Line ('Install dir : ' + $installDir)
  Add-Line ('Exe version : ' + $fi.VersionInfo.ProductVersion + ' / ' + $fi.VersionInfo.FileVersion)
  Add-Line ('Exe size    : ' + $fi.Length + ' bytes, written ' + $fi.LastWriteTime)
  Add-Line ('Exe count   : ' + (Get-ChildItem $installDir -File | Measure-Object).Count + ' files in root')
  foreach ($required in @('ffmpeg.dll', 'icudtl.dat', 'resources.pak', 'v8_context_snapshot.bin', 'libEGL.dll', 'd3dcompiler_47.dll')) {
    $p = Join-Path $installDir $required
    Add-Line ('  ' + $required + ' : ' + $(if (Test-Path $p) { 'ok' } else { 'MISSING - broken install' }))
  }
  $asar = Join-Path $installDir 'resources\app.asar'
  if (Test-Path $asar) {
    $ai = Get-Item $asar
    Add-Line ('app.asar    : ' + $ai.Length + ' bytes, written ' + $ai.LastWriteTime)
  }
  else { Add-Line 'app.asar    : MISSING - broken install' }

  # Mark-of-the-Web / SmartScreen can silently block a downloaded installer.
  $motw = Get-Content $exe -Stream Zone.Identifier -ErrorAction SilentlyContinue
  Add-Line ('Zone.Identifier on exe: ' + $(if ($motw) { 'present (downloaded, SmartScreen may block)' } else { 'none' }))

  if ($KillProcesses) {
    Add-Section 'Killing stale processes'
    Get-Process -Name 'EmdadPhone', 'VoxPhone', 'voxphone' -ErrorAction SilentlyContinue | ForEach-Object {
      Add-Line ('stopping PID ' + $_.Id + ' (' + $_.ProcessName + ')')
      Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 800
  }

  if ($ResetGpuCache) {
    Add-Section 'Resetting GPU cache (rename, reversible)'
    $gpu = Join-Path $env:APPDATA 'emdadphone\GPUCache'
    if (Test-Path $gpu) {
      $bak = $gpu + '.bak-' + (Get-Date).ToString('yyyyMMdd-HHmmss')
      Rename-Item $gpu $bak -ErrorAction SilentlyContinue
      Add-Line ('moved ' + $gpu + ' -> ' + $bak)
    }
    else { Add-Line 'no GPUCache folder' }
  }

  # ---------------------------------------------------------------- Processes
  Add-Section 'Running processes'
  # Task Manager shows the exe FileDescription ("EmdadPhone", older builds showed
  # "Modern SIP Softphone"), and pre-rename builds shipped as VoxPhone.exe. A
  # legacy-named binary that is still alive holds the same single-instance lock as
  # long as it uses the same %APPDATA% folder, which is the classic "nothing happens".
  $procs = Get-Process -Name 'EmdadPhone', 'VoxPhone', 'voxphone' -ErrorAction SilentlyContinue
  $wmi = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^(EmdadPhone|VoxPhone|voxphone)\.exe$' }
  if (-not $procs -and -not $wmi) {
    Add-Line 'none (a stuck background instance would block startup via the single-instance lock)'
  }
  if ($procs) {
    Write-Object ($procs | Select-Object Id, StartTime, Responding, @{n = 'MainWindowTitle'; e = { $_.MainWindowTitle } }, WorkingSet)
  }
  if ($wmi) {
    Add-Line 'processes by WMI (name / path / version):'
    foreach ($p in $wmi) {
      $ver = ''
      try { $ver = (Get-Item $p.ExecutablePath -ErrorAction Stop).VersionInfo.ProductVersion } catch { $ver = '?' }
      Add-Line ('  pid ' + $p.ProcessId + '  ' + $p.Name + '  v' + $ver + '  ' + $p.ExecutablePath)
      if ($p.Name -notmatch '^EmdadPhone') {
        Add-Line ('    !! legacy binary name still running - kill it, it can block the current app')
      }
    }
  }

  # ---------------------------------------------------------------- userData
  Add-Section 'User data (%APPDATA%\emdadphone)'
  $ud = Join-Path $env:APPDATA 'emdadphone'
  if (Test-Path $ud) {
    Write-Object (Get-ChildItem $ud | Select-Object Name, Length, LastWriteTime)
    # voxphone-settings.enc is the store every released build uses; a second
    # *-settings.enc next to it means the settings got forked between versions.
    $enc = Join-Path $ud 'voxphone-settings.enc'
    $encOther = Join-Path $ud 'emdadphone-settings.enc'
    if (Test-Path $enc) { Add-Line ('settings blob: ' + (Get-Item $enc).Length + ' bytes') }
    else { Add-Line 'settings blob: missing (first run or wiped)'
      if (Test-Path $encOther) { Add-Line ('  !! only ' + (Get-Item $encOther).Name + ' present - wrong store for this build') }
    }
    if ((Test-Path $enc) -and (Test-Path $encOther)) {
      Add-Line ('  !! two settings blobs present - newer edits may be in the other file: ' + (Get-Item $encOther).LastWriteTime)
    }
    $plainLegacy = Join-Path $ud 'voxphone-settings.json'
    if (Test-Path $plainLegacy) { Add-Line ('plaintext settings still present: ' + (Get-Item $plainLegacy).Length + ' bytes') }
    $logDir = Join-Path $ud 'logs'
    if (Test-Path $logDir) {
      Add-Line 'latest log files (app logs are encrypted on disk):'
      Write-Object (Get-ChildItem $logDir -File | Sort-Object LastWriteTime -Descending | Select-Object -First 5 Name, Length, LastWriteTime)
    }
    $crash = Join-Path $ud 'Crashpad'
    Add-Line ('Crashpad folder: ' + $(if (Test-Path $crash) { 'present - Electron crashed' } else { 'none' }))
    if (Test-Path $crash) {
      Write-Object (Get-ChildItem $crash -Recurse -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 5 FullName, LastWriteTime)
    }
    # Electron's own log when launched with --enable-logging
    $elog = Join-Path $ud 'logs\emdadphone.log'
    if (Test-Path $elog) {
      Add-Line ('--- tail of ' + $elog + ' ---')
      Get-Content $elog -Tail 40 -Encoding UTF8 | ForEach-Object { Add-Line $_ }
    }
  }
  else { Add-Line $ud + ' does not exist' }

  # ---------------------------------------------------------------- Event log / WER
  Add-Section 'Windows Event Log (last 3 days, Application + WER)'
  $since = (Get-Date).AddDays(-3)
  try {
    $ev = Get-WinEvent -FilterHashtable @{ LogName = 'Application'; StartTime = $since } -ErrorAction Stop |
      Where-Object { $_.Message -match 'EmdadPhone|emdadphone' } |
      Select-Object -First 12 TimeCreated, Id, LevelDisplayName, ProviderName, @{n = 'Msg'; e = { ($_.Message -replace '\s+', ' ') }}
    if ($ev) { Write-Object $ev } else { Add-Line 'no Application-log entries mentioning EmdadPhone' }
  }
  catch { Add-Line ('event log unreadable (needs admin?): ' + $_.Exception.Message) }

  Add-Section 'Windows Error Reporting / AppCRASH'
  $crash = Get-ChildItem "$env:LOCALAPPDATA\CrashDumps" -Filter 'EmdadPhone*' -ErrorAction SilentlyContinue
  if ($crash) { Write-Object ($crash | Select-Object Name, Length, LastWriteTime) } else { Add-Line 'no local crash dumps' }

  # ---------------------------------------------------------------- Defender
  Add-Section 'Defender / SmartScreen traces'
  try {
    $mp = Get-MpThreatDetection -ErrorAction Stop | Where-Object { $_.Resources -match 'EmdadPhone' } | Select-Object -First 5
    if ($mp) { Write-Object $mp } else { Add-Line 'no Defender threat detections for EmdadPhone' }
  }
  catch { Add-Line 'Defender info unavailable (module missing or needs admin)' }
  $smartscreen = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer' -Name SmartScreenEnabled -ErrorAction SilentlyContinue
  if ($smartscreen) { Add-Line ('SmartScreenEnabled (machine): ' + $smartscreen.SmartScreenEnabled) }

  # ---------------------------------------------------------------- Live launch test
  if ($Relaunch) {
    Add-Section 'Live launch test'
    $before = (Get-Process -Name 'EmdadPhone' -ErrorAction SilentlyContinue | Measure-Object).Count
    $p = Start-Process -FilePath $exe -PassThru
    Add-Line ('started PID ' + $p.Id + ' - waiting 12 s')
    Start-Sleep -Seconds 12
    $after = Get-Process -Name 'EmdadPhone' -ErrorAction SilentlyContinue
    Add-Line ('process count before=' + $before + ' after=' + (($after | Measure-Object).Count))
    if ($after) {
      $win = $after | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
      if ($win) { Add-Line ('window visible: "' + $win.MainWindowTitle + '" (PID ' + $win.Id + ')') }
      else { Add-Line 'RESULT: process(es) alive but NO window -> startup stalls after process creation (look at logs/GPU/tray)' }
    $alive = $after | Where-Object { $_.Id -eq $p.Id } | Select-Object -First 1
    if (-not $alive -and $p.HasExited) { Add-Line ('launched PID exited, ExitCode=' + $p.ExitCode) }
    }
    else { Add-Line 'RESULT: process died immediately -> install or runtime problem (Event Log section above is the answer)' }
  }
}

# ---------------------------------------------------------------- Output
Add-Section 'What to look at'
Add-Line '1. "EmdadPhone.exe is NOT installed"  -> update never completed: run emdadphone-<ver>-setup.exe as the user, not as admin.'
Add-Line '2. "processes alive but NO window"     -> zombie instance holds the single-instance lock: -KillProcesses -Relaunch (also kills a leftover VoxPhone.exe).'
Add-Line '3. "mfplat.dll present: False"         -> Windows N edition: install the Media Feature Pack (Settings -> Optional features).'
Add-Line '4. "app.asar / dll MISSING"            -> half-written install or AV quarantine: reinstall the setup exe.'
Add-Line '5. Event Log "Application Error / 1000" -> module name in that record says whether it is a native crash (ffmpeg, d3dcompiler, nvidia).'

$file = Join-Path $OutDir ('emdadphone-startup-' + (Get-Date).ToString('yyyyMMdd-HHmmss') + '.txt')
$report | Set-Content -Path $file -Encoding UTF8
Write-Host ''
Write-Host ('Report written to: ' + $file) -ForegroundColor Green
