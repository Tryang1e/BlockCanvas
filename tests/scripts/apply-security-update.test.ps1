# Isolated deployment tests. All moves occur inside a new scratch fixture tree.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repositoryRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$sourceScript = Join-Path $repositoryRoot 'scripts\apply-security-update.ps1'
$fixtureBase = Join-Path $repositoryRoot ('scratch\security-deployment-tests-' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $fixtureBase
$global:DeploymentMoveCount = 0
$global:FailDeploymentMove = 0
$global:AssertNoNextJunctionTraversal = $false
$global:LockedPackageWriteRoot = ''
$global:RejectedLockedPackageWrites = 0

function Get-NetTCPConnection {
    [CmdletBinding()]
    param([string]$State)
    # Intentionally empty; do not inspect or modify operating network services.
}

function Move-Item {
    [CmdletBinding()]
    param([string]$LiteralPath, [string]$Destination)
    $allowedPrefix = [IO.Path]::GetFullPath($fixtureBase) + '\'
    foreach ($path in @($LiteralPath, $Destination)) {
        if (-not [IO.Path]::GetFullPath($path).StartsWith($allowedPrefix, [StringComparison]::OrdinalIgnoreCase)) {
            throw "Test harness refused a move outside its fixtures: $path"
        }
    }
    $global:DeploymentMoveCount++
    if ($global:FailDeploymentMove -gt 0 -and $global:DeploymentMoveCount -eq $global:FailDeploymentMove) {
        throw 'Injected deployment move failure'
    }
    Microsoft.PowerShell.Management\Move-Item -LiteralPath $LiteralPath -Destination $Destination
}

function Get-ChildItem {
    [CmdletBinding()]
    param([string]$LiteralPath, [switch]$Force)
    if ($global:AssertNoNextJunctionTraversal -and
        $LiteralPath -match '\\\.next\\node_modules\\(jsdom|sharp|@prisma\\client|@libsql\\client)-[0-9a-f]{16}(\\|$)') {
        throw "Test harness detected traversal into a Next junction: $LiteralPath"
    }
    Microsoft.PowerShell.Management\Get-ChildItem -LiteralPath $LiteralPath -Force:$Force
}

function Copy-Item {
    [CmdletBinding()]
    param([string]$LiteralPath, [string]$Destination, [switch]$Force)
    if ($global:LockedPackageWriteRoot -and
        [IO.Path]::GetFullPath($Destination) -in @(
            (Join-Path $global:LockedPackageWriteRoot 'package.json'),
            (Join-Path $global:LockedPackageWriteRoot 'package-lock.json')
        )) {
        $global:RejectedLockedPackageWrites++
        throw 'Injected user-mapped section open on package write'
    }
    Microsoft.PowerShell.Management\Copy-Item -LiteralPath $LiteralPath -Destination $Destination -Force:$Force
}

function New-Fixture([string]$Name) {
    $root = Join-Path $fixtureBase $Name
    $stage = Join-Path $root 'scratch\security-20261028'
    foreach ($directory in @('scripts', 'node_modules', '.next', 'scratch\security-20261028\node_modules', 'scratch\security-20261028\.next-build\server')) {
        $null = New-Item -ItemType Directory -Path (Join-Path $root $directory) -Force
    }
    Copy-Item -LiteralPath $sourceScript -Destination (Join-Path $root 'scripts\apply-security-update.ps1')
    [IO.File]::WriteAllText((Join-Path $root 'node_modules\version.txt'), 'old-modules')
    [IO.File]::WriteAllText((Join-Path $root '.next\version.txt'), 'old-build')
    [IO.File]::WriteAllText((Join-Path $stage 'node_modules\version.txt'), 'new-modules')
    [IO.File]::WriteAllText((Join-Path $stage '.next-build\version.txt'), 'new-build')
    foreach ($manifest in @('prerender-manifest.json', 'routes-manifest.json', 'required-server-files.json', 'server\app-paths-manifest.json')) {
        [IO.File]::WriteAllText((Join-Path $stage ('.next-build\' + $manifest)), '{}')
    }
    [IO.File]::WriteAllText((Join-Path $stage '.next-build\BUILD_ID'), 'fixture-build')
    foreach ($name in @('package.json', 'package-lock.json')) {
        [IO.File]::WriteAllText((Join-Path $root $name), '{"version":"1.0.0"}')
        [IO.File]::WriteAllText((Join-Path $stage $name), '{"version":"1.0.1"}')
        Copy-Item -LiteralPath (Join-Path $root $name) -Destination (Join-Path $stage ($name -replace '\.json$', '.before.json'))
    }
    return $root
}

function Assert-File([string]$Path, [string]$Expected) {
    $actual = [IO.File]::ReadAllText($Path)
    if ($actual -ne $Expected) { throw "Unexpected fixture content at $Path. Expected $Expected, received $actual" }
}

function Expect-Failure([scriptblock]$Action, [string]$MessagePattern) {
    $caught = $null
    try { & $Action } catch { $caught = $_ }
    if (-not $caught) { throw "Expected failure matching $MessagePattern" }
    if ($caught.Exception.Message -notmatch $MessagePattern) { throw "Unexpected failure: $caught" }
}

function Add-NextJunction([string]$Root, [string]$Package, [string]$Hash, [string]$Target = '', [string]$BuildPath = '.next') {
    $packagePath = $Package.Replace('/', '\')
    if (-not $Target) { $Target = Join-Path $Root ('node_modules\' + $packagePath) }
    $null = New-Item -ItemType Directory -Path $Target -Force
    $link = Join-Path $Root ($BuildPath + '\node_modules\' + $packagePath + '-' + $Hash)
    $null = New-Item -ItemType Directory -Path (Split-Path -Parent $link) -Force
    $null = New-Item -ItemType Junction -Path $link -Target $Target
    return $link
}

$applyRoot = New-Fixture 'apply-and-rollback'
$applyScript = Join-Path $applyRoot 'scripts\apply-security-update.ps1'
& $applyScript
Assert-File (Join-Path $applyRoot 'node_modules\version.txt') 'new-modules'
Assert-File (Join-Path $applyRoot '.next\version.txt') 'new-build'
Assert-File (Join-Path $applyRoot 'package.json') '{"version":"1.0.1"}'
Assert-File (Join-Path $applyRoot 'package-lock.json') '{"version":"1.0.1"}'
Assert-File (Join-Path $applyRoot 'scratch\security-20261028-rollback\package.before.json') '{"version":"1.0.0"}'
& $applyScript -Rollback
Assert-File (Join-Path $applyRoot 'node_modules\version.txt') 'old-modules'
Assert-File (Join-Path $applyRoot '.next\version.txt') 'old-build'
Assert-File (Join-Path $applyRoot 'package.json') '{"version":"1.0.0"}'
Assert-File (Join-Path $applyRoot 'package-lock.json') '{"version":"1.0.0"}'
Assert-File (Join-Path $applyRoot 'scratch\security-20261028\node_modules\version.txt') 'new-modules'
Assert-File (Join-Path $applyRoot 'scratch\security-20261028\.next-build\version.txt') 'new-build'
Write-Output 'PASS: apply and explicit rollback preserve both dependency/build generations and package snapshots'

$failedRoot = New-Fixture 'move-failure'
$global:DeploymentMoveCount = 0
$global:FailDeploymentMove = 4
$failedScript = Join-Path $failedRoot 'scripts\apply-security-update.ps1'
Expect-Failure { & $failedScript } 'Injected deployment move failure'
$global:FailDeploymentMove = 0
Assert-File (Join-Path $failedRoot 'node_modules\version.txt') 'old-modules'
Assert-File (Join-Path $failedRoot '.next\version.txt') 'old-build'
Assert-File (Join-Path $failedRoot 'package.json') '{"version":"1.0.0"}'
Assert-File (Join-Path $failedRoot 'scratch\security-20261028\node_modules\version.txt') 'new-modules'
Assert-File (Join-Path $failedRoot 'scratch\security-20261028\.next-build\version.txt') 'new-build'
Expect-Failure { & $failedScript } 'recovery directory already exists'
Write-Output 'PASS: a fourth-move failure reverses prior moves and blocks an unreviewed retry'

$editedRoot = New-Fixture 'edit-before-apply'
[IO.File]::WriteAllText((Join-Path $editedRoot 'package.json'), '{"userEdit":true}')
$editedScript = Join-Path $editedRoot 'scripts\apply-security-update.ps1'
Expect-Failure { & $editedScript } 'user changes outside this update'
Assert-File (Join-Path $editedRoot 'package.json') '{"userEdit":true}'
Assert-File (Join-Path $editedRoot 'node_modules\version.txt') 'old-modules'
Assert-File (Join-Path $editedRoot '.next\version.txt') 'old-build'
Write-Output 'PASS: an existing package edit aborts apply before any deployment move'

$rollbackEditRoot = New-Fixture 'edit-before-rollback'
$rollbackEditScript = Join-Path $rollbackEditRoot 'scripts\apply-security-update.ps1'
& $rollbackEditScript
[IO.File]::WriteAllText((Join-Path $rollbackEditRoot 'package-lock.json'), '{"userEdit":true}')
Expect-Failure { & $rollbackEditScript -Rollback } 'Package files changed after deployment'
Assert-File (Join-Path $rollbackEditRoot 'package-lock.json') '{"userEdit":true}'
Assert-File (Join-Path $rollbackEditRoot 'node_modules\version.txt') 'new-modules'
Assert-File (Join-Path $rollbackEditRoot '.next\version.txt') 'new-build'
Write-Output 'PASS: a package edit after deployment aborts rollback without overwriting it'

$junctionRoot = New-Fixture 'original-next-junctions'
$junctionPackages = @(
    @('jsdom', '4cccfac9827ebcfe'), @('sharp', '20c6a5da84e2135f'),
    @('@prisma/client', '2c3a283f134fdcb6'), @('@libsql/client', '6da938047d5fc1cd')
)
foreach ($package in $junctionPackages) { $null = Add-NextJunction $junctionRoot $package[0] $package[1] }
$junctionScript = Join-Path $junctionRoot 'scripts\apply-security-update.ps1'
$global:AssertNoNextJunctionTraversal = $true
& $junctionScript
& $junctionScript -Rollback
$global:AssertNoNextJunctionTraversal = $false
foreach ($package in $junctionPackages) {
    $link = Join-Path $junctionRoot ('.next\node_modules\' + $package[0].Replace('/', '\') + '-' + $package[1])
    $entry = Get-Item -LiteralPath $link -Force
    if ($entry.LinkType -ne 'Junction') { throw "Original Next junction was not preserved: $link" }
}
Assert-File (Join-Path $junctionRoot 'node_modules\version.txt') 'old-modules'
Assert-File (Join-Path $junctionRoot '.next\version.txt') 'old-build'
Write-Output 'PASS: all four exact original Next package junctions survive apply/rollback without traversal'

$externalRoot = New-Fixture 'external-next-junction'
$outsideTarget = Join-Path $fixtureBase 'outside-project-target'
$null = Add-NextJunction $externalRoot 'jsdom' '4cccfac9827ebcfe' $outsideTarget
$externalScript = Join-Path $externalRoot 'scripts\apply-security-update.ps1'
Expect-Failure { & $externalScript } 'Refusing a symbolic link/junction'
Assert-File (Join-Path $externalRoot 'node_modules\version.txt') 'old-modules'
Write-Output 'PASS: a correctly named Next junction targeting outside its project is refused'

$unexpectedRoot = New-Fixture 'unexpected-next-junction'
$null = Add-NextJunction $unexpectedRoot 'other-package' '0123456789abcdef'
$unexpectedScript = Join-Path $unexpectedRoot 'scripts\apply-security-update.ps1'
Expect-Failure { & $unexpectedScript } 'Refusing a symbolic link/junction'
Assert-File (Join-Path $unexpectedRoot '.next\version.txt') 'old-build'
Write-Output 'PASS: an unexpected package junction is refused even with a local target'

$candidateRoot = New-Fixture 'candidate-next-junction'
$null = Add-NextJunction $candidateRoot 'jsdom' '4cccfac9827ebcfe' '' 'scratch\security-20261028\.next-build'
$candidateScript = Join-Path $candidateRoot 'scripts\apply-security-update.ps1'
Expect-Failure { & $candidateScript } 'Refusing a symbolic link/junction'
Assert-File (Join-Path $candidateRoot '.next\version.txt') 'old-build'
Write-Output 'PASS: a candidate build junction is refused even when it matches the original-build exception'

$lockedRoot = New-Fixture 'identical-locked-package-files'
foreach ($name in @('package.json', 'package-lock.json')) {
    [IO.File]::WriteAllText((Join-Path $lockedRoot $name), '{"version":"1.0.1"}')
}
$lockedScript = Join-Path $lockedRoot 'scripts\apply-security-update.ps1'
$global:LockedPackageWriteRoot = $lockedRoot
$global:RejectedLockedPackageWrites = 0
try {
    & $lockedScript
} finally {
    $global:LockedPackageWriteRoot = ''
}
if ($global:RejectedLockedPackageWrites -ne 0) { throw 'Identical package files must not be opened for writing.' }
Assert-File (Join-Path $lockedRoot 'node_modules\version.txt') 'new-modules'
Assert-File (Join-Path $lockedRoot '.next\version.txt') 'new-build'
Assert-File (Join-Path $lockedRoot 'package.json') '{"version":"1.0.1"}'
Assert-File (Join-Path $lockedRoot 'package-lock.json') '{"version":"1.0.1"}'
Write-Output 'PASS: already matching package manifests are verified without writing locked files'

Write-Output "All isolated deployment tests passed. Fixtures retained at $fixtureBase"
