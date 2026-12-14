$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$forge = Join-Path $env:USERPROFILE '.foundry\bin\anvil.exe'
if (-not (Test-Path $forge)) { throw 'Foundry Anvil is not installed at $env:USERPROFILE\.foundry\bin\anvil.exe' }

$anvilArgs = @('--host', '127.0.0.1', '--port', '8546', '--chain-id', '31337', '--silent')
$anvil = Start-Process -FilePath $forge -ArgumentList $anvilArgs -WorkingDirectory $root -PassThru
Start-Sleep -Milliseconds 500
try {
  Set-Location $root
  $env:AGENT_PAYLOAD_COLLECTOR_CONFIG = Join-Path $root 'config\agent-payload-collector.json'
  node '.\services\agent-payload-collector\server.mjs'
}
finally {
  if ($null -ne $anvil -and -not $anvil.HasExited) { Stop-Process -Id $anvil.Id -Force }
}
