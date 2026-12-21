$ErrorActionPreference = 'Stop'
$base = 'https://github.com/uhhwave/xSOA/releases/latest/download'
$manifest = Invoke-RestMethod "$base/manifest.json"
$asset = $manifest.assets.'windows-x86_64'
if (-not $asset) { throw 'No Windows release asset in manifest' }

$temp = Join-Path $env:TEMP "xsoa-install-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Force $temp | Out-Null
try {
  $archive = Join-Path $temp $asset.name
  Write-Host "Downloading $($asset.name)..."
  Invoke-WebRequest -Uri $asset.url -OutFile $archive
  $hash = (Get-FileHash $archive -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($hash -ne $asset.sha256.ToLowerInvariant()) { throw 'Checksum mismatch' }

  $install = Join-Path $env:LOCALAPPDATA 'xSOA'
  New-Item -ItemType Directory -Force $install | Out-Null
  Expand-Archive -LiteralPath $archive -DestinationPath $install -Force

  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if ($userPath -notlike "*$install*") {
    $newPath = if ([string]::IsNullOrEmpty($userPath)) { $install } else { "$userPath;$install" }
    [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
    Write-Host "Added $install to your user PATH."
  }

  Write-Host "xSOA installed to $install"
  Write-Host "Open a new terminal and run: xsoa apply"
}
finally {
  Remove-Item $temp -Recurse -Force -ErrorAction SilentlyContinue
}
