$ErrorActionPreference = 'Stop'

if (-not $env:GITHUB_ACTIONS) { throw 'Only for disposable GitHub runners: this installs l8db and writes the machine policy.' }

$installer = Join-Path $PSScriptRoot 'install-windows.ps1'
$work = Join-Path ([IO.Path]::GetTempPath()) "l8db-install-test-$PID"
New-Item -ItemType Directory -Force $work | Out-Null
$policy = Join-Path $env:ProgramData 'l8db\policy.json'
$team = Join-Path $env:APPDATA '.l8db\connections.json'
$app = Join-Path $env:LOCALAPPDATA 'l8db\l8db.exe'
$key = 'HKLM\SOFTWARE\Policies\l8db'
$script:failed = 0

function Check([string]$name, [bool]$ok, $detail = '') {
  if ($ok) {
    Write-Host "ok   $name"
  } else {
    Write-Host "FAIL $name"
    Write-Host ($detail | Out-String).Trim()
    $script:failed++
  }
}

function Install([string]$json, [string[]]$extra = @()) {
  $file = Join-Path $work 'input.json'
  [IO.File]::WriteAllText($file, $json, (New-Object Text.UTF8Encoding $true))
  $output = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installer -JsonPath $file @extra | Out-String
  @{ code = $LASTEXITCODE; output = $output }
}

function Trusted([string]$path) {
  $env:L8DB_POLICY_ACL = $path
  & powershell.exe -NoProfile -NonInteractive -Command "`$ErrorActionPreference='Stop'; `$p=`$env:L8DB_POLICY_ACL; foreach(`$f in @(`$p,(Split-Path -Parent `$p))) { `$a=Get-Acl -LiteralPath `$f; `$o=([System.Security.Principal.NTAccount]`$a.Owner).Translate([System.Security.Principal.SecurityIdentifier]).Value; if(`$o -notin @('S-1-5-18','S-1-5-32-544')) { exit 1 }; foreach(`$r in `$a.Access) { if(`$r.AccessControlType -eq 'Allow' -and ((`$r.FileSystemRights.value__ -band 852310) -ne 0)) { `$s=`$r.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value; if(`$s -notin @('S-1-5-18','S-1-5-32-544')) { exit 1 } } } }; exit 0"
  $LASTEXITCODE -eq 0
}

$first = '{"format":1,"organization":"Beispiel AG","allowAi":false,"settings":{"crashReports":false}}'
$second = '{"format":1,"organization":"Beispiel AG","allowAi":true}'

try {
  $run = Install '{"format":1,'
  Check 'broken JSON stops the script' ($run.code -eq 1 -and $run.output.Contains('nicht lesbar')) $run.output
  $run = Install '{"format":1,"bypass":true,"settings":{"nightly":true}}'
  Check 'unknown policy fields stop the script' ($run.code -eq 1 -and $run.output.Contains('bypass, settings.nightly')) $run.output
  $run = Install '{"format":"1","allowAi":false}'
  Check 'a policy without format 1 stops the script' ($run.code -eq 1 -and $run.output.Contains('"format": 1')) $run.output
  $run = Install '{"connections":[{"connectionString":"postgres://app:secret@db.example.invalid/app"}]}'
  Check 'a password in a URL stops the script' ($run.code -eq 1 -and $run.output.Contains('Passwort')) $run.output
  $run = Install ' '
  Check 'an empty file stops the script' ($run.code -eq 1 -and $run.output.Contains('leer')) $run.output
  $run = Install '{"connections":[],"support":"it@example.invalid"}'
  Check 'a policy without format is not filed as team connections' ($run.code -eq 1 -and $run.output.Contains('"format": 1')) $run.output
  $run = Install '{"format":1,"settings":null}'
  Check 'settings that are not an object stop the script' ($run.code -eq 1 -and $run.output.Contains('settings')) $run.output
  $run = Install '{"tips":[]}'
  Check 'unrecognized JSON stops the script' ($run.code -eq 1 -and $run.output.Contains('nicht erkannt')) $run.output

  & reg.exe add $key /v AllowAi /t REG_DWORD /d 0 /f | Out-Null
  $run = Install $first
  & reg.exe delete $key /f | Out-Null
  Check 'a registry policy stops the policy file' ($run.code -eq 1 -and $run.output.Contains('Registry')) $run.output
  Check 'failed runs install nothing' (-not (Test-Path $app) -and -not (Test-Path $policy) -and -not (Test-Path $team))

  $run = Install $first @('-WhatIf')
  Check 'a dry run verifies the download and changes nothing' ($run.code -eq 0 -and $run.output -match 'SHA-256 passt|Signiert von' -and -not (Test-Path $app) -and -not (Test-Path $policy)) $run.output

  $version = [version][regex]::Match($run.output, 'l8db (\d+\.\d+\.\d+)').Groups[1].Value
  $run = Install '{"format":1,"settings":{}}' @('-WhatIf')
  Check 'empty settings are accepted' ($run.code -eq 0) $run.output
  $run = Install '{"format":1,"teamServer":""}' @('-WhatIf')
  $expected = if ($version -lt [version]'0.22.0') { 1 } else { 0 }
  Check "teamServer is gated on 0.22.0 (stable is $version)" ($run.code -eq $expected) $run.output

  $run = Install $first
  Check 'the policy run succeeds' ($run.code -eq 0) $run.output
  Check 'the app is installed' (Test-Path $app) $run.output
  Check 'the policy file has the given content without a BOM' ((Test-Path $policy) -and [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($policy)) -ceq $first)
  Check 'the policy file passes the access check of the app' (Trusted $policy) (Get-Acl $policy | Format-List | Out-String)
  $doctor = (& (Join-Path (Split-Path $app) 'bin\l8db.cmd') doctor -o json | ConvertFrom-Json) | Where-Object { $_.check -eq 'IT-Richtlinie' }
  Check 'the installed app accepts the policy file' ($doctor.status -eq 'ok' -and $doctor.detail.Contains('policy.json')) $doctor

  $run = Install $first
  Check 'an unchanged policy creates no backup' ($run.code -eq 0 -and $run.output.Contains('Schon aktuell') -and @(Get-ChildItem (Split-Path $policy) -Filter *.bak).Count -eq 0) $run.output
  $run = Install $second
  $backups = @(Get-ChildItem (Split-Path $policy) -Filter *.bak)
  Check 'a changed policy keeps a backup of the old file' ($run.code -eq 0 -and $backups.Count -eq 1 -and [IO.File]::ReadAllText($backups[0].FullName) -ceq $first -and [IO.File]::ReadAllText($policy) -ceq $second) $run.output
  Check 'the replaced policy still passes the access check' (Trusted $policy)

  $run = Install '{"connections":[{"id":"demo","name":"Demo","kind":"postgres","connectionString":"postgres://db.example.invalid/app"}]}' @('-WhatIf')
  Check 'a connection list is recognized' ($run.code -eq 0 -and $run.output.Contains('connections.json') -and -not (Test-Path $team)) $run.output
  New-Item -ItemType Directory -Force (Split-Path $team) | Out-Null
  [IO.File]::WriteAllText($team, '[]')
  $run = Install '[{"id":"demo","name":"Demo","kind":"postgres","connectionString":"postgres://db.example.invalid/app"}]'
  $backups = @(Get-ChildItem (Split-Path $team) -Filter *.bak)
  Check 'team connections land in the user profile with a backup' ($run.code -eq 0 -and [IO.File]::ReadAllText($team).Contains('"demo"') -and $backups.Count -eq 1 -and [IO.File]::ReadAllText($backups[0].FullName) -ceq '[]') $run.output
} finally {
  if (Test-Path "Registry::$key") { & reg.exe delete $key /f | Out-Null }
  Remove-Item -LiteralPath $work -Recurse -Force
}

if ($script:failed) {
  Write-Host "$script:failed install check(s) failed"
  exit 1
}
Write-Host 'All install checks passed'
