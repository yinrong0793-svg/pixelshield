#!/usr/bin/env pwsh
$ErrorActionPreference = 'Stop'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js >= 20 is required to run tests."
}
Write-Host "PixelShield has zero external npm dependencies. Run: node --test tests/shield-core.test.mjs"
