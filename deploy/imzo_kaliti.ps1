# APK imzo kalitini yaratadi (bir marta). Kalit yo'qolsa, mijozlar ilovani o'chirib qayta o'rnatishi kerak bo'ladi.
param([string]$Papka = "$([Environment]::GetFolderPath('MyDocuments'))\MebelPOS-imzo")
$ErrorActionPreference = "Stop"
$openssl = @("$env:ProgramFiles\Git\mingw64\bin\openssl.exe", "$env:ProgramFiles\Git\usr\bin\openssl.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $openssl) { throw "Git for Windows topilmadi." }
$ks = Join-Path $Papka "release.keystore"
if (Test-Path $ks) { throw "Kalit allaqachon bor: $ks. Yangisini yaratmang." }
New-Item -ItemType Directory -Force $Papka | Out-Null
$key = Join-Path $Papka "key.tmp"; $crt = Join-Path $Papka "crt.tmp"
$parol = (& $openssl rand -hex 16).Trim()
$ErrorActionPreference = "Continue"
try {
    & $openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 10000 -subj "/CN=MebelPOS" -keyout $key -out $crt
    if ($LASTEXITCODE) { throw "Kalit yaratilmadi" }
    & $openssl pkcs12 -export -name mebelpos -inkey $key -in $crt -out $ks -passout "pass:$parol"
    if ($LASTEXITCODE) { throw "Kalit fayli yaratilmadi" }
} finally { Remove-Item $key, $crt -ErrorAction SilentlyContinue }
$b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($ks))
@("GitHub > Settings > Secrets and variables > Actions > New repository secret", "",
  "Name: ANDROID_KEY_ALIAS", "Secret:", "mebelpos", "",
  "Name: ANDROID_KEYSTORE_PASSWORD", "Secret:", $parol, "",
  "Name: ANDROID_KEYSTORE_BASE64", "Secret:", $b64) | Out-File (Join-Path $Papka "GITHUB_SECRETS.txt") -Encoding ascii
Write-Host "Tayyor: $Papka" -ForegroundColor Green
Write-Host "Papkani fleshkaga ham nusxalang. Hech kimga yubormang."
