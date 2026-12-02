# Restricted Azure staging

## Status and scope

Restricted staging is live on the existing `dockvision-staging` App Service in
`DockVision_Resource` (Azure for Students), backed by a dedicated Neon PostgreSQL
database. Reviewer registration/login have been exercised; PC execution has not
been implemented. Earlier startup failures have no proven root cause.

The target is Linux Azure App Service serving the API and built React
frontend at one HTTPS origin, with a separate staging PostgreSQL
database. Windows execution stays on the user's PC. This package includes no VM
disk, live shared directory, Docker socket, cloud device transport, or pairing.

- `server/cloud/index.js` is the only cloud startup entry point. It never loads
  `server/index.js`, local execution, ownership, or VM stores. It checks frontend
  availability and database connectivity before listening, and closes the HTTP
  server, maintenance timer, mail transport, and pool on handled shutdown.
- Authentication/profile and configured mail routes retain their existing behavior.
  Session creation/renewal/clearing use HttpOnly, Secure, SameSite=Lax cookies.
- Every execution/readiness/history/artifact route returns HTTP 503 with code
  `EXECUTION_NOT_CONFIGURED`. No request is accepted or persisted as a run.
  The dashboard labels Docker and Windows as not connected and explains that PC
  execution is unavailable; this does not mean the reviewer's Docker is stopped.
  Account deletion/status/resume are also disabled: disconnected cleanup must not
  falsely assert that all local runs have been removed or restrict an account by
  starting an unfinished deletion job. Use disposable staging accounts only.
- A separate HTTP Basic gate protects all routes, including HTML and health.
  Username: `staging`; password: the configured random staging secret. This gate is
  a temporary reviewer restriction, not device pairing or production authorization.
- All API writes require an `Origin` matching the configured public origin, including
  login/logout. Do not remove this check to accommodate cross-origin deployment.
- API failures remain JSON; extensionless browser routes use the built frontend.
  Missing asset/dotfile paths do not fall back to HTML. The frontend defaults to
  relative API URLs in both Vite development and production; leave
  `VITE_API_BASE_URL` unset for this topology.
- No proxy headers are trusted by the application. Existing IP-based reset limits
  may conservatively group requests behind the App Service proxy. Review a narrow
  trusted-proxy policy and abuse protections before an unrestricted release.

## Required cloud settings

Use Azure application settings or approved secret references, never committed files
or `VITE_*` variables for secrets. The cloud entry point does not load local `.env`.

| Setting | Requirement |
| --- | --- |
| `DOCKVISION_PUBLIC_ORIGIN` | Bare HTTPS origin of the staging site, without path/query/credentials. |
| `DOCKVISION_STAGING_PASSWORD` | Unique random secret, at least 24 characters; share only with reviewers. |
| `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Dedicated staging database; not the developer's local/production database. |
| `DB_PORT` | Optional, defaults to 5432. |
| `DB_SSL_CA_FILE` | Optional absolute path to a trusted root-CA PEM bundle if platform roots are insufficient. Never pin a leaf/intermediate certificate or disable verification. |
| `PORT` | App Service provides the listening port; standalone default is 8080. |
| `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USER`, `EMAIL_PASS` | Optional SMTP configuration. Reset-link origin is forced to the public origin. |
| `CONTACT_SUPPORT_EMAIL` | Required to enable delivery to the intended support recipient. |

Cloud database connections always use TLS with `rejectUnauthorized: true` and a
10-second connection timeout. A `DATABASE_URL` or SSL-mode query parameter cannot
silently replace that policy. Real Azure certificate-chain validation is still a
deployment check, not something proven by unit tests.

## Local validation and package preparation

From the repository root, run:

```powershell
npm test -w server
npm run test:task-plan
npm run build -w client
```

Prepare a new disposable output directory outside the repository (do not include
your machine's `node_modules`, whose native modules may target Windows):

```powershell
$destination = Join-Path ([System.IO.Path]::GetTempPath()) ('dockvision-cloud-' + [guid]::NewGuid().ToString('N'))
& '.\packaging\cloud\package.ps1' -Destination $destination
```

The PowerShell wrapper calls `packaging/cloud/package.cjs`, the cross-platform
explicit source allowlist used by CI. Optional `-ZipPath` creates a ZIP with
forward-slash entry names for Linux. Neither script installs dependencies,
provisions, uploads, or deploys. Existing destinations/archives are refused rather
than overwritten. Inspect the output before publication.
It intentionally preserves the repository manifests/lockfile instead of introducing
a second dependency graph. Only the two required account/mail library modules
are copied; local execution libraries and the execution directory are absent.

On the Linux build host, from the prepared package root:

```sh
npm ci --omit=dev
node server/cloud/index.js
```

Configure App Service's startup command explicitly as `node server/cloud/index.js`.
The root manifest's default scripts are for local development; do not use `npm run
dev` or the server's default `start`. Keep the prebuilt `client/dist` directory in
the deployment artifact. Install locked dependencies on Linux using a supported
App Service Node runtime compatible with the manifests; verify available runtime
versions in the target subscription before selecting one. Do not upload Windows
native dependencies. The existing staging deployment has started successfully;
the new GitHub workflow still needs its first Linux CI and authorized deployment.

## Reviewed GitHub deployment

`.github/workflows/azure-staging.yml` validates PRs to `main`, pushes to `main`,
and manual dispatches. It runs isolated Node tests and the run-preparation browser
suite, builds the frontend, prepares the allowlist, checks production dependency
installation on Linux, and uploads a 14-day source ZIP without `node_modules`.
PostgreSQL integration tests require separately authorized disposable databases;
they are skipped in this workflow. No VM or staging database is used by CI.

Deployment is **off by default**. The deploy job requires all of:

- Repository `Robot-Ray/DockVision`, branch `main`, and a non-PR event.
- Repository Actions variable `AZURE_STAGING_DEPLOY_ENABLED` set to exactly `true`.
- Environment `azure-staging`; configure required reviewers, prevent self-review,
  and restrict deployment branches to `main` **before enabling deployment**.
- Environment secrets `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and
  `AZURE_SUBSCRIPTION_ID`, with an Azure OIDC federated identity subject
  `repo:Robot-Ray/DockVision:environment:azure-staging`. Scope the deployment role to
  the existing app rather than subscription-wide administration. No publish-profile
  credential or application/database password belongs in the workflow or artifact.

After PR approval/merge, an authorized administrator must coordinate the identity
and environment gates, confirm App Service Node 24 availability/runtime, preserve
`SCM_DO_BUILD_DURING_DEPLOYMENT=true` and startup `node server/cloud/index.js`,
and confirm all existing cloud application settings before enabling the variable.
The fork's sign-in fixes require `sessions.is_persistent`. Verify that column exists
in staging before deployment; if absent, an authorized database administrator must
apply `server/db/migration-002-session-persistence.sql` separately. The workflow
does not run this migration or replace the existing database with `schema.sql`.
Leave `VITE_API_BASE_URL` unset during the frontend build. Do not save an Azure
Deployment Center dialog that creates a second competing workflow.

This workflow does not change Azure settings, migrate the database, or configure
its own approval protection. Merely naming an environment does not enable required
reviewers. Approval of this PR does not itself authorize changing deployment source.
First deployment and post-deployment smoke checks remain explicit release steps.
Keep the prior reviewed artifact for code rollback; do not roll back by erasing data.

The latest inspected hosting plan was `ASP-DockVisionResource-9984`, B1/Basic;
do not assume F1/free hosting. No tier change or resource deletion is part of this PR.

## Provisioning and release gates

1. Confirm subscription/credits, resource group, region, names, budget, and rollback
   owner. Choose the App Service/PostgreSQL tiers against current pricing. Do not
   assume student credits or free tiers cover PostgreSQL or deployment slots.
2. Use a dedicated staging environment/database. Initialize an **empty** database
   with `server/db/schema.sql` using an authorized administrative connection. This
   schema is not an idempotent migration; do not run it against an existing database.
   Do not auto-create or migrate schemas during web-process startup.
3. Configure HTTPS-only access and minimum TLS policy at App Service. Add reviewer
   IP access restrictions before publishing. Keep PostgreSQL secure transport on
   and restrict its network access to the authorized application/build/admin paths;
   do not enable broad access merely to make connectivity pass.
4. Configure the mandatory staging gate and application settings. Do not enable an
   unauthenticated App Service health probe against `/api/health`: the staging gate
   intentionally protects it. Plan platform health authentication separately.
5. Install/build from the reviewed allowlist on Linux; deploy using an explicitly
   authorized target. Keep credentials out of command transcripts/artifacts.
6. Verify HTTPS access restrictions and the staging gate first. Then verify SPA
   deep links, registration/login/renewal/logout Secure cookies, profile updates,
   database persistence after app restart, and configured email/reset links.
7. Verify all launch aliases, history/artifacts, VM controls, and account deletion
   show explicit unavailability. Test with browser devtools: no API request should
   target localhost. No page should claim a completed remote run or connected PC.
8. Keep the last reviewed artifact for rollback. Restore application code separately
   from database recovery; never erase staging or user data as a rollback shortcut.

Before public production: device pairing/authorization, outbound PC transport,
durable command acknowledgement, owner-scoped status/artifact delivery, remote
account cleanup, abuse controls, browser integration, and second-PC onboarding
still need implementation and verification. Existing local VM usage is unchanged.

## Provider documentation reviewed

- Microsoft Learn: Configure a Node.js app for Azure App Service.
  `https://learn.microsoft.com/azure/app-service/configure-language-nodejs`
- Microsoft Learn: Deploy files to Azure App Service.
  `https://learn.microsoft.com/azure/app-service/deploy-zip`
- Microsoft Learn: TLS in Azure Database for PostgreSQL.
  `https://learn.microsoft.com/azure/postgresql/security/security-tls`
- node-postgres: SSL support.
  `https://node-postgres.com/features/ssl`