[CmdletBinding(SupportsShouldProcess)]
param(
  [string]$JsonPath,
  [switch]$PolicyOnly
)

$EmbeddedJson = @'
'@

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Releases = 'https://github.com/Leon-Achteresch/l8db/releases'
$PolicyKeys = @('format', 'organization', 'support', 'settings', 'allowAi', 'allowExtensions', 'allowPersonalSync', 'allowMcp', 'allowMcpWrites', 'connections', 'trustedReleaseSigners', 'requireSignedReleases', 'teamServer')
$SettingKeys = @('productionReadOnly', 'productionConfirmCommit', 'productionAutoRollback', 'confirmDestructiveQueries', 'sshTrustNewHosts', 'sslDefaultMode', 'crashReports', 'usageMetrics', 'autoUpdateCheck', 'autoUpdateInstall', 'updateChannel')
$Utf8 = New-Object Text.UTF8Encoding $false
$Work = Join-Path ([IO.Path]::GetTempPath()) "l8db-install-$PID"

function Save-Json([string]$path, [string]$content) {
  if (Test-Path -LiteralPath $path) {
    if ([IO.File]::ReadAllText($path).Trim() -ceq $content) {
      Write-Host "Schon aktuell: $path"
      return
    }
    $backup = "$path.$(Get-Date -Format yyyyMMdd-HHmmss).bak"
    Copy-Item -LiteralPath $path -Destination $backup
    Write-Host "Sicherung: $backup"
  }
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $path) | Out-Null
  [IO.File]::WriteAllText($path, $content, $Utf8)
  Write-Host "Abgelegt: $path"
}

function Save-Policy([string]$content) {
  $directory = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'l8db'
  $path = Join-Path $directory 'policy.json'
  if (-not $PSCmdlet.ShouldProcess($path, 'Richtlinie ablegen')) { return }
  foreach ($item in @($directory, $path)) {
    if ((Test-Path -LiteralPath $item) -and ((Get-Item -LiteralPath $item -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw "$item ist ein Link auf einen anderen Ort. Bitte entfernen und erneut starten."
    }
  }
  New-Item -ItemType Directory -Force -Path $directory | Out-Null
  $rules = New-Object Security.AccessControl.DirectorySecurity
  $rules.SetSecurityDescriptorSddlForm('O:BAG:BAD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)')
  Set-Acl -LiteralPath $directory -AclObject $rules
  Save-Json $path $content
  $rules = New-Object Security.AccessControl.FileSecurity
  $rules.SetSecurityDescriptorSddlForm('O:BAG:BAD:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x1200a9;;;BU)')
  Set-Acl -LiteralPath $path -AclObject $rules
  foreach ($item in @($path, $directory)) {
    $acl = Get-Acl -LiteralPath $item
    $writers = @($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value)
    $writers += @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) |
        Where-Object { $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights.value__ -band 852310) } |
        ForEach-Object { $_.IdentityReference.Value })
    if ($writers | Where-Object { $_ -notin @('S-1-5-18', 'S-1-5-32-544') }) {
      throw "Zugriffsrechte nicht sicher, die App lehnt die Richtlinie ab: $item"
    }
  }
}

function Get-Asset([string]$url, [string]$name) {
  if (-not $url.StartsWith("$Releases/")) { throw "Unerwartete Download-Adresse: $url" }
  $file = Join-Path $Work $name
  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file
  $file
}

$code = 0
try {
  $text = $EmbeddedJson
  if ($JsonPath) {
    $text = [IO.File]::ReadAllText((Resolve-Path -LiteralPath $JsonPath).ProviderPath)
    if (-not $text.Trim()) { throw "JSON-Datei ist leer: $JsonPath" }
    if ($text.Contains([string][char]0xFFFD)) { throw "JSON-Datei muss als UTF-8 gespeichert sein: $JsonPath" }
  } elseif ($text -match '[^\x00-\x7F]') {
    throw 'Eingebettetes JSON darf nur ASCII enthalten: Umlaute als JSON-Escape schreiben oder -JsonPath nutzen.'
  }
  $text = $text.Trim()

  $kind = ''
  $data = $null
  if ($text) {
    try { $data = ConvertFrom-Json -InputObject $text } catch { throw "JSON ist nicht lesbar: $($_.Exception.Message)" }
    if ($text -match ':(\\?/){2}[^/\s"@]*:[^/\s"@]+@|[?&;]password=[^&"]|"password"\s*:\s*"[^"]') { throw 'Im JSON steht ein Passwort. Zugangsdaten entfernen.' }
    $list = $text.StartsWith('[')
    $names = @()
    if (-not $list -and $data -is [Management.Automation.PSCustomObject]) { $names = @($data.PSObject.Properties | ForEach-Object { $_.Name }) }
    if (@($names | Where-Object { $_ -ne 'connections' -and ($PolicyKeys -contains $_ -or $_ -like 'allow*') }).Count) {
      $kind = 'policy'
      if ($data.format -isnot [int] -and $data.format -isnot [long] -or $data.format -ne 1) { throw 'policy.json braucht "format": 1.' }
      $unknown = @($names | Where-Object { $PolicyKeys -cnotcontains $_ })
      if ($names -contains 'settings') {
        if ($data.settings -isnot [Management.Automation.PSCustomObject]) { throw 'policy.json: "settings" muss ein Objekt sein.' }
        $unknown += @($data.settings.PSObject.Properties | ForEach-Object { $_.Name } | Where-Object { $SettingKeys -cnotcontains $_ } | ForEach-Object { "settings.$_" })
      }
      if ($unknown.Count) { throw "Unbekannte Felder in policy.json, die App lehnt die Datei damit ab: $($unknown -join ', ')" }
      $registry = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64').OpenSubKey('SOFTWARE\Policies\l8db')
      if ($registry -and ($registry.ValueCount -or $registry.SubKeyCount)) {
        throw 'Auf diesem Rechner gilt schon eine Richtlinie in der Registry (HKLM\SOFTWARE\Policies\l8db). Zusammen mit policy.json meldet die App einen Fehler; nur einen Weg nutzen.'
      }
    } elseif ($list -or ($names -contains 'connections' -and $data.connections -is [array])) {
      $kind = 'connections'
    } else {
      throw 'JSON nicht erkannt: erwartet policy.json (mit "format") oder connections.json (Liste "connections").'
    }
  }

  $account = [Security.Principal.WindowsIdentity]::GetCurrent()
  $elevated = (New-Object Security.Principal.WindowsPrincipal $account).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

  if ($PolicyOnly) {
    if ($kind -ne 'policy') { throw '-PolicyOnly braucht eine policy.json.' }
    Save-Policy $text
    return
  }

  $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
  if (Get-Process -Name l8db -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session -and $_.MainWindowHandle -ne 0 }) {
    throw 'l8db ist gestartet. Bitte beenden und das Skript erneut starten.'
  }
  $signedIn = (Get-CimInstance Win32_ComputerSystem).UserName
  if ($account.IsSystem -or ($signedIn -and $signedIn -ne $account.Name)) {
    throw "Das Skript startet als $($account.Name), angemeldet ist $signedIn. App und Verbindungen gelten pro Benutzerkonto: als angemeldeter Benutzer ohne 'Als Administrator' starten."
  }

  New-Item -ItemType Directory -Force -Path $Work -WhatIf:$false | Out-Null
  $manifest = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText((Get-Asset "$Releases/latest/download/latest.json" 'latest.json')))
  $version = [string]$manifest.version
  if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "Unerwartete Version im Release: $version" }
  $name = "l8db_${version}_x64-setup.exe"
  if ($manifest.platforms.'windows-x86_64-nsis'.url -ne "$Releases/download/v$version/$name") { throw 'Release nennt keinen passenden Windows-Installer.' }
  if ($kind -eq 'policy' -and $names -contains 'teamServer' -and [version]$version -lt [version]'0.22.0') {
    throw "teamServer kennt l8db erst ab 0.22.0, die neueste stabile Version ist $version und lehnt die Datei ab. Nichts installiert."
  }

  $sums = Get-Asset "$Releases/download/v$version/SHA256SUMS" 'SHA256SUMS'
  $line = Select-String -LiteralPath $sums -Pattern "^([0-9a-f]{64})\s+$([regex]::Escape($name))$" | Select-Object -First 1
  if (-not $line) { throw "Kein Eintrag in SHA256SUMS: $name. Nichts installiert." }
  $installer = Get-Asset "$Releases/download/v$version/$name" $name
  $stream = [IO.File]::OpenRead($installer)
  try { $hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($stream)).Replace('-', '') } finally { $stream.Dispose() }
  if ($hash -ne $line.Matches[0].Groups[1].Value) {
    throw "SHA-256 stimmt nicht: $name. Nichts installiert."
  }
  $signature = Get-AuthenticodeSignature -LiteralPath $installer
  if ($signature.Status -eq 'Valid') {
    Write-Host "Signiert von: $($signature.SignerCertificate.Subject)"
  } elseif ($signature.Status -eq 'NotSigned') {
    Write-Host 'Hinweis: Installer hat keine Authenticode-Signatur; SHA-256 passt zum Release.'
  } else {
    throw "Installer-Signatur nicht in Ordnung ($($signature.Status)). Nichts installiert."
  }

  if ($kind -eq 'policy') {
    if ($elevated -or $WhatIfPreference) {
      Save-Policy $text
    } else {
      Write-Host 'Windows fragt jetzt nach Adminrechten, um policy.json abzulegen.'
      $script = Join-Path $Work 'install-windows.ps1'
      $json = Join-Path $Work 'policy.json'
      Copy-Item -LiteralPath $PSCommandPath -Destination $script
      [IO.File]::WriteAllText($json, $text, $Utf8)
      $child = Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$script`" -JsonPath `"$json`" -PolicyOnly"
      if ($child.ExitCode -ne 0) { throw 'policy.json wurde nicht abgelegt. Ursache zeigt ein Lauf in einer Admin-PowerShell mit -PolicyOnly. Nichts installiert.' }
      Write-Host 'policy.json abgelegt.'
    }
  } elseif ($kind -eq 'connections') {
    $path = Join-Path $env:APPDATA '.l8db\connections.json'
    if ($PSCmdlet.ShouldProcess($path, 'Team-Verbindungen ablegen')) { Save-Json $path $text }
  }

  if ($PSCmdlet.ShouldProcess("l8db $version", "im Benutzerkonto $($account.Name) installieren")) {
    Write-Host "Installiere l8db $version im Benutzerkonto $($account.Name)."
    $setup = Start-Process -FilePath $installer -ArgumentList '/S' -Wait -PassThru
    if ($setup.ExitCode -ne 0) { throw "Installation fehlgeschlagen (Code $($setup.ExitCode))." }
    $cli = Join-Path $env:LOCALAPPDATA 'l8db\bin\l8db.cmd'
    if ($kind -eq 'policy' -and (Test-Path -LiteralPath $cli)) {
      $check = (& $cli doctor -o json | ConvertFrom-Json) | Where-Object { $_.check -eq 'IT-Richtlinie' }
      if ($check.status -ne 'ok') { throw "l8db ist installiert, lehnt policy.json aber ab: $($check.detail)" }
      Write-Host "l8db nimmt die Richtlinie an: $($check.detail)"
    }
    Write-Host "Fertig: l8db $version ist installiert."
  }
} catch {
  Write-Host "FEHLER: $($_.Exception.Message)" -ForegroundColor Red
  $code = 1
} finally {
  if (Test-Path -LiteralPath $Work) { Remove-Item -LiteralPath $Work -Recurse -Force -WhatIf:$false }
}
exit $code
