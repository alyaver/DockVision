<img width="1668" height="1771" alt="IMG_2252" src="https://github.com/user-attachments/assets/12a6b253-ae46-408e-861f-abcc4af330e7" />


DockVision is a local web application for configuring, launching, and monitoring automated tests in a Docker backed Windows virtual machine. Users can run built-in Notepad workflows or upload a Python or PowerShell runner with a JSON task plan, then review the run's progress, logs, screenshots, and results.
We built DockVision as a senior capstone project to make Windows desktop testing easier to repeat and review from a browser.


---


## Overview



The goal of DockVision is to provide a simple interface for starting and monitoring automated test runs without requiring the frontend to interact with Docker or system-level tooling directly.


The system is being built around the following architecture:


1. **Frontend web application**
2. **Local backend / launcher service**
3. **Docker container execution layer**
4. **Guest agent inside the VM / guest environment**


This keeps the UI lightweight while allowing the backend to manage container and session orchestration in a controlled way.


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
<img width="1412" height="1117" alt="ERD drawio" src="https://github.com/user-attachments/assets/9cee5083-97dc-48a3-8030-82427d97797d" />
<p align="center">Entity Relationship Diagram of our DockVision appication.</p>


## Screenshots


### About Page
<p align="center"><img width="778" height="842" alt="Screenshot 2026-12-06 204448" src="https://github.com/user-attachments/assets/7fa339b1-c4bd-4349-838b-fbde002b18a6" /></p>
<p align="center">Introduces DockVision and explains the test workflow.</p>

### Dashboard
<p align="center">
  <img width="564" height="912" alt="Screenshot 2026-12-06 204408" src="https://github.com/user-attachments/assets/9f8abaac-0d68-4306-817d-e30c6d88a096" />
  <img width="560" height="546" alt="Screenshot 2026-12-06 211048" src="https://github.com/user-attachments/assets/2b0662c8-d97d-4f03-a97c-3c7356597438" />
</p>
<p align="center">Shows system readiness, recent test run history, and the controls for configuring a new test run.</p>

### Running Test Page
<p align="center"><img width="609" height="910" alt="Screenshot 2026-12-04 181502" src="https://github.com/user-attachments/assets/8aacd4f9-5597-47eb-af77-0ace432fad2e" /></p>
<p align="center">Shows the status and progress of an active test run.</p>

### VM Screenshot of a test run
<p align="center"><img width="1280" height="720" alt="notepad-run-1796436851243-1272b7-iteration-1" src="https://github.com/user-attachments/assets/ab1f7770-c5df-4315-92a4-eb8bd0788e54" /></p>
<p align="center">Shows Notepad inside the Windows guest during a test run.</p>




## Repository Structure


```text
DockVision/
├── client/        # React + Vite frontend
├── server/        # Express backend / launcher service
├── WindowsVm/     # VM-related work and future guest-environment direction
├── e2e/           # Automated Playwright end to end tests
├── package.json   # Root workspace scripts
├── tests/         # Task-plan and VM agent tests
├── docs/          # Project guides, testing notes, and example runners
└── README.md
```


## Getting Started

### Prerequisites

Before setting up DockVision, make sure these tools are installed:

- Git
- Node.js
- npm
- PostgreSQL
- Docker Desktop

DockVision uses PostgreSQL to store user accounts, login sessions, password-reset records, and account-deletion jobs. Docker Desktop runs the Windows guest used for automated test sessions.

---

### 1. Clone the repository

Clone the repository, then open the project folder:

```powershell
git clone https://github.com/alyaver/DockVision
cd DockVision
```

---

### 2. Install dependencies

Install the dependencies for the project’s workspaces from the repository root:

```powershell
npm install
```

---

### 3. Configure the server environment

Start by copying the example environment file:

```powershell
Copy-Item server/.env.example server/.env
```

Open `server/.env` and enter the connection details for your local PostgreSQL database:

```env
DB_HOST=localhost
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=your_postgres_password
DB_NAME=postgres
```


If you want password-reset emails to work, also configure these values in `server/.env` (or in your deployment’s secret store). Never commit real email credentials:

```env
EMAIL_HOST=your_smtp_host
EMAIL_PORT=587
EMAIL_USER=approved_sending_account@example.com
EMAIL_PASS=provider_app_password_or_smtp_secret
CLIENT_URL=http://localhost:5173
```


---


### 4. Create the database tables

Make sure the database named in `server/.env` exists, then apply DockVision’s schema. With the default settings shown above, run:

```powershell
psql -U postgres -d postgres -f server/db/schema.sql
```


After applying the schema and starting the app, try registering or signing in with a test account to confirm the database connection works.

The regular backend tests use isolated fixtures and do not write to your configured local database. The PostgreSQL integration tests are separate: they create a temporary database, apply the schema, run constraint and transaction checks, and remove the temporary database when finished. To run them with PostgreSQL available:

```powershell
npm run test:postgres -w server
```

---

### 5. Start Docker Desktop

Open Docker Desktop and make sure its engine has started before using Windows guest or test-run features. You can check the connection with:

```powershell
docker ps
```

An empty container list is fine. If you see a daemon connection error, check that Docker Desktop is running before continuing.

---

### 6. Start DockVision

From the repository root, start both development servers:

```powershell
npm run dev
```

By default, they run at:

- Frontend: `http://localhost:5173`
- Backend: `http://localhost:5000`

Open the frontend in your browser:

```text
http://localhost:5173
```

To check the backend separately, visit:

```text
http://localhost:5000/api/health
```

The backend root address (`http://localhost:5000`) is not a webpage. If you open it directly, the following JSON response is expected:

```json
{
  "success": false,
  "message": "Route not found"
}
```

On Windows, you can use the launch script instead if you prefer separate terminal tabs:

```powershell
.\launch.ps1
```

---

### 7. Set Up the Windows Guest



First, make sure Docker Desktop is running. Then, from the **DockVision repository root**, open a separate PowerShell terminal and run:

```powershell
docker compose -f WindowsVm/docker-compose.yml up
```

Docker will pull `ghcr.io/alyaver/dockvision-windows-base:0.1.0` if needed and start the Windows service in the background. The `pull_policy: always` setting tells Compose to check for the configured image when starting the service.




**If startup reports that `/dev/kvm` is missing:** the Linux environment used by Docker Desktop may not have hardware acceleration available. This is a host setup issue, not a reason to reinstall the Windows guest. On Intel systems where nested KVM is supported but its module has not been loaded, the following command may initialize it:

intel:
```powershell
docker run --rm --privileged --pid=host alpine nsenter -t 1 -m modprobe kvm_intel
```
AMD:
```powershell
docker run --rm --privileged --pid=host alpine nsenter -t 1 -m modprobe kvm_amd
```

**When you are done**, stop the VM gracefully with:

```powershell
docker compose -f WindowsVm/docker-compose.yml stop windows
```


---

### 8. Check That Windows Is Ready

After starting the Windows service, sign in to DockVision and open the Dashboard:

```text
http://localhost:5173/dashboard
```

Check the Windows guest status shown on the Dashboard. The guest is ready for a test only after the agent has finished preparing the environment and reported a fresh idle heartbeat. A running Docker container alone is not enough.

The Dashboard should show readiness information like the example below:

<img width="1032" height="561" alt="DockVision dashboard showing Windows guest readiness" src="https://github.com/user-attachments/assets/620209df-3c7b-4a9a-aaaf-9b630f49aa6b" />

If the guest remains in a starting or preparing state, check the Windows container logs with the command in Step 7 before trying to launch a test.

---

### Persistent Storage Warning

These directories are mounted from your project folder and hold data that survives normal container restarts and image updates:

```text
WindowsVm/OS
WindowsVm/shared
```

`WindowsVm/OS` holds the Windows guest disk. `WindowsVm/shared` holds run details, task plans, logs, screenshots, artifacts, guest-preparation status, and agent heartbeat files.

**Do not delete either directory during routine troubleshooting or cleanup.**


Pulling a newer base image does **not** automatically update software already installed inside an existing Windows guest disk. Changes to that guest need to be handled as a separate, planned migration.

---


## Password-Reset Email Operations and Recovery

The checked-in `server/.env.example` is only a template. Keep real SMTP settings, the sending address, the application URL, and `EMAIL_PASS` in the ignored `server/.env` file (or your deployment’s secret store).

Before deploying email support, confirm the sending account is approved for use and check the provider’s server, port, authentication, and TLS requirements with its owner. That owner should also manage credential rotation and revocation. Never commit replacement credentials to the repository.

For SMTP connections, port `465` uses implicit TLS:

```text
EMAIL_PORT=465
```

On port `587`, Nodemailer negotiates STARTTLS instead.

`CLIENT_URL` sets the application origin used in password-reset links. Use the actual HTTPS address in a deployed environment; `http://localhost:5173` is only appropriate when the frontend is running there locally.

If the email configuration is missing or invalid, the backend rejects the request before looking up accounts, storing rate-limit records, creating tokens, or sending email.

### Password-Reset API Response Codes

| Request outcome | HTTP response | Operational meaning |
| --- | --- | --- |
| Valid registered or unregistered address under normal service | `200` with a generic acknowledgement | Do not infer account existence from the response. Only an active registered account receives a message. |
| Invalid email or request body | `400` | Correct the request. No rate-limit row, reset token, or email is created. |
| Distinct-address or repeated-address limit reached | `429` | Wait for the current 15-minute rate-limit window before retrying. The rejected request is not retained. |
| Missing or invalid server mail configuration | `503` | Restore the server-only mail settings and restart or redeploy the backend before retrying. |
| Database failure or failed token cleanup after transport rejection | `500` | Do not claim delivery. Investigate backend diagnostics and PostgreSQL health before retrying. |
| Mail transport rejection after token preparation | `502` | No delivery is confirmed. Resolve the mail-provider issue before retrying. |

The backend confirms a password-reset request only after the configured mail transport accepts the message. Configuration, database, and delivery failures return errors without revealing whether an account exists.

If email delivery fails after a reset token has been created, the backend tries to delete that specific token using the user ID and token hash. If that cleanup fails too, the token may remain until a later reset request replaces it. Never print, copy, or reuse raw reset tokens from server diagnostics.

Before releasing, carry out one authorized end-to-end delivery check using a team-owned test inbox. Keep the inbox address, credentials, and reset token out of committed files.

Confirm that:

1. The request reaches the intended inbox.
2. The link begins with the configured `CLIENT_URL`.
3. The link uses the `/set-new-password` route.
4. The message states that the link expires in one hour.
5. The token resets the password once.
6. A second use of the same token is rejected.

Automated tests use a fake mail transport, so they do not send real emails.

---

## DockVision API Response Status Codes

DockVision uses the HTTP status codes below across its API. If these meanings change, update the API contract and document the change so frontend and backend behavior stay consistent.

| Status | Meaning in DockVision | Example |
|---:|---|---|
| `200 OK` | The request completed successfully. | Health checks, readiness checks, login, profile retrieval, run retrieval, successful cancellation status, password reset, and normal password-reset acknowledgement. |
| `201 Created` | A new resource was created. | Successful account registration creates a user and a server-side session. |
| `202 Accepted` | Work was accepted for asynchronous processing. | A run launch was admitted, a cancellation request is pending, or an account-deletion job is still processing. |
| `204 No Content` | The request completed successfully and returns no response body. | Successful logout after clearing the browser cookie and server-side session. |
| `400 Bad Request` | The submitted request is invalid. | Missing/invalid fields, invalid task plan, malformed JSON, invalid email, missing confirmation text, or invalid/expired reset token. |
| `401 Unauthorized` | The request does not have a valid authenticated session or valid credentials. | Accessing protected routes while logged out, invalid login credentials, or an incorrect current password. |
| `404 Not Found` | The API route or requested application resource does not exist. | Undefined backend route, missing profile, missing run, missing run file, or missing avatar. |
| `409 Conflict` | The request conflicts with the current state of the system. | Duplicate email registration, duplicate profile email, active run, guest readiness conflict, or an attempt to delete a non-terminal run. |
| `413 Content Too Large` | The submitted request body exceeds an allowed size limit. | A runner script or task-plan launch request exceeds the 10 MB launch-request limit. |
| `423 Locked` | The account is temporarily locked or restricted. | Too many failed login attempts or an account-deletion-restricted account attempting to start a run. |
| `429 Too Many Requests` | The request was rate limited. | Too many password-reset requests for an email address or IP address during the configured time window. |
| `500 Internal Server Error` | An unexpected backend, database, storage, or server error occurred. | Unexpected run-admission failure, database failure, storage failure, or unhandled server error. |
| `502 Bad Gateway` | The configured email provider rejected a password-reset email request. | SMTP transport failure after password-reset token preparation. |
| `503 Service Unavailable` | A required service or server-side configuration is unavailable. | Password-reset email or account-deletion service is not configured, or the contact email service is unavailable. |

### Test-Run Launch Response Rules

These endpoints start test runs:

```text
POST /api/runs/start
POST /api/runs/start2
POST /api/docker/start-smoke
```

They follow this response contract:

| Status | Meaning | Client behavior |
|---:|---|---|
| `202` | The run was admitted and published to shared run storage. | Navigate to the running-test page using the returned `runId`. |
| `400` | The launch request failed validation or contains malformed JSON. | Display validation errors. Do not retry automatically. |
| `401` | The user is not authenticated. | Return to the login flow. |
| `409` | A guest-readiness or active-run conflict exists. | Retry only known readiness codes: `GUEST_STARTING`, `GUEST_NOT_READY`, `GUEST_PREPARING`, and `AGENT_NOT_READY`. |
| `413` | The runner script or task-plan upload is too large. | Reduce the request payload before retrying. |
| `500` | An unexpected run-admission or storage failure occurred. | Do not assume a run was accepted. Inspect run status and backend logs before retrying. |

For the full rules covering launch admission, readiness, storage, and run ownership, see:

```text
docs/run-launch-contract.md
```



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
    { "id": "step-1", "action": "CLICK", "target": "editor", "button": "left", "clickCount": 1 },
    { "id": "step-2", "action": "TYPE", "text": "Hello from DockVision" },
    { "id": "step-3", "action": "CLICK", "target": { "type": "windowPoint", "x": 110, "y": 84 }, "button": "left", "clickCount": 1 }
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











## Testing
| What to test | Command |
| --- | --- |
| Backend routes and run management | npm test -w server|
| Task-plan validation | npm run test:task-plan |
| VM agent lifecycle | npm run test:vm-agent |
| Browser workflows | npm run test:e2e |
| PostgreSQL integration | npm run test:postgres -w server |


## Deployment

### Access DockVision

**[Open DockVision](https://dockvision-staging-aacgdpfxfzctg9a3.westus-01.azurewebsites.net)**

DockVision's web application is hosted on **Microsoft Azure App Service**. Open
the link in your browser to create an account, sign in, and manage your Test Runs.
You do not need to clone this repository or run the web server locally to use the
hosted application.

### Connect your Windows PC

The website is the control center; Test Runs execute inside a Windows guest on
**your own PC**, not on the Azure web server.

1. Install the DockVision local execution service on the Windows PC you want to
   use for testing and complete its Docker Desktop and Windows guest setup.
2. Sign in to DockVision and open **Your execution PCs** to pair that computer
   with your account. Treat pairing tokens as private credentials and pair only
   computers you control.
3. Keep the PC awake, connected to the Internet, and running the local execution
   service. Confirm that the selected PC and its Windows guest are ready before
   submitting a Built-In Notepad plan or Custom Runner.
4. Use the website to follow run progress and retrieve results, logs, screenshots,
   and artifacts. Keep the PC online while execution and result transfers are in
   progress.

The local service initiates the connection to the hosted application over HTTPS;
you do not need to expose local application ports or the Docker API to the
Internet. Connectivity and guest readiness are separate: an online PC may still
need its Windows guest to finish preparing. Revoking a paired PC blocks future
access but does not stop guest work that is already running.

### Deployment and updates

The React frontend and Express API are served from the same HTTPS address, with
account data stored in PostgreSQL. GitHub Actions validates the application,
builds the frontend, and packages the cloud application before deployment to
Azure. Deployments from `main` are controlled by the repository's deployment
settings and the `azure-staging` environment.

The cloud package excludes local credentials, Windows VM disks, and run storage.
Database migrations are applied separately from application deployment; updating
the website must not reinitialize the database or replace users' local test data.



## Team Members & Contact Information
For questions or inquiries regarding the project, please contact one of the team members listed below.

| Team Member        | Email |
|--------------------|-------|
| Raeshon Minifield  |raeminnifield@gmail.com       |
| Anton Lyaver       |alyaver04@yahoo.com       |
| Mike Normile       |mfnormile@gmail.com      |
| Johnathan Castaneda| castjohnathan03@gmail.com       |
| Dann Manganti      | dannmanganti@gmail.com       |
| Brendan Nichols    |spinfinity99@gmail.com       |
| Caleb Lewis        |cjlew1234@gmail.com       |
| Ashanti Momon      |momonashanti@gmail.com       |
## License
Raeshon Minifield, Anton Lyaver, Mike Normile, Johnathan Castaneda, Dann Manganti, Brendan Nichols, Caleb Lewis, and Ashanti Momon maintain nominal ownership of the software, and the Product Owner will receive all specified documentation along with the software, including both source and executable code. Also, the CSUS Computer Science Department reserves the right to use the documentation and product as examples of student work.
