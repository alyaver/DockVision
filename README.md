<img width="1668" height="1771" alt="IMG_2252" src="https://github.com/user-attachments/assets/12a6b253-ae46-408e-861f-abcc4af330e7" />


DockVision is a local web-based launcher for automated test sessions.  
It is being developed as a senior capstone project with a focus on practical test orchestration, container-backed execution, and a future VM-based workflow.


The current implementation provides a React frontend, an Express backend, and a root development workflow that allows the project to be launched from a single command.

The backend now separates account/API composition from local VM execution while
preserving the existing `npm run dev` workflow. See
[Backend separation: stage 1](docs/backend-separation.md) for dependency ownership,
the execution interface, and validation commands. Restricted cloud staging and its
reviewed deployment workflow are documented in [Azure staging](docs/azure-staging.md).
Device pairing and remote PC execution are not implemented; local execution remains
separate from cloud hosting.


---


## Overview



The goal of DockVision is to provide a simple interface for starting and monitoring automated test runs without requiring the frontend to interact with Docker or system-level tooling directly.


The system is being built around the following architecture:


1. **Frontend web application**
2. **Local backend / launcher service**
3. **Docker container execution layer**
4. **Future guest agent inside the VM / guest environment**


This keeps the UI lightweight while allowing the backend to manage container and session orchestration in a controlled way.


---


## Current Status


At the current stage of development, the project includes:


- a React + Vite frontend
- an Express backend
- a root-level development workflow using `npm run dev`
- backend Docker connectivity
- a working proof of concept for starting a smoke-test container
- a Dashboard to Confirmation flow for starting test runs


The long-term direction is to move from simple smoke-test launching toward a session-based workflow with status tracking and support for a Windows VM / guest-agent model.


---


## Isolated Run Storage


VM task exchange now treats `WindowsVm/shared` as a transport root instead of a single global run folder.


Each new run writes its files into:


```text
WindowsVm/shared/
  active/current-run.json
  agent-heartbeat.json
  runs/<runId>/
    meta.json
    task.json
    result.json
    logs/task.log
    screenshots/
    artifacts/
```


This prevents stale task files, screenshots, and result JSON from a previous run from being mistaken for the current run.


Cleanup rule:
- Keep the latest 20 completed or failed runs.
- Remove completed or failed runs older than 7 days.
- Apply the cleanup rule whenever a new run starts.


---


## Tech Stack


### Frontend
- React
- Vite
- `react-router-dom`


### Backend
- Node.js
- Express
- Nodemon


### Development Workflow
- npm workspaces
- concurrently


### Container Layer
- Docker Desktop



---
## ERD
<img width="1965" height="1468" alt="Project Atlas drawio" src="https://github.com/user-attachments/assets/bafc8bbf-7721-484b-a1de-d84597e4b8ca" />


## Screenshots


### About Page
<img width="1796" height="1687" alt="About Page" src="https://github.com/user-attachments/assets/1fd97f5a-a853-4499-aadc-6f1e4a0284c8" />


### Dashboard
<img width="1299" height="1921" alt="Dashboard" src="https://github.com/user-attachments/assets/714ab471-e736-4248-82d6-229b7fc4939b" />


### Running Test Page
 <img width="876" height="1079" alt="running_test2" src="https://github.com/user-attachments/assets/d071d1f1-0f21-47f4-ada2-b259dbe4a869" />

### VM Screenshot of a test run
<img width="1280" height="720" alt="notepadVM" src="https://github.com/user-attachments/assets/8901f3ba-397b-486b-805a-64507f25b437" />




## Repository Structure


```text
DockVision/
├── client/        # React + Vite frontend
├── server/        # Express backend / launcher service
├── WindowsVm/     # VM-related work and future guest-environment direction
├── package.json   # Root workspace scripts
└── README.md
```


## Getting Started
---


Prerequisites


Install the following before you start:


- Node.js
- npm
- Docker Desktop


PostgreSQL is required for authentication and session storage.
Docker Desktop is required for Docker-backed run and Windows VM routes.


### 1. Install dependencies


From the repository root, install all workspace dependencies:


```powershell
npm install
```


### 2. Configure the server environment


Create a local server environment file from the example:


```powershell
Copy-Item server/.env.example server/.env
```
Then open `server/.env` and set the database values for your local PostgreSQL instance:


```env
DB_HOST=localhost
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=your_postgres_password
DB_NAME=postgres
```
To enable server-side forgot-password email, configure these values only in the
untracked `server/.env` file or the deployment secret store:

```env
EMAIL_HOST=your_smtp_host
EMAIL_PORT=587
EMAIL_USER=approved_sending_account@example.com
EMAIL_PASS=provider_app_password_or_smtp_secret
CLIENT_URL=https://your-dockvision-application-origin
```

`EMAIL_PASS` is a credential and must never be committed, copied into browser
code, returned by an API, or included in logs. `CLIENT_URL` must be a bare
absolute `http` or `https` application origin (for example,
`http://localhost:5173` during local development); do not include a path,
query string, or fragment because the server appends the reset route.

Forgot-password delivery is acknowledged only after the configured mail
transport accepts the message. Missing configuration returns a service error,
and database or transport failures return a non-confirming error without
revealing account existence. If mail submission fails after a reset token is
prepared, the server deletes that specific token by user and token hash before
reporting the delivery failure. If that cleanup fails, the server reports a
server error; retrying the request replaces any prior token for the account.

#### Password-reset email operations and recovery

The committed `server/.env.example` contains placeholders only. Keep the real
SMTP host, sending-account address, application origin, and `EMAIL_PASS` in
the ignored `server/.env` file for local development or in the deployment
secret store. The owner of the sending account is responsible for approving
its use, rotating or revoking its SMTP credential, and updating the secret
store without committing the replacement value. Confirm the provider's host,
port, authentication method, and TLS requirements with that owner before
deployment. The current server enables implicit TLS when `EMAIL_PORT=465`; a
provider using port `587` uses Nodemailer's STARTTLS negotiation.

`CLIENT_URL` is the application origin shown in reset links. Use the deployed
HTTPS origin outside local development, and use `http://localhost:5173` only
when that is the local client origin. The server rejects a missing or malformed
mail configuration before rate-limit storage, account lookup, token creation,
or message submission.

| Request outcome | HTTP response | Operational meaning |
| --- | --- | --- |
| Valid registered or unregistered address under normal service | `200` with the generic acknowledgement | Do not infer account existence from the response. Only an active registered account receives a message. |
| Invalid email/body | `400` | Correct the request; no rate-limit row, reset token, or message is created. |
| Distinct-address or repeated-address limit reached | `429` | Wait for the existing 15-minute window before retrying; the rejected request is not retained. |
| Missing or invalid server mail configuration | `503` | Restore the server-only mail settings and restart/redeploy as required by the environment before retrying. |
| Database failure or failed token-cleanup after transport rejection | `500` | Do not claim delivery. Investigate server diagnostics and database health before retrying. |
| Mail transport rejection after token preparation | `502` | No delivery is confirmed. The server conditionally deletes the token created by that request using both user and token hash; retry only after the provider issue is resolved. |

If the conditional cleanup after a transport rejection also fails, the token
may remain until a later reset request replaces the account's prior token. Do
not manually expose, reuse, or copy a raw reset token from server diagnostics;
resolve the storage/provider issue and have the user request a fresh link.

Before a release, perform one separately authorized controlled delivery check
using a team-owned test inbox. Do not record that inbox address, credentials,
or the issued reset token in committed files. Confirm that the request reaches
the intended inbox, the link begins with the configured `CLIENT_URL` and uses
`/set-new-password`, the message says it expires in one hour, the token resets
the password once, and a second use is rejected. This check requires confirmed
ownership of the sending account, credential, deployed origin, and test inbox;
automated tests intentionally use a fake transport instead of sending mail.


### 3. Create the database tables


Run the schema file against the same database you configured

Existing databases must also apply each newer numbered migration. For the
Stay Signed In session-persistence support, run:

```powershell
psql -d $env:DB_NAME -f server/db/migration-002-session-persistence.sql
```

The normal automated server tests do not write to this configured database. The
PostgreSQL integration tests create a uniquely named temporary database, load
the schema, run constraint and transaction checks, and drop that temporary
database afterward. Run them explicitly only when PostgreSQL is available:

```powershell
npm run test:postgres -w server
```

The integration test reads the local `server/.env` connection settings but does
not use `DB_NAME`; it connects to the PostgreSQL administrative database to
create and remove its temporary test database.




### 4. Start the development servers


From the repository root, run:


```powershell
npm run dev
```


This starts:
the frontend at `http://localhost:5173`
the backend at `http://localhost:5000`


If you are on Windows and want the client and server opened in separate terminal tabs, you can also use:
 
```powershell
.\launch.ps1
```


### 5. Open the app




Open `http://localhost:5173`
In your browser.


If everything is running correctly:


the frontend should load at `http://localhost:5173`
the backend health check should respond at `http://localhost:5000/api/health`


### First-Run Notes


- Start Docker Desktop before using test-run, container, or Windows VM routes.
- The supported Windows VM service pulls the public, versioned
  `ghcr.io/alyaver/dockvision-windows-base:0.1.0` image. On a new guest
  installation, DockVision prepares Python, automation dependencies, and the guest
  agent through the image's OEM setup hook. Do not manually run
  `WindowsVm/shared/install-agent.bat` as part of normal setup.
- Later VM starts reuse the single persisted `DockVisionAgent` scheduled task. A
  run is accepted only after the agent publishes a fresh idle heartbeat; a running
  container by itself is not considered ready.
- `WindowsVm/OS` and `WindowsVm/shared` remain bind-mounted outside the image, so
  image pulls and normal starts preserve the guest disk and run data. Pulling a
  newer container image does not upgrade dependencies already installed inside an
  existing `WindowsVm/OS` guest disk. Do not use
  `docker compose down -v` or delete these directories as routine setup.
- Maintainers build the published base image from `WindowsVm/Dockerfile.dockvision`;
  normal users do not build that image as part of setup. To publish a version,
  run the **Publish DockVision Windows Base Image** workflow in GitHub Actions and
  enter the version without a leading `v` (for example, `0.1.0`). After the first
  publication, set the `dockvision-windows-base` package visibility to public so
  normal setup can pull it without registry credentials.
- If registration or login fails on a new setup, make sure PostgreSQL is running, `server/db/schema.sql` has been applied, and existing databases have applied the numbered migrations in `server/db`.
- Forgot-password requests return a configuration error until valid server-only
  `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USER`, `EMAIL_PASS`, and `CLIENT_URL`
  values are configured. The backend does not use browser-provided mail or
  origin settings.



## Using DockVision Test Runs

Before starting a Test Run, choose the mode that matches the workflow you need.

### Built-In Notepad

Use **Built-In Notepad** for supported standard Notepad workflows. You provide one JSON **Task Plan**; you do not upload a Python or PowerShell Runner Script. The built-in plan currently supports ordered `TYPE` and `CLICK` tasks for `notepad.exe`.

The Task Plan uses the `dockvision.user-task-plan.v1` schema. For example:

```json
{
  "schemaVersion": "dockvision.user-task-plan.v1",
  "name": "Notepad example",
  "app": { "name": "notepad", "executable": "notepad.exe" },
  "tasks": [
    { "id": "click-editor", "action": "CLICK", "target": "editor" },
    { "id": "type-message", "action": "TYPE", "text": "Hello from DockVision" }
  ]
}
```

Use **Custom Runner** instead when the workflow needs custom Python or PowerShell logic or actions outside the supported Built-In Notepad plan.

### Custom Runner

Custom Runner requires both of these files:

1. One `.py` or `.ps1` **Runner Script**.
2. One `.json` Task Plan or configuration file.

DockVision copies both files into an isolated folder for the Test Run. The original Runner Script filename is retained as metadata, but the guest executes a canonical copied runner file for that run. A Custom Runner is responsible for interpreting the JSON and performing the requested automation; its JSON does not have to use the Built-In Notepad schema.

The guest supplies the Task Plan path through the runner command-line contract:

```text
python.exe <runner-script> --plan <task-plan>
powershell.exe -NoProfile -ExecutionPolicy Bypass -File <runner-script> -ConfigPath <task-plan>
```

A compatible runner should read the supplied path rather than relying on a path from the user's computer. It should perform its automation in the Windows guest, write a structured JSON result to standard output, and return a nonzero exit code when execution fails. When a result includes `status`, a successful result reports `completed`.

#### What is my `.py` script looking for?

A Python Runner Script should:

1. Parse `--plan <path>`.
2. Read and interpret the JSON file at that supplied path.
3. Perform the requested automation inside the Windows guest.
4. Print a structured JSON result to standard output.
5. Return a nonzero exit code when execution fails.

PowerShell runners follow the same responsibilities using `-ConfigPath <path>`. Use the supplied command-line path or paths derived from it; do not depend on a local path that only exists on the user's computer.

#### Prompting an AI assistant for a compatible runner

Give the assistant the DockVision contract explicitly. For example:

```text
Create a DockVision Python runner. It must accept --plan <path>, read the JSON file at that supplied path, perform the requested automation inside the Windows guest, print one structured JSON result object to stdout, and exit with a nonzero code on failure. If it reports status, use "completed" on success. Do not use a path from the developer's computer or require the user to install guest dependencies.
```

DockVision does not automatically generate or install a Runner Script from this prompt.

### Troubleshooting

| Message | What it means | What to do |
| --- | --- | --- |
| **Python is not available inside the Windows guest** | Guest runtime provisioning has not completed or the agent is not ready. | Wait for the VM/agent to finish setup and retry. Normal users should not manually install Python or pywinauto. |
| **Runner script was not found** | The uploaded runner was not present in the isolated Test Run folder. | Verify the Runner Script upload and retry. |
| **Uploaded task plan was not found** | The runner did not receive or correctly use the supplied Task Plan path. | Check the command-line argument handling and use the run-local path supplied by DockVision. |
| **Runner failed with exit code 1** | The script started but reported an execution failure. | Inspect the Test Run logs and Runner Script output. |
| **Invalid Task Plan** | The JSON is malformed or does not match the supported Built-In Task Plan contract. | Validate the JSON and confirm that the selected mode matches the file format. |

The guest environment owns runtime setup. End users should not manually install Python, pywinauto, or other guest dependencies.





## What’s Coming
- Sprint 5 (31 August - 13 September) - Prepare for testing/”Taskifying” script
- Sprint 6 (14 September - 27 September)- “Taskifying” a script for users
- Sprint 7 (28 September - 11 October) -  Finalize “Taskifying” a script for users
  - Create a GUI layer that allows user to select a series of tasks to be performed, in a specific order. Then it generates the script + config file for the user to run
- Sprint 8 (12 October - 25 October) - Improve UI for a better user experience
- Sprint 9 (26 October - 9 November) - Project ready for deployment






## Testing
TBD


## Deployment
TBD


## Developer Instructions
TBD


## License
Raeshon Minifield, Anton Lyaver, Mike Normile, Johnathan Castaneda, Dann Manganti, Brendan Nichols, Caleb Lewis, and Ashanti Momon maintain nominal ownership of the software, and the Product Owner will receive all specified documentation along with the software, including both source and executable code. Also, the CSUS Computer Science Department reserves the right to use the documentation and product as examples of student work.
