# ============================================================
#  build-safe.ps1 — 라이브 산출물을 덮어쓰지 않는 저자원 빌드.
#
#  `next build` 는 시작할 때 대상 디렉터리를 갈아엎는다. 그래서 라이브 `.next` 에 바로 빌드하면,
#  프리렌더 레이스(vercel/next.js#95545)로 빌드가 죽는 순간 `.next` 가 반쪽으로 남고
#  (`BUILD_ID` 는 있는데 `prerender-manifest.json` 이 없다) `next start` 가 ENOENT 로 즉사한다
#  → 멀쩡히 돌던 사이트까지 같이 내려간다(2026-07-31 하루 두 번).
#
#  이 스크립트는 `.next-build` 슬롯에 빌드한다. 라이브 `.next` 는 손도 대지 않으므로
#  실패한 빌드가 라이브 산출물을 훼손하지 않는다. 성공했을 때만 `npm run build:swap` 으로 교체.
#
#  사용:  npm run build:safe     → 성공하면 npm run build:swap (서버 정지 후)
#  공유 호스트의 메모리 부담을 줄이기 위해 Webpack과 2개 빌드 워커를 사용한다.
#  실패 원인은 log-backups/build-safe-*.log 에 남긴다.
# ============================================================
[CmdletBinding()]
param([ValidateRange(1024, 16384)][int]$HeapLimitMB = 6144)

$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
Set-Location $root

$slot = '.next-build'
$slotPath = [IO.Path]::GetFullPath((Join-Path $root $slot))
if ((Split-Path -Parent $slotPath) -ne $root -or (Split-Path -Leaf $slotPath) -ne '.next-build') {
  throw "Refusing an unexpected build directory: $slotPath"
}

# Next의 이전 Turbopack 산출물은 node_modules로 향하는 junction을 포함할 수 있다.
# 링크 자체만 지우고 대상을 순회하지 않는다. 호출 대상은 위에서 확인한 빌드 슬롯뿐이다.
function Remove-BuildEntry([string]$Path) {
  $entry = Get-Item -LiteralPath $Path -Force
  if ($entry.PSIsContainer) {
    if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
      foreach ($child in Get-ChildItem -LiteralPath $Path -Force) {
        Remove-BuildEntry $child.FullName
      }
    }
    [IO.Directory]::Delete($Path)
  } else {
    Remove-Item -LiteralPath $Path -Force
  }
}

$logDirectory = Join-Path $root 'log-backups'
$null = New-Item -ItemType Directory -Path $logDirectory -Force
$logPath = Join-Path $logDirectory ("build-safe-{0}-{1}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $PID)
# 같은 슬롯에 대한 두 번째 빌드가 첫 빌드의 파일을 삭제하지 못하게 한다.
$lockPath = Join-Path $logDirectory 'build-safe.lock'
$buildLock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
$savedEnvironment = @{}
foreach ($name in @('NEXT_DIST_DIR', 'BLOCKCANVAS_SAFE_BUILD', 'NODE_OPTIONS', 'RAYON_NUM_THREADS')) {
  $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

$code = 1
$ok = $false
try {
  if (Test-Path -LiteralPath $slotPath) {
    if (((Get-Item -LiteralPath $slotPath -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
      throw "Refusing a linked build directory: $slotPath"
    }
    Remove-BuildEntry $slotPath
  }
  Write-Host "[build:safe] $slot 에 Webpack / 2 workers로 빌드합니다. 라이브 .next 는 건드리지 않습니다." -ForegroundColor Cyan
  Write-Host "[build:safe] 로그: $logPath"
  $env:NEXT_DIST_DIR = $slot
  $env:BLOCKCANVAS_SAFE_BUILD = '1'
  $env:RAYON_NUM_THREADS = '2'
  # V8 힙만 제한한다. Rust 네이티브 메모리나 워커 전체의 합산 상한은 아니다.
  $env:NODE_OPTIONS = (([string]$savedEnvironment['NODE_OPTIONS']) + " --max-old-space-size=$HeapLimitMB").Trim()

  # Windows PowerShell은 네이티브 stderr도 ErrorRecord로 감싼다. 경고 때문에
  # 파이프라인을 중단하지 않고 실제 프로세스 종료코드와 산출물로 성공을 판단한다.
  $ErrorActionPreference = 'Continue'
  try {
    & npm.cmd run build -- --webpack 2>&1 | Tee-Object -FilePath $logPath
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = 'Stop'
  }
  # 잠금을 해제하기 전에 종료코드와 필수 산출물을 함께 확인한다.
  $ok = ($code -eq 0) -and (Test-Path -LiteralPath (Join-Path $slotPath 'prerender-manifest.json')) -and (Test-Path -LiteralPath (Join-Path $slotPath 'BUILD_ID'))
} finally {
  foreach ($name in $savedEnvironment.Keys) {
    [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process')
  }
  $buildLock.Dispose()
}

if ($ok) {
  Write-Host "`n[build:safe] 빌드 성공. 라이브는 아직 예전 그대로입니다." -ForegroundColor Green
  Write-Host "            교체하려면 → 서버 정지 후  npm run build:swap" -ForegroundColor Green
  exit 0
}

Write-Host "`n[build:safe] 빌드 실패 (exit $code). 라이브 .next 파일은 변경하지 않았습니다." -ForegroundColor Yellow
if ((Test-Path -LiteralPath $logPath) -and (Select-String -LiteralPath $logPath -Pattern 'memory allocation of \d+ bytes failed|heap out of memory|Reached heap limit' -Quiet)) {
  Write-Host "            메모리 할당 실패입니다. 동시 실행 작업과 시스템 메모리 여유를 확인하세요." -ForegroundColor Yellow
}
Write-Host "            상세 로그: $logPath" -ForegroundColor Yellow
exit 1
