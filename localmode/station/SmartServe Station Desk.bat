@echo off
rem  Smart Serve - Station Desk (Windows), for the laptops of Station 2, 3 and 4. Nothing to install except Google Chrome.
rem  First time: it asks which printer is the KOT printer, and whether a second USB printer is connected.
rem  After that a double-click opens the same windows again. KOTs print without a print dialog.
title Smart Serve - Station Desk
set "SS_SELF=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText($env:SS_SELF); Invoke-Expression $t.Substring($t.LastIndexOf('#PS-START'))"
if errorlevel 1 pause
exit /b
#PS-START
$ErrorActionPreference = 'Stop'
$base = Join-Path $env:LOCALAPPDATA 'SmartServe'
$file = Join-Path $base 'station-desk.json'
$cfg = $null
if (Test-Path -LiteralPath $file) { try { $cfg = [IO.File]::ReadAllText($file) | ConvertFrom-Json } catch { $cfg = $null } }
$server = 'http://192.168.10.100:8080'
if ($cfg -and $cfg.server) { $server = $cfg.server }

function Get-Browser {
  foreach ($r in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
    if ($r) { $p = Join-Path $r 'Google\Chrome\Application\chrome.exe'; if (Test-Path -LiteralPath $p) { return $p } } }
  foreach ($r in @(${env:ProgramFiles(x86)}, $env:ProgramFiles)) {
    if ($r) { $p = Join-Path $r 'Microsoft\Edge\Application\msedge.exe'; if (Test-Path -LiteralPath $p) { return $p } } }
  return $null
}
function Get-KotPrinters { @(Get-CimInstance Win32_Printer | Where-Object { $_.Name -notmatch '\b(PDF|XPS|OneNote|Fax|AnyDesk|TeamViewer|Webex)\b' } | Sort-Object Name) }
function Test-Server($u) { try { $null = Invoke-WebRequest -Uri ($u + '/supervisor') -UseBasicParsing -TimeoutSec 4; return $true } catch { return $false } }
function Get-Folder($kind, $printer) { Join-Path $base ($kind + ' ' + (($printer -replace '[^\w .()-]+', '_').Trim())) }

# One browser profile per printer. A new profile is started with its printer already chosen.
function Open-Window($path, $dir, $printer, $size) {
  $pref = Join-Path (Join-Path $dir 'Default') 'Preferences'
  if (-not (Test-Path -LiteralPath $pref)) {
    $null = New-Item -ItemType Directory -Force -Path (Split-Path $pref)
    $id = ConvertTo-Json -InputObject ([string]$printer) -Compress
    $app = '{"version":2,"recentDestinations":[{"id":' + $id + ',"origin":"local","account":"","capabilities":null,"displayName":' + $id + ',"extensionId":"","extensionName":""}]}'
    [IO.File]::WriteAllText($pref, '{"printing":{"print_preview_sticky_settings":{"appState":' + (ConvertTo-Json -InputObject $app -Compress) + '}}}')
  }
  $a = @(('"--user-data-dir=' + $dir + '"'), '--kiosk-printing', '--disable-popup-blocking', '--autoplay-policy=no-user-gesture-required',
    '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble', '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', $size, ('"--app=' + $server + $path + '"'))
  Start-Process -FilePath $browser -ArgumentList ($a -join ' ')
}

$browser = Get-Browser
if (-not $browser) { Write-Host 'Google Chrome was not found on this computer. Install Chrome, then open this file again.'; exit 1 }

while (-not (Test-Server $server)) {
  Write-Host ''
  Write-Host ('The Station 1 laptop does not answer at ' + $server)
  Write-Host 'Is this laptop on the event Wi-Fi, and is "3 Start Local Server" running on the Station 1 laptop?'
  $a = (Read-Host 'Press Enter to try again, or type the address shown on the Station 1 laptop (for example 192.168.10.100)').Trim()
  if ($a) {
    if ($a -notmatch '^https?://') { $a = 'http://' + $a }
    $a = $a -replace '/+$', '' -replace '/supervisor$', ''
    if ($a -match '^http://[^/:]+$') { $a += ':8080' }
    $server = $a
  }
}

$all = Get-KotPrinters
$names = @($all | ForEach-Object { $_.Name })
$ask = $true
if ($cfg -and $cfg.main -and ($names -contains $cfg.main)) {
  $more = @($cfg.more | Where-Object { $_ -and ($names -contains $_) })
  Write-Host ''
  Write-Host ('KOT printer:        ' + $cfg.main)
  foreach ($m in $more) { Write-Host ('Second USB printer: ' + $m) }
  $a = (Read-Host 'Press Enter to open, or type C to change the printers').Trim()
  if ($a -notmatch '^c') { $ask = $false; $main = $cfg.main }
}
if ($ask) {
  if (-not $names.Count) { Write-Host 'This laptop has no printer yet. Connect the KOT printer, install its driver, then open this file again.'; exit 1 }
  Write-Host ''
  Write-Host 'Printers on this laptop:'
  for ($i = 0; $i -lt $names.Count; $i++) { Write-Host ('  ' + ($i + 1) + '  ' + $names[$i] + '   [' + $all[$i].PortName + ']') }
  $main = $null
  while (-not $main) {
    $n = 0
    if ([int]::TryParse((Read-Host 'Number of the KOT printer').Trim(), [ref]$n) -and $n -ge 1 -and $n -le $names.Count) { $main = $names[$n - 1] }
  }
  $more = @()
  $a = Read-Host 'A second (third) USB KOT printer on this laptop? Its number, or Enter for none'
  foreach ($x in ($a -split '[ ,]+')) {
    $n = 0
    if ([int]::TryParse($x, [ref]$n) -and $n -ge 1 -and $n -le $names.Count -and $names[$n - 1] -ne $main) { $more += $names[$n - 1] }
  }
}
$null = New-Item -ItemType Directory -Force -Path $base
[IO.File]::WriteAllText($file, (ConvertTo-Json -InputObject ([pscustomobject]@{ server = $server; main = $main; more = @($more) }) -Compress))

Open-Window '/supervisor' (Get-Folder 'Station Desk' $main) $main '--start-maximized'
# every USB printer in a window of its own, the KOT printer too: the desk is never covered while a slip prints
foreach ($m in (@($main) + @($more))) {
  if (-not $m) { continue }
  Start-Sleep -Seconds 2
  Open-Window ('/printer?on=' + [uri]::EscapeDataString($m)) (Get-Folder 'Printer' $m) $m '--window-size=620,560'
}
Write-Host ''
Write-Host 'Opened. In the desk window: sign in, Live Orders, tap this station, then "Print Station ... on this laptop".'
Write-Host 'In each small window: tap which KOT printer it is, then Test print. Keep it open (it may stay behind the desk).'
Start-Sleep -Seconds 12
exit 0
