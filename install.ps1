[CmdletBinding()]
param([switch]$NoStart, [switch]$WithTier2Backup, [string]$InstallDir = "$HOME/mw-stack")
$ErrorActionPreference = 'Stop'
$envFile = Join-Path $InstallDir '.env'
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
if (-not (Test-Path $envFile)) {
  $secret = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
  @("MW_MESH_NETWORK_NAME=mw-mesh", "MW_MESH_NETWORK_SECRET=$secret") | Set-Content $envFile
}
$profiles = @('sovereign')
if ($WithTier2Backup) { $profiles += 'sovereign-tier2' }
if (-not $NoStart) { docker compose -f (Join-Path $InstallDir 'docker-compose.yml') -f (Join-Path $InstallDir 'docker-compose.sovereign.yml') --profile $profiles[0] up -d }
