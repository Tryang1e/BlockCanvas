# ============================================================
#  build-swap.ps1 — build:safe 로 만든 `.next-build` 를 라이브 `.next` 로 교체.
#
#  다운타임 = 서버 정지~시작 사이 몇 초(빌드 6분이 아니라). 직전 `.next` 는 `.next-old` 로 남겨
#  새 빌드가 이상하면 그대로 되돌릴 수 있다.
#
#  사용:  (서버 정지) → npm run build:swap → npm run start
#  ⚠ :3000 이 떠 있으면 거부한다. 실행 중인 서버가 `.next` 파일을 잡고 있어 Windows 에서 rename 이
#     실패하거나, 성공해도 서버가 사라진 파일을 읽다 깨진다.
# ============================================================
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$slot = '.next-build'
if (-not (Test-Path "$slot\prerender-manifest.json")) {
  Write-Host "[build:swap] $slot 에 쓸 수 있는 빌드가 없습니다. 먼저 npm run build:safe 를 돌리세요." -ForegroundColor Red
  exit 1
}

# 라이브 서버가 떠 있으면 교체 금지(파일 잠금 + 서빙 중 파괴 방지).
$listening = $null
try { $listening = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction Stop } catch {}
if ($listening) {
  Write-Host "[build:swap] :3000 이 아직 떠 있습니다. 서버를 먼저 정지한 뒤 다시 실행하세요." -ForegroundColor Red
  exit 1
}

if (Test-Path '.next-old') { Remove-Item -Recurse -Force '.next-old' }
if (Test-Path '.next') { Rename-Item '.next' '.next-old' }
Rename-Item $slot '.next'

Write-Host "[build:swap] 교체 완료. 직전 빌드는 .next-old 에 남아 있습니다(문제 시 되돌리기용)." -ForegroundColor Green
Write-Host "            이제  npm run start" -ForegroundColor Green
