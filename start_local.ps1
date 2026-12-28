Write-Host "=== MebelPOS Lokal Ishga Tushirish ===" -ForegroundColor Cyan

$envFile = "$PSScriptRoot\backend\.env"
if (-not (Test-Path $envFile)) { Copy-Item "$envFile.example" $envFile }

Push-Location "$PSScriptRoot\backend"
.\.venv\Scripts\python.exe manage.py migrate
Pop-Location

Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$PSScriptRoot\backend'; .\.venv\Scripts\python.exe manage.py runserver 0.0.0.0:8000"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$PSScriptRoot\superadmin'; npm.cmd run dev"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$PSScriptRoot\mobile-app'; npm.cmd run dev"

Write-Host ""
Write-Host "1) Backend API + Swagger : http://127.0.0.1:8000/api/docs/" -ForegroundColor Green
Write-Host "2) Super Admin Panel     : http://localhost:3000" -ForegroundColor Green
Write-Host "3) Mobile App (Lenis+GSAP): http://localhost:5173" -ForegroundColor Green
Write-Host ""
Write-Host "Demo loginlar:" -ForegroundColor Yellow
Write-Host "  Super Admin   : +998900000001 / admin123"
Write-Host "  Do'kon Egasi  : +998901112233 / owner123"
Write-Host "  Xodim         : +998901112244 / emp123"
