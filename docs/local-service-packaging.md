# Local execution service packaging: Stage 2

## Confirmed starting point

Stage 1 remains uncommitted. A local software-emulation smoke run
`run-1795843772789-a6efc4` has persisted completed metadata, one completed iteration,
`artifactsFinalized: true`, and screenshot/control-tree outputs. This confirms
local guest execution and saved results, not browser downloads, distributed
execution, packaging, or production acceptance.

The public React/Express application and PostgreSQL belong in Azure. The local
Docker service initiates authenticated outbound communication and owns the
Windows guest and detailed files. Online summaries remain accessible when the
device is offline; artifact delivery will be an authenticated temporary relay,
not permanent cloud artifact storage. Pairing and cloud transport are later work.

## Implemented first slice: read-only preflight

From the repository root:

```powershell
npm run preflight --workspace server
```

This loads the ignored `server/.env` and checks Docker's Linux x64 engine,
Compose availability, the selected Windows service configuration, and writable
bind-mount declarations for `WindowsVm/OS` and `WindowsVm/shared`. It validates
software-fallback settings when selected. Failures produce exit code 1 with
sanitized messages. It does not print the environment or raw Docker errors.

Passing means only these configuration checks passed. It does not prove actual
filesystem permissions, disk capacity, virtualization-device access, an interactive
guest session, agent readiness, or cloud connectivity. Hardware mode explicitly
leaves KVM/TUN availability unverified. The command does not start containers,
recover runs, schedule retention, pull images, or write shared storage.

See [software-emulation validation](windows-software-validation.md) for the
opt-in fallback already validated locally. Software emulation is not a general
Windows/Docker performance guarantee.

## Implemented second slice: execution-only entry point

`server/execution/service.js` composes the existing local execution adapter without
the HTTP application, PostgreSQL, session maintenance, or SMTP. Importing the
entry point is inert. Explicit startup loads `server/.env`, runs preflight, then
starts the adapter's existing pointer-led recovery and retention scheduler. Failed
preflight prevents construction; failed startup requests maintenance rollback.

The opt-in command, from the repository root, is:

```powershell
npm run start:execution --workspace server
```

**Do not run this alongside `npm run dev` or another execution process using the
same physical shared directory.** Updated composition roots claim cooperative
process-lifetime ownership; older processes do not participate. Preflight alone
does not establish exclusive ownership. Starting this
service requests real recovery and retention; it is not a read-only diagnostic.
It exposes no HTTP listener, command API, pairing, or cloud transport, so it cannot
yet accept website launches. The existing development command is unchanged.

On SIGINT/SIGTERM, the CLI requests maintenance stop once, then exits its own
process. It never stops the VM, cancels guest work, or clears the active pointer.
This is **not a supervisor drain**: the current adapter's `stop()` clears its
maintenance timer but does not abort in-flight recovery, cleanup, or supervision.
Programmatic callers of `startExecutionService().close()` receive only that
maintenance-stop guarantee; the CLI's process exit ends remaining host work.
Subsequent startup uses existing durable recovery, not automatic replay of guest
scripts. Safe active-run update/rollback remains a packaging verification gate.

Validation uses injected lifecycle dependencies, plus the real adapter with
stubbed recovery/retention in a separate process that rejects web/database/mail
imports. No standalone service was started against live storage. This proves the
composition boundary, not production installation, guest recovery, or packaging.

## Implemented third slice: local validation image and path mapping

See [execution validation package](../packaging/execution/README.md) for build,
isolated smoke commands, security limitations, and explicit daemon-host paths.
The local image contains only `check-disk-space` and `dotenv` as npm dependencies.
The unused frontend-icon import was removed from the run store so no frontend
workspace dependency is needed. Launch and run stores now both honor
`DOCKVISION_SHARED_ROOT`; VM diagnostics honor it as well, with configurable
Compose and process-visible disk directories. Existing defaults are unchanged.

Docker socket access, host bind reads, daemon-side sibling binds, real adapter
construction, and service startup/SIGTERM shutdown passed against disposable
directories. No live run directory or guest disk was mounted by validation. This
does not verify active-run shutdown or guest boot. The image is local only.

## Remaining implementation gates (updated)

1. **Execution lifecycle hardening:** cooperative process-lifetime startup
   ownership is implemented; see [ownership review](execution-ownership.md).
   Continuous fencing and controlled supervisor shutdown remain unimplemented.
   Do not expose an unauthenticated command API as a placeholder for pairing.
2. **Docker engine access hardening:** local socket access was verified from the
   validation image on this host. A socket grants broad engine authority;
   never publish it over TCP or expose it to browser clients. Do not assume a
   Windows named pipe is usable inside a Linux container. Validate with an isolated
   probe, not a second supervisor attached to live run storage.
3. **Host/container path mapping:** the validation package separates these paths;
   fresh installation and live adoption are not yet verified. The daemon resolves bind sources, not
   the service container. Define host source paths separately from service-visible
   paths, or use deliberately shared named volumes in a new-install package.
   Preserve existing disks and require explicit migration before changing roots.
   Keep one execution process per physical shared root. Do not infer that a
   filename override alone solves storage mapping.
4. **Release build:** the dedicated locked install builds and constructs the real
   adapter without web/database/mail dependencies. Base digests are pinned. Release
   versioning, vulnerability review, and registry publication remain separate gates.
5. **Persistence and setup:** provide versioned images plus a downloadable package
   with setup checks; no user Git, Node, or PostgreSQL installation. Keep runtime
   assets separate from mutable run storage so volume mounts do not hide required
   agent files. Check CPU, memory, disk, engine, ports, and guest shared-folder
   access. Fail with actionable messages without deleting existing state.
6. **Lifecycle and updates:** test idle and active-run service restarts, uncertain
   admission responses, duplicate instance prevention, cancellation, safe recovery,
   and rollback using disposable storage. Service updates must not recreate guest
   disks or silently upgrade guest-installed dependencies. Routine validation must
   not start retention or recovery against live data.
7. **Distribution:** keep consuming the public `alyaver` Windows image for now.
   Publishing the service image and changing hardcoded registry ownership require
   a deliberate release decision. Do not trigger existing publishing workflows as
   part of local validation. Exclude credentials, disks, runs, artifacts, reports,
   and private environment files from image build contexts.

## Subsequent milestones

After packaging works on a separate Windows PC: device pairing and revocation,
authenticated outbound transport, durable command deduplication and reconnect,
central summaries, and temporary artifact relay. Then plan Azure App Service,
PostgreSQL, HTTPS/session configuration, secret management, migrations, backup,
cost controls, public onboarding, and rollback. No Azure resources are provisioned
by Stage 2. The first distributed acceptance test remains website → Azure →
separate PC → Windows guest → progress and summary returned to Azure.