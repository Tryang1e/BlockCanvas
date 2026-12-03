param([string]$JavaExe = 'java')
$ErrorActionPreference = 'Stop'
# Reproducible official 26.3 assets. This downloads data only and never executes the client JAR.
$mapRepository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$mapAssetRoot = [IO.Path]::GetFullPath((Join-Path $mapRepository '.blockcanvas-map-cache/assets-source/26.3'))
if (-not $mapAssetRoot.StartsWith($mapRepository + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid asset root' }
New-Item -ItemType Directory -Force -Path $mapAssetRoot | Out-Null
$mapClient = Join-Path $mapAssetRoot 'client.jar'
$mapSha1 = 'E877B6A07ACD633FB3BB475002175CEC036E7B87'
if (-not (Test-Path -LiteralPath $mapClient) -or (Get-FileHash -LiteralPath $mapClient -Algorithm SHA1).Hash -ne $mapSha1) {
    Invoke-WebRequest -Uri 'https://piston-data.mojang.com/v1/objects/e877b6a07acd633fb3bb475002175cec036e7b87/client.jar' -OutFile $mapClient
}
if ((Get-Item -LiteralPath $mapClient).Length -ne 41483720 -or (Get-FileHash -LiteralPath $mapClient -Algorithm SHA1).Hash -ne $mapSha1) { throw 'Official client asset verification failed' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$mapArchive = [IO.Compression.ZipFile]::OpenRead($mapClient)
try {
    $mapCount = 0
    $mapTotal = 0L
    foreach ($mapEntry in $mapArchive.Entries) {
        if ($mapEntry.FullName -notmatch '^assets/minecraft/(textures|models|blockstates)/[a-z0-9_./-]+\.(png|mcmeta|json)$' -or $mapEntry.FullName -match '\.\.') { continue }
        $mapCount++
        $mapTotal += $mapEntry.Length
        if ($mapCount -gt 20000 -or $mapEntry.Length -gt 33554432 -or $mapTotal -gt 536870912) { throw 'Asset extraction limit exceeded' }
        $mapTarget = [IO.Path]::GetFullPath((Join-Path $mapAssetRoot $mapEntry.FullName))
        if (-not $mapTarget.StartsWith($mapAssetRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe asset path' }
        New-Item -ItemType Directory -Force -Path (Split-Path $mapTarget) | Out-Null
        [IO.Compression.ZipFileExtensions]::ExtractToFile($mapEntry, $mapTarget, $true)
    }
    Write-Output "Verified Minecraft 26.3 assets: $mapCount files. Run native-map-assets.mjs to prepare the texture atlas."
} finally { $mapArchive.Dispose() }

# 26.3 omits default block properties in saved palettes. The official registry report supplies them.
# Datagen is not a game server: it opens no game port, loads no worlds and needs no EULA acceptance.
$mapReport = Join-Path $mapAssetRoot 'generated/reports/blocks.json'
if (-not (Test-Path -LiteralPath $mapReport)) {
    $mapServer = Join-Path $mapAssetRoot 'server.jar'
    $mapServerSha1 = '33680F5F2AC32864D6D7CF5E56A705FDB3E05F4C'
    if (-not (Test-Path -LiteralPath $mapServer) -or (Get-FileHash -LiteralPath $mapServer -Algorithm SHA1).Hash -ne $mapServerSha1) {
        Invoke-WebRequest -Uri 'https://piston-data.mojang.com/v1/objects/33680f5f2ac32864d6d7cf5e56a705fdb3e05f4c/server.jar' -OutFile $mapServer
    }
    if ((Get-Item -LiteralPath $mapServer).Length -ne 62294556 -or (Get-FileHash -LiteralPath $mapServer -Algorithm SHA1).Hash -ne $mapServerSha1) { throw 'Official server registry verification failed' }
    Push-Location $mapAssetRoot
    try {
        & $JavaExe '-DbundlerMainClass=net.minecraft.data.Main' -jar $mapServer --reports --output (Join-Path $mapAssetRoot 'generated')
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $mapReport)) { throw 'Registry generation failed; use Java 25 with -JavaExe.' }
    } finally { Pop-Location }
}
Write-Output 'Official block defaults are ready. Texture preparation can now read omitted 26.3 block states correctly.'
