# Execution validation package (not a release)

This package has no account database, website, pairing, or command listener. It is
not production onboarding. Do not start it against the same physical shared root
as any development backend or another supervisor. Updated composition roots use a
cooperative process-lifetime ownership guard, but older processes and direct
adapter users bypass it. See [ownership review](../../docs/execution-ownership.md).

## Maintainer build and isolated validation

From the repository root, with Docker Desktop running Linux x64 containers:

```powershell
docker build -f packaging/execution/Dockerfile -t dockvision-execution:stage2-local .
./packaging/execution/smoke.ps1
```

The smoke script requires an already-local `alpine:latest` image for a tiny
daemon-side mount probe (`docker pull alpine:latest` if absent). It never pulls or
starts the Windows image. It creates unique temporary directories, checks the
image's dependency boundary, verifies daemon bind paths using the tiny sibling
container, starts the service against that disposable empty share, verifies a
second start is rejected, and sends SIGTERM. Orderly exit must remove ownership.
Fixtures are retained for inspection; probe containers use `--rm`.
Routine server tests do not run Docker or this script.

The image uses digest-pinned Node and Docker CLI bases plus a dedicated npm lock.
The Dockerfile-specific allowlist excludes private environment files, databases,
host dependencies, VM disks, shared run files, reports, and Git history. The root
workspace lock is not changed by this build. Guest setup assets remain in the
existing versioned Windows image's OEM bundle; this service image neither copies
nor overwrites the shared guest runtime.

## Explicit storage mapping (manual validation only)

The packaged `windows.yml` is a standalone **software-emulation** VM description,
not an override to merge with the repository's hardware Compose file. It requires:

- `DOCKVISION_VM_PROJECT`: exact intended Compose project, verified before use.
- `DOCKVISION_VM_STORAGE_SOURCE`: absolute existing daemon-host disk directory.
- `DOCKVISION_VM_SHARED_SOURCE`: absolute existing daemon-host shared directory.

On Windows use forward-slash drive paths, for example `C:/DockVision/OS` and
`C:/DockVision/shared`. These are not `/data/os` and `/data/shared`: those are
service-visible mount destinations. Relative paths, substituted empty folders,
or a different project are not an adoption strategy. Confirm the current container
mounts, project labels, disk backups, and that no backend is running before any
live adoption. The templates preserve `container_name: windows`; they cannot
provision a second guest alongside an existing container with that name.

After setting those environment variables, this is read-only configuration
validation; it does not start either service:

```powershell
docker compose -f packaging/execution/compose.yml config --quiet
docker compose -f packaging/execution/windows.yml config --quiet
```

`compose.yml` defines only the execution service, without PostgreSQL or exposed
ports. It requires a locally built image and existing bind paths, disables
automatic restart, and uses a read-only root filesystem. It is intentionally not
started automatically. The disk is read-only inside the service, but remains
writable by the Windows container when explicitly started by the existing VM
adapter. The shared directory must be writable for normal lifecycle persistence.

## Security and outstanding gates

The service runs as root to reach Docker Desktop's socket. **A read-only socket
mount does not make the Docker API read-only.** The service can control the engine
and launch containers with host mounts. Dropped capabilities and a read-only root
filesystem do not remove that authority. Do not expose the socket over TCP, ship
untrusted service images, or present this service as a host security sandbox.

The validation completed on the development host, not on a second Windows PC.
Guest startup, fresh OEM installation, software-emulation performance, shared-folder
availability, active-run restarts, disk-preserving updates, and stronger fencing
remain release gates. No automatic installer, adoption, upgrade, image publication,
health protocol, pairing, relay, or Azure resources are provided here.