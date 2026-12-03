$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$fixtureRoot = Join-Path $repoRoot ('scratch\build-safe-tests-' + [Guid]::NewGuid().ToString('N'))
$powerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$null = New-Item -ItemType Directory -Path $fixtureRoot

function Assert-True([bool]$Condition, [string]$Message) {
  if (-not $Condition) { throw $Message }
}

function New-Fixture([string]$Name, [string]$Mode, [bool]$PresetEnvironment = $true, [int]$HeapLimitMB = 0) {
  $fixture = Join-Path $fixtureRoot $Name
  foreach ($directory in @('scripts', 'bin', '.next', '.next-build', 'log-backups')) {
    $null = New-Item -ItemType Directory -Path (Join-Path $fixture $directory) -Force
  }
  Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts\build-safe.ps1') -Destination (Join-Path $fixture 'scripts\build-safe.ps1')
  [IO.File]::WriteAllText((Join-Path $fixture '.next\live.txt'), 'live-build-must-survive')
  [IO.File]::WriteAllText((Join-Path $fixture '.next-build\old.txt'), 'old-slot')
  [IO.File]::WriteAllText((Join-Path $fixture 'bin\npm.cmd'), @'
@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0mock-build.ps1" %*
exit /b %errorlevel%
'@)
  [IO.File]::WriteAllText((Join-Path $fixture 'bin\mock-build.ps1'), @'
$ErrorActionPreference = 'Stop'
$fixture = Split-Path -Parent $PSScriptRoot
$observed = @{ arguments = @($args) }
foreach ($name in @('NEXT_DIST_DIR', 'BLOCKCANVAS_SAFE_BUILD', 'NODE_OPTIONS', 'RAYON_NUM_THREADS')) {
  $observed[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
$observed | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $fixture 'observed.json') -Encoding UTF8
$slot = Join-Path $fixture $env:NEXT_DIST_DIR
$null = New-Item -ItemType Directory -Path $slot -Force
if ($env:BUILD_SAFE_TEST_MODE -eq 'memory') {
  [Console]::Error.WriteLine('memory allocation of 94422106 bytes failed')
  exit 17
}
[IO.File]::WriteAllText((Join-Path $slot 'BUILD_ID'), 'test-build')
if ($env:BUILD_SAFE_TEST_MODE -ne 'missing-manifest') {
  [IO.File]::WriteAllText((Join-Path $slot 'prerender-manifest.json'), '{}')
}
[Console]::Error.WriteLine('nonfatal warning on stderr')
exit 0
'@)
  $presetLiteral = if ($PresetEnvironment) { '$true' } else { '$false' }
  $heapArgument = if ($HeapLimitMB -gt 0) { '-HeapLimitMB ' + $HeapLimitMB } else { '' }
  $probe = @'
$ErrorActionPreference = 'Stop'
$env:PATH = (Join-Path $PSScriptRoot 'bin') + ';' + $env:PATH
$env:BUILD_SAFE_TEST_MODE = '__MODE__'
$original = @{ NEXT_DIST_DIR = 'original-slot'; BLOCKCANVAS_SAFE_BUILD = 'original-safe'; NODE_OPTIONS = '--trace-warnings'; RAYON_NUM_THREADS = '7' }
foreach ($name in $original.Keys) {
  $value = if (__PRESET__) { $original[$name] } else { $null }
  [Environment]::SetEnvironmentVariable($name, $value, 'Process')
}
$code = 1
try {
  & (Join-Path $PSScriptRoot 'scripts\build-safe.ps1') __HEAP_ARGUMENT__
  $code = $LASTEXITCODE
} catch {
  [Console]::Error.WriteLine($_.ToString())
} finally {
  $restored = @{}
  foreach ($name in $original.Keys) { $restored[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
  $restored | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'restored.json') -Encoding UTF8
}
exit $code
'@
  $probe = $probe.Replace('__MODE__', $Mode).Replace('__PRESET__', $presetLiteral).Replace('__HEAP_ARGUMENT__', $heapArgument)
  [IO.File]::WriteAllText((Join-Path $fixture 'probe.ps1'), $probe)
  return $fixture
}

function Invoke-Fixture([string]$Fixture) {
  $start = New-Object Diagnostics.ProcessStartInfo
  $start.FileName = $powerShell
  $start.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $Fixture 'probe.ps1') + '"'
  $start.WorkingDirectory = $Fixture
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $process = [Diagnostics.Process]::Start($start)
  $stdout = $process.StandardOutput.ReadToEndAsync()
  $stderr = $process.StandardError.ReadToEndAsync()
  if (-not $process.WaitForExit(30000)) {
    $process.Kill()
    throw "Fixture timed out: $Fixture"
  }
  $result = @{ Code = $process.ExitCode; Output = $stdout.GetAwaiter().GetResult() + $stderr.GetAwaiter().GetResult() }
  $process.Dispose()
  return $result
}

function Assert-LiveAndEnvironment([string]$Fixture, [bool]$PresetEnvironment = $true) {
  Assert-True (([IO.File]::ReadAllText((Join-Path $Fixture '.next\live.txt'))) -eq 'live-build-must-survive') 'Live build was changed'
  Assert-True ((@(Get-ChildItem -LiteralPath (Join-Path $Fixture '.next') -Force)).Count -eq 1) 'Unexpected live build files'
  $restored = Get-Content -LiteralPath (Join-Path $Fixture 'restored.json') -Raw | ConvertFrom-Json
  $expected = @{ NEXT_DIST_DIR = 'original-slot'; BLOCKCANVAS_SAFE_BUILD = 'original-safe'; NODE_OPTIONS = '--trace-warnings'; RAYON_NUM_THREADS = '7' }
  foreach ($name in $expected.Keys) {
    if ($PresetEnvironment) {
      Assert-True ($restored.$name -eq $expected[$name]) "Environment was not restored: $name"
    } else {
      Assert-True ($null -eq $restored.$name) "Originally absent environment was not removed: $name"
    }
  }
}

# Cleanup does not traverse junctions, and every target must remain inside this fixture root.
function Remove-FixtureEntry([string]$Path) {
  $absolute = [IO.Path]::GetFullPath($Path)
  Assert-True ($absolute -eq $fixtureRoot -or $absolute.StartsWith($fixtureRoot + '\', [StringComparison]::OrdinalIgnoreCase)) "Refusing cleanup outside fixtures: $absolute"
  $entry = Get-Item -LiteralPath $absolute -Force
  if ($entry.PSIsContainer) {
    if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
      foreach ($child in Get-ChildItem -LiteralPath $absolute -Force) { Remove-FixtureEntry $child.FullName }
    }
    [IO.Directory]::Delete($absolute)
  } else {
    Remove-Item -LiteralPath $absolute -Force
  }
}

try {
  $success = New-Fixture 'success' 'success'
  $result = Invoke-Fixture $success
  Assert-True ($result.Code -eq 0) "Success fixture failed: $($result.Output)"
  Assert-True (-not (Test-Path -LiteralPath (Join-Path $success '.next-build\old.txt'))) 'Old slot was not cleaned'
  Assert-LiveAndEnvironment $success
  $observed = Get-Content -LiteralPath (Join-Path $success 'observed.json') -Raw | ConvertFrom-Json
  Assert-True (($observed.arguments -join '|') -eq 'run|build|--|--webpack') 'Webpack build arguments were not forwarded'
  Assert-True ($observed.NEXT_DIST_DIR -eq '.next-build' -and $observed.BLOCKCANVAS_SAFE_BUILD -eq '1') 'Isolated safe build environment missing'
  Assert-True ($observed.RAYON_NUM_THREADS -eq '2' -and $observed.NODE_OPTIONS -eq '--trace-warnings --max-old-space-size=6144') 'Memory or thread limits not set'
  $logs = @(Get-ChildItem -LiteralPath (Join-Path $success 'log-backups') -Filter 'build-safe-*.log')
  Assert-True ($logs.Count -eq 1 -and (Select-String -LiteralPath $logs[0].FullName -Pattern 'nonfatal warning on stderr' -Quiet)) 'Stderr warning was not retained in log'
  Write-Host 'PASS success with stderr warnings, build arguments, limits, environment restoration, live preservation'

  $override = New-Fixture 'heap-override' 'success' $true 8192
  $result = Invoke-Fixture $override
  Assert-True ($result.Code -eq 0) "Heap override fixture failed: $($result.Output)"
  $observed = Get-Content -LiteralPath (Join-Path $override 'observed.json') -Raw | ConvertFrom-Json
  Assert-True ($observed.NODE_OPTIONS -eq '--trace-warnings --max-old-space-size=8192') 'Explicit heap limit was not forwarded'
  Assert-LiveAndEnvironment $override
  Write-Host 'PASS explicit heap override reaches build and original environment is restored'

  $memory = New-Fixture 'memory-failure' 'memory' $false
  $result = Invoke-Fixture $memory
  Assert-True ($result.Code -ne 0) 'Memory failure was incorrectly accepted'
  $logs = @(Get-ChildItem -LiteralPath (Join-Path $memory 'log-backups') -Filter 'build-safe-*.log')
  Assert-True ($logs.Count -eq 1 -and (Select-String -LiteralPath $logs[0].FullName -Pattern 'memory allocation of 94422106 bytes failed' -Quiet)) 'Memory failure was not logged'
  Assert-True ($result.Output.Contains('exit 17')) 'Native build exit code was lost'
  Assert-LiveAndEnvironment $memory $false
  Write-Host 'PASS nonzero memory failure, log preservation, absent environment restoration'

  $missing = New-Fixture 'missing-manifest' 'missing-manifest'
  $result = Invoke-Fixture $missing
  Assert-True ($result.Code -ne 0) 'Exit zero without manifest was incorrectly accepted'
  Assert-LiveAndEnvironment $missing
  Write-Host 'PASS incomplete successful build rejected'

  $locked = New-Fixture 'locked-slot' 'success'
  $lock = [IO.File]::Open((Join-Path $locked 'log-backups\build-safe.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  try { $result = Invoke-Fixture $locked } finally { $lock.Dispose() }
  Assert-True ($result.Code -ne 0) 'Competing build lock was ignored'
  Assert-True (Test-Path -LiteralPath (Join-Path $locked '.next-build\old.txt')) 'Competing build deleted slot before acquiring lock'
  Assert-True (-not (Test-Path -LiteralPath (Join-Path $locked 'observed.json'))) 'Competing build invoked npm'
  Assert-LiveAndEnvironment $locked
  Write-Host 'PASS lock contention prevents deletion and build invocation'

  $junction = New-Fixture 'nested-junction' 'success'
  $target = Join-Path $junction 'junction-target'
  $null = New-Item -ItemType Directory -Path $target
  [IO.File]::WriteAllText((Join-Path $target 'keep.txt'), 'junction-target-must-survive')
  $null = New-Item -ItemType Junction -Path (Join-Path $junction '.next-build\linked-dependencies') -Value $target
  $result = Invoke-Fixture $junction
  Assert-True ($result.Code -eq 0) "Junction fixture failed: $($result.Output)"
  Assert-True (([IO.File]::ReadAllText((Join-Path $target 'keep.txt'))) -eq 'junction-target-must-survive') 'Nested junction target was deleted'
  Assert-LiveAndEnvironment $junction
  Write-Host 'PASS nested junction removed without traversing its target'

  $linkedSlot = New-Fixture 'linked-slot' 'success'
  $target = Join-Path $linkedSlot 'slot-target'
  $null = New-Item -ItemType Directory -Path $target
  [IO.File]::WriteAllText((Join-Path $target 'keep.txt'), 'slot-target-must-survive')
  Remove-FixtureEntry (Join-Path $linkedSlot '.next-build')
  $null = New-Item -ItemType Junction -Path (Join-Path $linkedSlot '.next-build') -Value $target
  $result = Invoke-Fixture $linkedSlot
  Assert-True ($result.Code -ne 0 -and $result.Output.Contains('Refusing a linked build directory')) 'Linked build slot was not rejected'
  Assert-True (([IO.File]::ReadAllText((Join-Path $target 'keep.txt'))) -eq 'slot-target-must-survive') 'Linked slot target was modified'
  Assert-True (-not (Test-Path -LiteralPath (Join-Path $linkedSlot 'observed.json'))) 'Linked slot invoked npm'
  Assert-LiveAndEnvironment $linkedSlot
  Write-Host 'PASS linked build slot rejected without touching its target'
} finally {
  Remove-FixtureEntry $fixtureRoot
}
