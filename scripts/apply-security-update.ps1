# Run only after the staging build/tests and the relocated production smoke test pass.
# This script never stops or starts a server. Stop the :3000 server first, apply,
# then run npm run start in the operating console. Use -Rollback before restarting
# if the new deployment must be reverted. Keep this recovery directory intact.
[CmdletBinding()]
param([switch]$Rollback)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$projectRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot)).TrimEnd('\')
$stageRoot = Join-Path $projectRoot 'scratch\security-20261028'
$recoveryRoot = Join-Path $projectRoot 'scratch\security-20261028-rollback'
$statePath = Join-Path $recoveryRoot 'deployment-state.json'
$moveRecords = [Collections.Generic.List[object]]::new()
$changedPackages = [Collections.Generic.List[object]]::new()

function Assert-WorkspacePath([string]$Path) {
    $absolute = [IO.Path]::GetFullPath($Path)
    if (-not $absolute.StartsWith($projectRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing a path outside the project: $absolute"
    }
    $ancestor = $absolute
    while ($ancestor -and $ancestor.Length -ge $projectRoot.Length) {
        if (Test-Path -LiteralPath $ancestor) {
            $item = Get-Item -LiteralPath $ancestor -Force
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "Refusing a symbolic link/junction: $ancestor"
            }
        }
        if ($ancestor -eq $projectRoot) { break }
        $ancestor = Split-Path -Parent $ancestor
    }
    return $absolute
}

function Test-OriginalNextJunction($Entry, [string]$BuildRoot) {
    if (-not $Entry.PSIsContainer -or $Entry.LinkType -ne 'Junction') { return $false }
    $relative = $Entry.FullName.Substring($BuildRoot.Length + 1).Replace('\', '/')
    if ($relative -cnotmatch '^node_modules/(?<package>jsdom|sharp|@prisma/client|@libsql/client)-[0-9a-f]{16}$') {
        return $false
    }
    $packagePath = $Matches['package'].Replace('/', '\')
    $targets = @($Entry.Target)
    if ($targets.Count -ne 1 -or [string]::IsNullOrWhiteSpace([string]$targets[0])) { return $false }
    $target = [string]$targets[0]
    if (-not [IO.Path]::IsPathRooted($target)) { return $false }
    $expected = [IO.Path]::GetFullPath((Join-Path $projectRoot ('node_modules\' + $packagePath)))
    $actual = [IO.Path]::GetFullPath($target).TrimEnd('\')
    return $actual.Equals($expected, [StringComparison]::OrdinalIgnoreCase)
}

function Assert-OrdinaryTree([string]$Path, [switch]$AllowOriginalNextJunctions) {
    $absolute = Assert-WorkspacePath $Path
    if ($AllowOriginalNextJunctions -and
        $absolute -ne (Join-Path $projectRoot '.next') -and
        $absolute -ne (Join-Path $recoveryRoot '.next')) {
        throw 'Next junction exceptions are restricted to the original build and its recovery copy.'
    }
    if (-not (Test-Path -LiteralPath $absolute -PathType Container)) {
        throw "Required directory is missing: $absolute"
    }
    # Walk one level at a time so a junction is rejected before being traversed.
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push($absolute)
    while ($pending.Count -gt 0) {
        foreach ($entry in Get-ChildItem -LiteralPath $pending.Pop() -Force) {
            if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                # Older Next output contains four generated package junctions.
                # Validate their exact destination, then skip them without traversal.
                if ($AllowOriginalNextJunctions -and (Test-OriginalNextJunction $entry $absolute)) { continue }
                throw "Refusing a symbolic link/junction in deployment files: $($entry.FullName)"
            }
            if ($entry.PSIsContainer) { $pending.Push($entry.FullName) }
        }
    }
}

function Assert-ServerStopped {
    $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction Stop |
        Where-Object { $_.LocalPort -eq 3000 })
    if ($listeners.Count -gt 0) {
        throw 'Port 3000 is still listening. Stop the operating web server yourself before running this script.'
    }
}

function Get-CheckedHash([string]$Path) {
    $absolute = Assert-WorkspacePath $Path
    if (-not (Test-Path -LiteralPath $absolute -PathType Leaf)) {
        throw "Required file is missing: $absolute"
    }
    return (Get-FileHash -LiteralPath $absolute -Algorithm SHA256).Hash
}

function Move-Checked([string]$Source, [string]$Destination) {
    $sourcePath = Assert-WorkspacePath $Source
    $destinationPath = Assert-WorkspacePath $Destination
    if (Test-Path -LiteralPath $destinationPath) {
        throw "Refusing to overwrite an existing destination: $destinationPath"
    }
    Assert-ServerStopped
    Move-Item -LiteralPath $sourcePath -Destination $destinationPath
    $moveRecords.Add([pscustomobject]@{ Source = $sourcePath; Destination = $destinationPath })
}

function Copy-Checked([string]$Source, [string]$Destination) {
    $sourcePath = Assert-WorkspacePath $Source
    $destinationPath = Assert-WorkspacePath $Destination
    Copy-Item -LiteralPath $sourcePath -Destination $destinationPath -Force
}

Assert-ServerStopped
$null = Assert-WorkspacePath $stageRoot
$null = Assert-WorkspacePath $recoveryRoot
$liveModules = Join-Path $projectRoot 'node_modules'
$liveBuild = Join-Path $projectRoot '.next'
$stageModules = Join-Path $stageRoot 'node_modules'
$stageBuild = Join-Path $stageRoot '.next-build'
$oldModules = Join-Path $recoveryRoot 'node_modules'
$oldBuild = Join-Path $recoveryRoot '.next'
$packageNames = @('package.json', 'package-lock.json')

if ($Rollback) {
    $null = Get-CheckedHash $statePath
    $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    if ($state.Status -ne 'Applied') { throw 'Only a completed deployment can be rolled back with -Rollback.' }
    foreach ($directory in @($liveModules, $liveBuild, $oldModules, $oldBuild)) {
        Assert-OrdinaryTree $directory -AllowOriginalNextJunctions:($directory -eq $oldBuild)
    }
    foreach ($destination in @($stageModules, $stageBuild)) {
        if (Test-Path -LiteralPath $destination) { throw "Recovery destination already exists: $destination" }
    }
    foreach ($package in $state.Packages) {
        $current = Join-Path $projectRoot $package.Name
        $original = Join-Path $recoveryRoot $package.BeforeFile
        $candidate = Join-Path $recoveryRoot $package.CandidateFile
        if ((Get-CheckedHash $current) -ne $package.CandidateHash -or
            (Get-CheckedHash $original) -ne $package.BeforeHash -or
            (Get-CheckedHash $candidate) -ne $package.CandidateHash) {
            throw "Package files changed after deployment; preserving user changes. Review $($package.Name) before rollback."
        }
    }
} else {
    if (Test-Path -LiteralPath $recoveryRoot) { throw 'The recovery directory already exists. Review it before another deployment.' }
    foreach ($directory in @($liveModules, $liveBuild, $stageModules, $stageBuild)) {
        Assert-OrdinaryTree $directory -AllowOriginalNextJunctions:($directory -eq $liveBuild)
    }
    foreach ($manifest in @('prerender-manifest.json', 'routes-manifest.json', 'required-server-files.json', 'server\app-paths-manifest.json')) {
        $manifestPath = Join-Path $stageBuild $manifest
        $null = Get-CheckedHash $manifestPath
        $null = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    }
    $buildIdPath = Join-Path $stageBuild 'BUILD_ID'
    $null = Get-CheckedHash $buildIdPath
    if ([string]::IsNullOrWhiteSpace((Get-Content -LiteralPath $buildIdPath -Raw))) { throw 'The staging BUILD_ID is empty.' }
    $packages = foreach ($name in $packageNames) {
        $beforeFile = $name -replace '\.json$', '.before.json'
        $candidateFile = $name -replace '\.json$', '.candidate.json'
        $atApplyFile = $name -replace '\.json$', '.at-apply.json'
        $beforeHash = Get-CheckedHash (Join-Path $stageRoot $beforeFile)
        $candidateHash = Get-CheckedHash (Join-Path $stageRoot $name)
        $currentHash = Get-CheckedHash (Join-Path $projectRoot $name)
        if ($currentHash -ne $beforeHash -and $currentHash -ne $candidateHash) {
            throw "Package file has user changes outside this update; refusing to overwrite $name."
        }
        [pscustomobject]@{
            Name = $name; BeforeFile = $beforeFile; CandidateFile = $candidateFile; AtApplyFile = $atApplyFile
            BeforeHash = $beforeHash; CandidateHash = $candidateHash; AtApplyHash = $currentHash
        }
    }
    $state = [pscustomobject]@{ Status = 'Prepared'; Packages = @($packages) }
    $null = New-Item -ItemType Directory -Path $recoveryRoot
    foreach ($package in $state.Packages) {
        Copy-Checked (Join-Path $stageRoot $package.BeforeFile) (Join-Path $recoveryRoot $package.BeforeFile)
        Copy-Checked (Join-Path $stageRoot $package.Name) (Join-Path $recoveryRoot $package.CandidateFile)
        Copy-Checked (Join-Path $projectRoot $package.Name) (Join-Path $recoveryRoot $package.AtApplyFile)
    }
    $state | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $statePath -Encoding UTF8
}

try {
    if ($Rollback) {
        Move-Checked $liveModules $stageModules
        Move-Checked $liveBuild $stageBuild
        Move-Checked $oldModules $liveModules
        Move-Checked $oldBuild $liveBuild
    } else {
        Move-Checked $liveModules $oldModules
        Move-Checked $liveBuild $oldBuild
        Move-Checked $stageModules $liveModules
        Move-Checked $stageBuild $liveBuild
    }
    foreach ($package in $state.Packages) {
        $current = Join-Path $projectRoot $package.Name
        $expected = if ($Rollback) { $package.CandidateHash } else { $package.AtApplyHash }
        $replacementFile = if ($Rollback) { $package.BeforeFile } else { $package.CandidateFile }
        $replacementHash = if ($Rollback) { $package.BeforeHash } else { $package.CandidateHash }
        if ((Get-CheckedHash $current) -ne $expected) { throw "Concurrent edit detected; preserving $($package.Name)." }
        $replacement = Join-Path $recoveryRoot $replacementFile
        if ((Get-CheckedHash $replacement) -ne $replacementHash) { throw "Recovery snapshot changed: $replacementFile" }
        # Editors can memory-map package files on Windows. If the verified bytes
        # already match, no write (and therefore no package undo) is necessary.
        if ($replacementHash -eq $expected) { continue }
        Copy-Checked $replacement $current
        $undoFile = if ($Rollback) { $package.CandidateFile } else { $package.AtApplyFile }
        $changedPackages.Add([pscustomobject]@{ Current = $current; WrittenHash = $replacementHash; UndoFile = $undoFile })
    }
    $state.Status = if ($Rollback) { 'RolledBack' } else { 'Applied' }
    $state | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $statePath -Encoding UTF8
} catch {
    $deploymentError = $_
    # Undo only operations completed by this invocation. Never remove a directory
    # and never overwrite a package file edited after our own write.
    Assert-ServerStopped
    for ($index = $changedPackages.Count - 1; $index -ge 0; $index--) {
        $change = $changedPackages[$index]
        if ((Get-CheckedHash $change.Current) -eq $change.WrittenHash) {
            Copy-Checked (Join-Path $recoveryRoot $change.UndoFile) $change.Current
        } else {
            Write-Warning "Preserved a concurrent package edit: $($change.Current)"
        }
    }
    for ($index = $moveRecords.Count - 1; $index -ge 0; $index--) {
        $move = $moveRecords[$index]
        $sourcePath = Assert-WorkspacePath $move.Destination
        $destinationPath = Assert-WorkspacePath $move.Source
        if (Test-Path -LiteralPath $destinationPath) { throw "Recovery path is occupied; files preserved at $sourcePath. Original failure: $deploymentError" }
        Move-Item -LiteralPath $sourcePath -Destination $destinationPath
    }
    throw $deploymentError
}

Write-Host "Deployment state: $($state.Status). Recovery files: $recoveryRoot"
if ($Rollback) {
    # The old package.json can predate the runtime launcher; keep patched Node
    # even when reverting the dependency/build generation.
    Write-Host 'No server was started. Run: npm run start'
} else {
    Write-Host 'No server was started. From the project directory, run npm run start in the operating console.'
}
Write-Host 'If NEXT_DIST_DIR is set in that console, clear it first so production serves .next.'
