# Unified launch admission (Ticket 3)

## Scope and entry points

**Restricted cloud staging:** `server/cloud/index.js` does not use local execution.
After the separate staging-access gate, `/api/runs`, `/api/docker`,
`/api/windows-vm`, and `/api/storage` return HTTP 503 with
`{success:false, code:"EXECUTION_NOT_CONFIGURED", message, fieldErrors:[]}`.
State-changing requests first require the configured same-origin `Origin` header.
No task is accepted, no VM is started, and no cloud-local history is fabricated.
This is not a readiness response and the client must not automatically retry it.
Local startup and the admission contract below remain unchanged. See
[Azure staging](azure-staging.md) for deployment scope and restrictions.

`POST /api/runs/start` and the compatibility URLs `/api/runs/start2` and
`/api/docker/start-smoke` delegate to the same service. All require the handbook
request body, including explicit `executionMode: "builtin" | "custom"`.
All run endpoints also require a current server-side session. New run ownership
comes from that session and is stored as `ownerUserId` in `meta.json`; client-
supplied ownership fields are rejected.
Legacy URLs are supported; inference from old request bodies is not.
Ticket 8 must update the UI request construction. This change does not implement
guest execution (Ticket 4), supervision/recovery (Ticket 5), or history (Ticket 7).

The existing `readTestScript({fileName, content})` validator was integrated from
DOCKV-289 commit `84d63abbb6f20479f9297b74d1535b95db9b7a59`, without merging its
route/store/worker changes. Local compatibility additions normalize legacy
`targetApp` and demo top-level named-control percentages. Coordinate imports
remain subject to guest/window bounds checks in the worker. Coordinate this file
with the Ticket 1 author when merging; do not introduce a parallel validator.

## Admission

1. Validate the request, built-in plan or custom JSON, and resolve run options.
2. Acquire the process-local admission queue for the shared directory.
3. Reject an active or indeterminate run without altering its files.
4. Check the guest container and a fresh, idle agent heartbeat.
5. Request the terminal-run retention hook. Until per-user ownership scope is available, the hook skips destructive cleanup rather than pruning the shared run directory globally.
6. Write inputs, metadata (including container ID), task, and initial log.
7. Write a temporary pointer in `active`, then rename it to `current-run.json`.
8. Return 202 with `{success:true, runId, containerId}`.

Publication is the commit point; no fallible work is awaited after it. Preparation
failure removes the unpublished run folder and temporary pointer where possible,
without clearing the previous pointer. Rename behavior is covered using the local
Windows filesystem; deployments using different/network filesystems must verify
their rename guarantees. This is atomic visibility, not a power-loss durability
guarantee.

## Terminal history retention

When Task 317 provides a safe per-user ownership scope, retention keeps at most 30 terminal runs for that user. A terminal run becomes age-eligible at 720 elapsed hours from its authoritative terminal completion timestamp. Count and age eligibility apply independently. Terminal runs without a valid completion timestamp are preserved and excluded from count ordering until their completion time can be established reliably.

The backend requests the same retention mechanism after terminal completion, before a new run is admitted, once at startup, and once per minute while it remains running. Cleanup runs do not overlap. Each pass groups only Task 317 runs with a persisted positive numeric `ownerUserId` and applies retention independently within that owner scope. Ownerless or malformed legacy records are excluded and preserved. Cleanup failures do not block backend startup, guest recovery, admission, or a persisted terminal result, and a failure for one owner does not prevent another owner scope from being processed.

The authenticated run-history API exposes exact-confirmation deletion of one authorized confirmed terminal run. It derives ownership from the current session, requires the raw confirmation text `CONFIRM`, rejects active, indeterminate, and non-terminal records, and removes that run directory. If `active/current-run.json` still points to the deleted terminal run, deletion clears that stale pointer; a pointer for another run is preserved. Exported copies outside the run directory are preserved.

On Windows, replacement of an existing pointer can fail with `EPERM` on the
VM-shared directory even when first publication succeeds. `publishPointer` tries
rename first, then uses Windows `File.Replace` through a noninteractive PowerShell
helper for permission/existing-destination errors. Paths are passed through
environment variables, not interpolated code. It never unlinks the old pointer
first. Backup cleanup after successful replacement is best-effort. Regression
tests exercise the real Windows fallback and preservation on replacement failure.

**Deployment constraint:** one backend process per physical shared directory.
The queue is shared across service instances and aliases in that process, not
across processes or directory aliases/symlinks. The local API composition root and
standalone execution entry point now claim `.dockvision-execution-owner.json` in
the real shared directory using exclusive creation before starting execution.
Only one participating process may own that directory. This is a cooperative
local-filesystem startup guard, not distributed locking or per-operation fencing.
Direct adapter/store consumers and older processes do not participate.

Ownership lasts until process exit, including after maintenance/listener close
and failed startup after claiming. Exit cleanup removes only the unchanged record
written by that process. A crash, forced kill, failed write, or cleanup failure
may leave a record behind. Any existing record (including malformed/empty records)
blocks startup. There is no PID/age-based takeover and no automatic stale removal.
See [execution ownership](execution-ownership.md) for operator review and limits.
Ticket 5 must still coordinate pointer/lifecycle writes with admission.

For isolated verification and service packaging, `DOCKVISION_SHARED_ROOT` selects
the same shared root for launch publication, readiness, history, and recovery.
Set it before importing execution modules. `DOCKVISION_VM_ROOT` selects the local
Compose configuration directory; `DOCKVISION_VM_OS_ROOT` selects its process-visible
disk directory. Packaged Compose separately requires daemon-host bind sources and
an explicit `DOCKVISION_VM_PROJECT`. These path settings do not migrate data or
replace the cooperative ownership guard; repository-local defaults remain unchanged.

## State and readiness

A terminal `result.json` is authoritative. In its absence, matching terminal
metadata and task state permit admission. Otherwise the active pointer blocks,
including queued/running/cancelling, missing records, and inconsistent state.
Unreadable pointers/records fail closed. Launch admission never declares stale
work failed or cancels queued work. Ticket 5 owns recovery and final outcomes.

If the guest agent restarts after claiming a task but before publishing its
`result.json`, the persisted task remains `running`. The restarted agent does not
re-execute that task because its earlier GUI or uploaded-runner side effects cannot
be determined safely. It publishes a terminal `failed` result with an interruption
diagnostic, or `cancelled` when a matching cancellation request already exists.
An existing terminal result is preserved for the backend supervisor to consume.

The default readiness adapter checks a running container with a resolved ID and
an idle agent with no run ID. Heartbeat freshness uses host-observed modification
time and the existing maximum of 60 seconds or three reported heartbeat intervals.
The supported Compose service pulls the versioned public image
`ghcr.io/alyaver/dockvision-windows-base:0.1.0`. Maintainers build that image from
`WindowsVm/Dockerfile.dockvision`; normal setup does not build it locally. On a new
Windows installation, the base image's OEM `install.bat` hook runs DockVision's
guest preparer automatically. The preparer installs or repairs the Python runtime,
deploys the long-lived Python agent, replaces the single `DockVisionAgent` Task
Scheduler registration, and starts it. The task uses restart-on-failure, no
execution time limit, and `IgnoreNew` instance handling. Subsequent starts use that
persistent registration and do not require manual installation. Pulling a newer
container image does not upgrade dependencies inside an existing persistent
`WindowsVm/OS` guest disk; versioned guest dependency migration is outside this
contract.

The preparer writes `guest-preparation.json` in the shared root with schema version
1 and state `preparing`, `ready`, or `failed`. `GUEST_PREPARING` is a retryable 409.
`GUEST_PREPARATION_FAILED` is a non-retryable 409 whose message identifies the
failed preparation step. A `ready` preparation status is not launch readiness:
admission still requires the fresh, idle heartbeat described below. Existing guest
installations that predate the status file remain compatible because heartbeat
readiness is authoritative.
If the container is missing or stopped, admission calls the existing VM startup
service and returns `409 GUEST_STARTING`, asking the user to retry after boot.
The confirmation page handles readiness-only 409 responses, including
`GUEST_PREPARING`, automatically at three-second intervals for up to five minutes,
displaying progress and preserving the request. It stops after acceptance,
validation/conflict/startup/preparation failure, or an uncertain network response.
Individual HTTP attempts time out after 30 seconds;
an uncertain outcome is never automatically resent. Leaving the page aborts
further attempts, not any run already accepted by the backend. Full mode/settings
selection remains Ticket 8 work; the current upload flow explicitly uses custom.
No task is queued during startup. Startup errors return `409 GUEST_START_FAILED`.
The existing VM-start endpoint remains available. Heartbeats predating the
container's reported start time are rejected. Missing,
unreadable, stale, or busy heartbeat returns a useful 409. This is a pre-publication
readiness snapshot, not a guarantee that the guest cannot fail afterward.

## Stored handoff

Both envelopes contain `runId`, `taskId`, `status: "queued"`, `createdUtc`, and
resolved `runOptions`:

- `iterations`: integer 1–30, default 1.
- `captureIntervalSeconds`: 5/10/30/60, default 5.
- `iterationTimeoutSeconds`: positive safe integer, default 300.

Built-in: `taskType: "task_sequence"`, with normalized plan as `payload`, including
`payload.tasks`. `task-plan.json` stores that same normalized plan.

Custom: `taskType: "script_runner"`, with `payload.runnerPath`, `configPath`,
`runnerScriptLanguage`, `runnerScriptName`, and `configFileName`. Paths are relative
to the run directory. Canonical files are `uploaded-runner.py` or
`uploaded-runner.ps1` and `uploaded-task-plan.json`. Runner and configuration text
are preserved; custom JSON does not pass through the built-in validator.

Both modes preserve submitted configuration text in `uploaded-config.json` and
write `meta.json`, `task.json`, `logs/task.log`, and output directories. Metadata
includes the authenticated owner, execution mode, resolved options,
input paths, and timestamps for later history/supervisor work. Request-supplied
`taskType`, `payload`, and ownership fields are rejected. History, status,
cancellation, and run-file access return only records owned by the authenticated
user. Legacy ownerless records remain stored but are inaccessible to accounts.

The guest publishes `artifactsFinalized: true` only after terminal task state and
the final task-log write are complete. Built-in execution is synchronous for this
purpose. A custom runner must report a process exit or confirmed process-tree
termination; otherwise the terminal result remains available for status and
diagnostics, but artifact export remains pending. Interrupted running tasks are
not re-executed and do not claim artifact finalization.

## Errors and verification

Errors have `{success:false, code, message, fieldErrors:[]}`; validation errors
identify fields. Active conflicts include `activeRunId`. Invalid requests return
400; admission/readiness conflicts return 409; unexpected storage errors return
500. Parser size limits retain Express's existing default and return structured
413 errors when exceeded.

Run `npm test -w server` from the repository root. Tests start a local HTTP listener
on an ephemeral port, use temporary storage and stub readiness, inspect envelopes,
and test malformed input, aliases, concurrency, blocked states, and injected write
and rename failures. The readiness adapter is separately tested with a stubbed VM
status source. No tests start Docker, execute uploaded code, or publish to the live
guest share. Node's built-in test runner is used; no test dependency was added.

## Account deletion boundary (DOCKV-312)

Account deletion is accepted only after the current password and exact `CONFIRM`
text are verified. The server records a durable deletion job and changes the
account to a deletion-restricted state. While that state is active, authenticated
requests are limited to deletion status/resume and logout; launch admission also
checks the account state immediately before readiness and publication.

Owned filesystem runs are requested to cancel first. Cleanup removes an owned run
only after its aggregate status is terminal. Ownerless legacy runs and runs owned
by another account are preserved. Cleanup is retry-safe for completed run-folder
removal and records a failed/pending job when a run has not reached a terminal
state. Existing databases must apply the applicable numbered migrations in `server/db`.

The current implementation does not provide distributed locking across multiple
backend processes, and it does not prove guest process termination beyond the
existing durable terminal run state. Deployments must continue to use the
single-process/shared-root constraint until a stronger cross-process fencing
mechanism is implemented.