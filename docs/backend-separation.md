# Backend separation: stage 1

DockVision still runs locally with `npm run dev`. This stage introduces a dependency
boundary for the eventual public website → Azure API → local Docker service design.
It does not deploy Azure resources, add pairing, or expose a local service remotely.

## Composition and ownership

- `server/app.js` exports `createApp({ db, execution, mail, config })`. It constructs
  the Express application without connecting to a database, invoking execution,
  reading guest files, listening on a port, or starting background work. Database
  and execution dependencies are required. Omitted mail configuration disables
  delivery using the existing route behavior.
- `server/index.js` remains the local entry point. `startLocalServer()` loads local
  environment settings, constructs PostgreSQL/email/local-execution dependencies,
  and starts the app. Importing the entry point has no startup side effects.
- `server/startup.js` owns the listener lifecycle and independent session
  maintenance. Background components start only after the listener binds.
- `server/execution/localExecution.js` composes the existing launch, VM, run-store,
  supervision, recovery, and retention modules. Construction does no execution work.
  The implementation owns one local run-store root per process, as before.
- Account routes retain authentication and account eligibility checks. They obtain
  the acting user from the session, never from submitted ownership fields.
- `server/lib/accountDeletion.js` owns deletion-job/database transactions and
  receives an explicit local-cleanup operation. It cannot delete the account until
  cleanup reports no remaining runs. Failed or incomplete cleanup remains retryable.

The legacy `server/Server.js` auth-only entry remains unchanged and is not the
supported full application startup path.

## Execution interface

The execution implementation is an object of callable operations. All asynchronous
operations return promises; errors retain existing launch error codes/statuses.

| Operation | Responsibility and result |
| --- | --- |
| `launch(input, { ownerUserId })` | Validate/admit a run, start supervision, return the existing accepted-run object. Rejected admission starts no supervision. A later supervisor failure does not change acceptance. |
| `list({ ownerUserId })` | Return only that owner's local run history. |
| `readOwned(runId, ownerUserId)` | Return an owned run or `null`. |
| `cancelOwned(runId, ownerUserId)` | Preserve the original cancellation result or return `null` for an inaccessible run. |
| `cancelOwned2(runId, ownerUserId)` | Preserve the alternate cancellation contract, including `terminal`. |
| `deleteRun(runId, confirmation, ownerUserId)` | Recheck ownership at the execution boundary, then apply existing confirmed-terminal-run deletion. |
| `getArtifact(runId, relativePath, ownerUserId, { download })` | Return `null`, or an artifact delivery object described below. |
| `cleanupAccountRuns(ownerUserId)` | Cancel unfinished owned runs and remove terminal owned files. Return `{ remainingRunIds: [...] }`; reject on cleanup failure. |
| `pingDocker()` | Return the Docker diagnostic output or reject. |
| `getWindowsVmStatus()` / `ensureWindowsVmRunning()` | Preserve the existing Windows VM status/start objects. |
| `hasStorageSpace()` | Return the existing local storage-readiness boolean. |
| `start()` / `stop()` | Start recovery and retention once; stop retention scheduling. Session maintenance belongs to the API runtime. |

`getArtifact` returns `{ downloadName, send(response, callback) }`. The artifact
represents a content-delivery capability, not a disk path. The local implementation
uses Express's existing file delivery to preserve MIME types, range requests, HEAD,
cache validators, attachment names, and missing-file responses. A future remote
implementation must implement this same delivery capability with remote content.
The API layer never reads artifact files or resolves their local paths.

The launch and run-access router factories now require explicitly supplied
operations; they have no hidden local execution defaults. `createApp` validates
the complete API-facing interface before constructing routes. These are internal
dependency changes; public endpoints, aliases, payloads, and status codes remain
compatible.

## Local operation and compatibility

Use the existing setup and `npm run dev`. `PORT` defaults to `5000` and accepts `0`
for an ephemeral test port. `DOCKVISION_CLIENT_ORIGIN` defaults to
`http://localhost:5173`. Changing `PORT` alone does not change the Vite proxy.

No schema, guest protocol, frontend, retention policy, persistent VM mount, or image
publication changes are included. Existing run records and Windows disks remain
usable. Stopping API maintenance does not cancel a running guest test. Stage 1
retains the existing in-process supervisor lifecycle; restart the process to recover
active work rather than starting another execution instance on the same shared root.

The existing local VM diagnostic/start endpoints and development session settings
are preserved. They are not production authorization for a remotely accessible
device. Device authorization, HTTPS session configuration, packaging, and the
cloud transport remain required before public deployment.

## Verification

- `npm test --workspace server`: existing regression tests plus application-boundary,
  execution-lifecycle, owner enforcement, deletion failure, and artifact-delivery tests.
- `npm run test:postgres --workspace server`: uses disposable databases for schema,
  transaction, and local entry-point integration checks; never uses the application
  database as its test database.
- `node --test e2e/DOCKV-335/account-deletion.test.js`: isolated cleanup regression.
- `npm run test:task-plan`, `npm run test:vm-agent`, and `npm run build --workspace client`.
- Browser regression coverage remains in the existing Playwright suites.

A real guest smoke test additionally requires Docker Desktop and the supported
Windows guest configuration. Automated boundary tests substitute execution or use
temporary run storage; they do not start a real guest or erase existing user runs.

## Next stage

The first restricted cloud-only composition is documented in
[Azure staging](azure-staging.md). It deliberately disables execution and account
deletion until device transport and remote cleanup exist; it is not a complete
remote-execution deployment.

See [local service packaging](local-service-packaging.md) for Stage 2 implementation
gates and the read-only preflight command.

For validation on hosts without KVM/TUN devices, see
[Windows software-emulation validation](windows-software-validation.md).

Package the local execution implementation, establish device pairing and outbound
cloud communication, and persist device/run summaries in Azure PostgreSQL. Keep
screenshots, logs, guest disks, and detailed artifacts on the user's Windows PC.
