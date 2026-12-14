[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)]
  [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$')]
  [string]$DeviceAlias,
  [Parameter(Mandatory=$true)]
  [string]$OutputPath,
  [switch]$RequireAllControls
)

$ErrorActionPreference = 'Stop'

function Get-ControlStatus([scriptblock]$Probe) {
  try {
    $value = & $Probe
    if ($value -eq $true) { return 'enabled' }
    if ($value -eq $false) { return 'disabled' }
    return 'unknown'
  } catch {
    return 'unknown'
  }
}

$os = Get-CimInstance Win32_OperatingSystem
$tpm = Get-ControlStatus {
  $state = Get-Tpm
  [bool]($state.TpmPresent -and $state.TpmReady)
}
$secureBoot = Get-ControlStatus {
  [bool](Confirm-SecureBootUEFI)
}
$bitlocker = Get-ControlStatus {
  $volumes = @(Get-BitLockerVolume | Where-Object { $_.VolumeType -eq 'OperatingSystem' })
  [bool]($volumes.Count -gt 0 -and @($volumes | Where-Object {
    $_.ProtectionStatus -eq 'On' -and
    $_.VolumeStatus -eq 'FullyEncrypted' -and
    $_.EncryptionMethod -eq 'XtsAes256'
  }).Count -eq $volumes.Count)
}
$defender = Get-ControlStatus {
  $state = Get-MpComputerStatus
  [bool]($state.AntivirusEnabled -and $state.RealTimeProtectionEnabled)
}
$firewall = Get-ControlStatus {
  $profiles = @(Get-NetFirewallProfile)
  [bool]($profiles.Count -ge 3 -and @($profiles | Where-Object { -not $_.Enabled }).Count -eq 0)
}

$evidence = [ordered]@{
  schemaVersion = 1
  deviceAlias = $DeviceAlias
  capturedAt = [DateTime]::UtcNow.ToString('o')
  platform = 'Windows'
  operatingSystem = [ordered]@{
    caption = [string]$os.Caption
    version = [string]$os.Version
    build = [string]$os.BuildNumber
  }
  controls = [ordered]@{
    tpm20 = $tpm
    secureBoot = $secureBoot
    bitLockerXtsAes256 = $bitlocker
    defenderRealtime = $defender
    windowsFirewall = $firewall
  }
  evidenceMode = 'local-posture-inventory'
  hardwareAttestation = 'not-performed'
}

$fullOutputPath = [System.IO.Path]::GetFullPath($OutputPath)
$directory = Split-Path -Parent $fullOutputPath
if ($directory) { New-Item -ItemType Directory -Force -Path $directory | Out-Null }
$json = $evidence | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText($fullOutputPath, $json + [Environment]::NewLine, [System.Text.UTF8Encoding]::new($false))

if ($RequireAllControls -and @($evidence.controls.Values | Where-Object { $_ -ne 'enabled' }).Count -gt 0) {
  Write-Error 'Endpoint compliance failed: one or more required controls are disabled or unknown.'
  exit 2
}

Write-Output "Endpoint posture evidence written to $fullOutputPath"
