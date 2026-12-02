param([string]$Image = 'dockvision-execution:stage2-local')
$ErrorActionPreference = 'Stop'

# This entry point creates only disposable fixtures, never accepts live paths,
# never starts the Windows image, and never removes unrelated Docker resources.
$fixture = Join-Path ([System.IO.Path]::GetTempPath()) ('dockvision-image-smoke-' + [guid]::NewGuid().ToString('N'))
$shared = Join-Path $fixture 'shared'
$disk = Join-Path $fixture 'os'
New-Item -ItemType Directory -Path $shared, $disk | Out-Null
Set-Content -LiteralPath (Join-Path $shared 'packaging-smoke-marker') -Value 'disposable-packaging-fixture' -Encoding ASCII

# smoke.cjs uses an already-local tiny image for its daemon-side bind probe.
& docker image inspect alpine:latest --format '{{.Id}}' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Smoke prerequisite missing: pull alpine:latest explicitly, then retry.' }
& docker run --rm --pull never --network none --read-only --cap-drop ALL --security-opt no-new-privileges `
    --mount 'type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock,readonly' `
    --mount "type=bind,source=$shared,target=/data/shared" `
    --mount "type=bind,source=$disk,target=/data/os,readonly" `
    --env "DOCKVISION_VM_STORAGE_SOURCE=$disk" --env "DOCKVISION_VM_SHARED_SOURCE=$shared" `
    --env DOCKVISION_VM_PROJECT=dockvision-isolated-packaging `
    $Image node smoke.cjs
$code = $LASTEXITCODE
Write-Output "Disposable fixture retained for inspection: $fixture"
if ($code -ne 0) { throw "Execution image smoke failed (exit $code)." }