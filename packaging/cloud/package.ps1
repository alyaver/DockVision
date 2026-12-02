param(
  [Parameter(Mandatory = $true)]
  [string]$Destination,
  [string]$ZipPath
)
$ErrorActionPreference = 'Stop'
if ($ZipPath -and (Test-Path -LiteralPath $ZipPath)) { throw 'ZIP destination already exists.' }
& node (Join-Path $PSScriptRoot 'package.cjs') $Destination
if ($LASTEXITCODE -ne 0) { throw 'Cloud packaging failed.' }
if ($ZipPath) {
  Add-Type -AssemblyName System.IO.Compression
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $target = (Resolve-Path -LiteralPath $Destination).Path
  $archive = [System.IO.Compression.ZipFile]::Open([System.IO.Path]::GetFullPath($ZipPath), 'Create')
  try {
    foreach ($file in Get-ChildItem -LiteralPath $target -Recurse -File) {
      # ZIP paths must use forward slashes even when packaging on Windows.
      $entry = $file.FullName.Substring($target.Length + 1).Replace('\', '/')
      [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $entry) | Out-Null
    }
  } finally { $archive.Dispose() }
}