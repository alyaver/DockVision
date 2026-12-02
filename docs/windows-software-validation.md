# Windows VM software-emulation validation

This opt-in fallback keeps `ghcr.io/alyaver/dockvision-windows-base:0.1.0`
and the existing `WindowsVm/OS` and `WindowsVm/shared` bind mounts. It sets
`KVM=N` and `NETWORK=user` and does not request KVM, TUN, or NET_ADMIN.
Software emulation is slow; boot, GUI automation, networking, and shared-folder
access still require live verification. This is not a production support claim
for all Windows/Docker Desktop installations.

## Select and validate

Set this in your ignored `server/.env`, then restart the backend when safe:

```env
DOCKVISION_VM_COMPOSE_FILE=docker-compose.software.yml
```

Relative values resolve from `WindowsVm`; absolute Compose file paths are also
accepted. Without the setting, the existing hardware-accelerated configuration
remains the default. Do not change the setting while a run is active.

From the repository root, validate without starting a container:

```powershell
docker compose -f WindowsVm/docker-compose.software.yml config --quiet
```

Use the software file **alone**, not combined with the original using two `-f`
arguments: merging can retain the original device mappings. Both configurations
use the same Compose directory/project and container name; do not run them in
parallel or use different project names against the same VM disk.

## Controlled startup (changes container state)

Only after confirming there is no active guest work and authorizing recreation:

```powershell
docker compose -f WindowsVm/docker-compose.software.yml up -d windows
```

This can recreate an existing container and pulls the configured image. The
mounts reuse the existing disk and detailed run files; no storage deletion or
reset is part of this procedure. Do not use `down -v`, prune storage, delete
`OS/data.img`, or manually clear active pointers to force a launch.

Inspect status and bounded logs, then confirm a heartbeat whose host modification
time is after the current container start and is fresh, idle, and has no run ID.
Missing preparation status is compatible with older guests; a preparation file
alone does not prove readiness. Inspect the pointed run's durable state before
launching a designated disposable test. Never infer that an old pointer is safe
to remove from its age alone.

Pulling the image does not upgrade the guest agent inside an existing VM disk.
Verify guest shared-folder access and actual execution separately. Slow boot may
exceed the existing UI readiness timeout; do not change timeouts or retry uncertain
launch requests merely to obtain a passing result.

To return to the default configuration, remove the environment setting and use
the original Compose file only on a host providing its required devices, with no
active work and explicit authorization for any container recreation.