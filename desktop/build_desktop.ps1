param(
    [string]$Domain = ""
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

Write-Host "==> 1. Web UI (mobile-app) yig'ilmoqda..." -ForegroundColor Cyan
Push-Location (Join-Path $root "mobile-app")
if ($Domain) {
    $env:VITE_API_URL = "https://$Domain/api/v1"
    Write-Host "    Production domen: $($env:VITE_API_URL)" -ForegroundColor Green
} else {
    Remove-Item Env:VITE_API_URL -ErrorAction SilentlyContinue
    Write-Host "    Local rejim: http://127.0.0.1:8000/api/v1" -ForegroundColor Yellow
}
npm.cmd run build
Pop-Location

Write-Host "==> 2. Windows Desktop (.exe) yig'ilmoqda..." -ForegroundColor Cyan
Push-Location $PSScriptRoot
if (-not (Test-Path "node_modules")) {
    npm.cmd install
}
npx.cmd electron-builder --win portable
Pop-Location

Write-Host "`nTAYYOR! Desktop dasturi:" -ForegroundColor Green
Get-ChildItem (Join-Path $PSScriptRoot "dist\*.exe") | Select-Object FullName, Length
