# Execution directory ownership

The local API (`server/index.js`) and standalone service
(`server/execution/service.js`) claim the selected shared directory before starting
execution. The API claims before loading database/API dependencies or listening;
the standalone service first runs read-only preflight, then claims before
constructing the adapter. Merely importing either entry point remains inert.

## Behavior

- Exclusive creation of `.dockvision-execution-owner.json` admits one cooperating
  process on the supported local filesystem. The directory is resolved through
  `realpath`; directory aliases on that filesystem share the same record.
- The record holds schema version, a random token, diagnostic PID, and UTC start
  time. PID and age are never used to infer that an owner is dead: the host and
  service container may have different PID namespaces.
- Every existing record blocks startup with `EXECUTION_ALREADY_OWNED`, including
  an empty, malformed, or apparently stale record. Unavailable storage or denied
  access prevents startup. No run, active pointer, task, or result is removed.
- Ownership belongs to the process, not a runtime handle. `close()`/maintenance
  stop does **not** release it; the current supervisor and cleanup can still be
  writing afterward. Restarting composition in that same process is unsupported.
- On a Node exit event, synchronous cleanup removes only the unchanged record
  written by that owner. Failed/partial initialization or changed records remain
  fail-closed. Forced termination may leave the record in place. This intentionally
  favors preserving work over unattended restart availability.

## A blocked restart

Do not delete the ownership record just because its PID appears absent or its
timestamp is old. Do not clear `active/current-run.json` or delete runs to resolve
ownership. Instead:

1. Prevent new starts and establish which host backend processes and service
   containers could access this physical directory.
2. Stop and verify termination of all those execution processes. A closed browser,
   HTTP listener, or maintenance timer alone is not evidence of termination.
3. Preserve run data and inspect pending work. The Windows guest can still be
   executing; stopping the host service is not guest cancellation. Keep the guest
   task/result and active pointer intact for existing durable recovery.
4. Only after ownership is demonstrably orphaned, an operator may archive the
   ownership record outside the shared root and remove **that record alone**.
   Coordinate this maintenance so no process can acquire or recreate ownership
   during review. Start exactly one updated execution process afterward.

No reset command or automatic takeover is supplied. This task does not perform
those steps against the developer's live share.

## Limits and rollout

This is cooperative startup exclusion, not a security boundary or distributed
lease. A process bypassing the composition roots, an older backend, or manual
filesystem changes can bypass it. There is no continuous fencing or guarantee
on network filesystems. Do not place ownership on a private per-container mount:
both processes must see the same record in the actual shared directory.

The currently running backend has not been restarted by this implementation and
does not retroactively gain protection. A coordinated stop of older processes is
required before live adoption. SIGTERM/SIGKILL behavior differs by platform;
do not assume every termination runs the Node exit handler. An orphan record is
expected to block rather than be automatically reclaimed.

Tests use temporary roots and separate child processes to verify contention,
normal exit cleanup, restart, forced-kill blocking, malformed-record preservation,
and composition ordering. Container smoke checks duplicate-start rejection and
orderly exit cleanup separately.
The isolated `server/test/executionRestart.test.js` starts real service child
processes and the real supervisor against temporary files. It verifies shutdown
while iteration 2 awaits a result, preservation of tasks/inputs/pointer, recovery
of a synthetic result on restart, and no recount on a subsequent restart. IPC
invokes the service's SIGTERM handler on Windows; this is not an OS-signal or
guest-execution test. Preflight and maintenance scheduling are stubbed.
Host-versus-container contention on Docker Desktop and live guest handoff still
need controlled validation. No live VM/storage changes are part of these tests.