$ErrorActionPreference = 'Stop'

$exe = (Resolve-Path (Join-Path $PSScriptRoot '..\src-tauri\target\debug\l8db.exe')).Path
$work = Join-Path ([IO.Path]::GetTempPath()) "l8db-mcp-policy-$PID"
New-Item -ItemType Directory -Force $work | Out-Null
$db = Join-Path $work 'lock.sqlite'
New-Item -ItemType File -Force $db | Out-Null
$env:L8DB_MCP_CONFIG = Join-Path $work 'mcp.json'
$env:L8DB_AUTOMATION_DB = Join-Path $work 'automation.db'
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

function Registry([string[]]$arguments) {
  & reg.exe @arguments | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "reg $($arguments -join ' ') failed" }
}

function Clear-Policy {
  & reg.exe delete $key /f 2>&1 | Out-Null
  $global:LASTEXITCODE = 0
}

function Write-Config {
  @{
    enabled = $true
    connections = @(@{
      id = 'lock'; name = 'lock'; kind = 'sqlite'; connectionString = "sqlite://$db"
      exposed = $true; readOnly = $false; allowDdl = $true; allowScripts = $true
    })
  } | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 $env:L8DB_MCP_CONFIG
}

function Mcp([object[]]$calls) {
  $info = [Diagnostics.ProcessStartInfo]::new($exe, 'mcp')
  $info.UseShellExecute = $false
  $info.RedirectStandardInput = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $process = [Diagnostics.Process]::Start($info)
  $requests = @(
    @{ jsonrpc = '2.0'; id = 1; method = 'initialize'; params = @{ protocolVersion = '2024-11-05'; capabilities = @{}; clientInfo = @{ name = 'ci'; version = '1' } } },
    @{ jsonrpc = '2.0'; method = 'notifications/initialized' }
  )
  $id = 10
  foreach ($call in $calls) {
    $requests += @{ jsonrpc = '2.0'; id = $id; method = 'tools/call'; params = @{ name = $call[0]; arguments = $call[1] } }
    $id++
  }
  $responses = @{}
  try {
    foreach ($request in $requests) {
      $process.StandardInput.WriteLine(($request | ConvertTo-Json -Compress -Depth 10))
      $process.StandardInput.Flush()
      if (-not $request.ContainsKey('id')) { continue }
      while ($true) {
        $read = $process.StandardOutput.ReadLineAsync()
        if (-not $read.Wait(60000)) { throw "l8db mcp did not answer request $($request.id) within 60 s" }
        $line = $read.Result
        if ($null -eq $line) { throw "l8db mcp exited early: $($process.StandardError.ReadToEnd())" }
        $response = $line | ConvertFrom-Json
        if ($response.id -eq $request.id) { $responses[[int]$request.id] = $response; break }
      }
    }
    $process.StandardInput.Close()
    if (-not $process.WaitForExit(30000)) { throw 'l8db mcp did not exit' }
  } finally {
    if (-not $process.HasExited) { $process.Kill($true) }
  }
  $responses
}

function Outcome($response) {
  if ($response.error) { 'rpc-error' } elseif ($response.result.isError) { 'tool-error' } else { 'ok' }
}

function Text($response) {
  if ($response.error) { $response.error.message } else { ($response.result.content | ForEach-Object { $_.text }) -join ' ' }
}

function Write-Sql([string]$sql) { , @('execute', @{ connection = 'lock'; sql = $sql; confirm = $true }) }
$count = @('query', @{ connection = 'lock'; sql = 'SELECT count(*) AS n FROM t' })
$locked = @((Write-Sql 'INSERT INTO t (x) VALUES (1)'), (Write-Sql 'DROP TABLE t'), (Write-Sql 'CREATE TABLE u (x INTEGER)'), $count)

function Assert-Locked([string]$name, [string]$rows) {
  $r = Mcp $locked
  $outcomes = @(10, 11, 12, 13 | ForEach-Object { Outcome $r[$_] })
  Check "$name blocks INSERT, DROP and CREATE" (($outcomes -join ',') -eq 'tool-error,tool-error,tool-error,ok') ($r.Values | ForEach-Object { Text $_ })
  Check "$name keeps the data unchanged" ((Text $r[13]) -eq $rows) (Text $r[13])
}

function Assert-Refused([string]$name, [string]$expected) {
  $r = Mcp @(, $count)
  Check "$name refuses MCP entirely" ((Outcome $r[1]) -eq 'rpc-error' -and (Outcome $r[10]) -eq 'rpc-error' -and (Text $r[10]).Contains($expected)) (Text $r[10])
}

function Doctor {
  (& $exe doctor -o json | ConvertFrom-Json) | Where-Object { $_.check -eq 'IT-Richtlinie' }
}

try {
  Clear-Policy
  Write-Config

  $open = Mcp @((Write-Sql 'CREATE TABLE IF NOT EXISTS t (x INTEGER)'), (Write-Sql 'INSERT INTO t (x) VALUES (1)'), $count)
  Check 'without policy MCP writes work' ((@(10, 11, 12 | ForEach-Object { Outcome $open[$_] }) -join ',') -eq 'ok,ok,ok') ($open.Values | ForEach-Object { Text $_ })
  $rows = Text $open[12]

  Registry @('add', $key, '/v', 'AllowMcpWrites', '/t', 'REG_DWORD', '/d', '0', '/f')
  $writers = 'S-1-1-0', 'S-1-5-4', 'S-1-5-11', 'S-1-5-32-545'
  $writeRights = 0x500D0026
  $writable = @((Get-Acl 'HKLM:\SOFTWARE\Policies\l8db').GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object {
      $_.AccessControlType -eq 'Allow' -and
      ($writers -contains $_.IdentityReference.Value) -and
      (([int64]$_.RegistryRights -band $writeRights) -ne 0)
    })
  Check 'standard users cannot write the policy key' ($writable.Count -eq 0) ($writable | Format-Table | Out-String)
  $doctor = Doctor
  Check 'doctor reports the registry policy' ($doctor.status -eq 'ok' -and $doctor.detail.Contains($key) -and $doctor.detail.Contains('MCP nur lesend')) $doctor
  Assert-Locked 'AllowMcpWrites=0 with readOnly=false in mcp.json' $rows

  Registry @('add', $key, '/v', 'AllowMcpWrites', '/t', 'REG_SZ', '/d', '0', '/f')
  Assert-Refused 'AllowMcpWrites as REG_SZ' 'AllowMcpWrites muss ein DWORD'

  Clear-Policy
  Registry @('add', $key, '/v', 'AllowMcpWrite', '/t', 'REG_DWORD', '/d', '0', '/f')
  Assert-Refused 'a misspelled value' 'AllowMcpWrite ist kein l8db-Richtlinienwert'

  Clear-Policy
  New-Item -Force 'HKLM:\SOFTWARE\Policies\l8db' | Out-Null
  New-ItemProperty -Force 'HKLM:\SOFTWARE\Policies\l8db' -Name Policy -PropertyType String -Value '{"format":1,"allowMcpWrites":false}' | Out-Null
  Assert-Locked 'Policy JSON with allowMcpWrites=false' $rows

  Clear-Policy
  Registry @('add', $key, '/v', 'AllowMcpWrites', '/t', 'REG_DWORD', '/d', '1', '/f')
  $allowed = Mcp @(, (Write-Sql 'INSERT INTO t (x) VALUES (1)'))
  Check 'AllowMcpWrites=1 allows writes' ((Outcome $allowed[10]) -eq 'ok') (Text $allowed[10])

  Clear-Policy
  $doctor = Doctor
  Check 'removing the key restores the unmanaged state' ($doctor.status -eq 'ok' -and -not $doctor.detail.Contains($key)) $doctor
} finally {
  Clear-Policy
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}

if ($script:failed -gt 0) {
  Write-Host "$script:failed MCP policy check(s) failed"
  exit 1
}
Write-Host 'All MCP policy checks passed'
