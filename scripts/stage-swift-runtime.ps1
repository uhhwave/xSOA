$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$bin = Join-Path $root 'bin'
New-Item -ItemType Directory -Force $bin | Out-Null

$swiftRoot = Join-Path $env:LOCALAPPDATA 'Programs\Swift'
$runtimeBin = Get-ChildItem (Join-Path $swiftRoot 'Runtimes') -Recurse -Directory -Filter 'bin' -ErrorAction SilentlyContinue |
  Sort-Object FullName -Descending | Select-Object -First 1
$swiftExe = Get-ChildItem (Join-Path $swiftRoot 'Toolchains') -Recurse -Filter 'swift.exe' -ErrorAction SilentlyContinue |
  Sort-Object FullName -Descending | Select-Object -First 1
if (-not $runtimeBin -or -not $swiftExe) { throw 'Swift toolchain/runtime not found' }

$env:PATH = "$($runtimeBin.FullName);$($swiftExe.Directory.FullName);$env:PATH"

Write-Host "Copying Swift runtime DLLs to $bin"
Get-ChildItem $runtimeBin.FullName -Filter '*.dll' | Copy-Item -Destination $bin -Force

Write-Host 'Building Swift release binaries'
Push-Location (Join-Path $root 'swift')
try {
  & $swiftExe.FullName build -c release
  if ($LASTEXITCODE -ne 0) { throw 'Swift build failed' }
  Copy-Item '.build\release\xsoa.exe' $bin -Force
  Copy-Item '.build\release\xsoa-manifest.exe' $bin -Force
  $bundle = '.build\release\xsoa_XSOACore.bundle'
  if (Test-Path $bundle) {
    Copy-Item $bundle (Join-Path $bin 'xsoa_XSOACore.bundle') -Recurse -Force
  }
}
finally { Pop-Location }

$trimmer = Join-Path $root 'bin\xsoa-trimmer.exe'
if (Test-Path $trimmer) { Write-Host "Trimmer already staged at $trimmer" }

Write-Host "Staged xsoa.exe and Swift runtime in $bin"
