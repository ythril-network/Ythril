# Ythril Workstation Mode Guide

> Fast, production-style local install on one workstation using Docker Compose.

This guide is for operators who want a real Ythril instance running quickly on a workstation, with clear explanations for each step.

For server/API details see [integration-guide.md](integration-guide.md).
For UI usage details see [userguide.md](userguide.md).

---

## Prerequisites

1. Docker Engine or Docker Desktop installed and running.
2. Docker Compose v2 available (`docker compose version`).
3. Port `3200` free on your host (or choose an alternate host port like `3201`).
4. Internet access for first image pull (`ghcr.io/ythril-network/ythril:latest`, `mongodb/mongodb-atlas-local:latest`, `ollama/ollama:latest`, `fedirz/faster-whisper-server:latest-cpu`, and `downloads.unstructured.io/unstructured-io/unstructured-api:0.1.16`). The `doc-render` sidecar is **built locally** from `./sidecars/doc-render` on first `up` rather than pulled, and so are `whisper`, from `./sidecars/whisper`, and `unstructured`, from `./sidecars/unstructured` (each starts from its image above; the builds fetch Python packages from `pypi.org`). The first `up` also downloads the vision and speech models (`moondream`, `base`) through the one-shot `ollama-models` and `whisper-models` services, so it takes as long as that download.

Recommended host minimums:

- CPU: 2 cores
- RAM: 6 GB (4 GB for Ythril + Mongo, ~2 GB for the bundled media-embedding stack)
- Disk: at least 50 GB free — ~2 GB for the `moondream` vision model and the Whisper `base` model, plus **≈10.8 GB to download and 20–32 GB on disk for the `unstructured` document-parsing image** (measured with `docker images`; if you do not need server-side PDF/DOCX/EPUB conversion, [leave the service out](dependencies.md#leave-a-sidecar-out) before the first start). The `doc-render` image is small, a few hundred MB.

> **Slimmer install:** Ythril ships with bundled image and audio/video understanding
> services so attachments become searchable automatically. If your machine is tight
> on fact, turn it off in **Settings → Media Processing** — no command line needed.

Quick checks:

```bash
docker --version
docker compose version
```

---

## Step 1: Open the project root

```bash
cd path/to/Ythril
```

Why: all compose paths and mounts in this guide assume you run commands from the repository root.

---

## Step 2: Ensure no old test stack is running

```bash
npm run test:down
```

Why: test containers and networks can clutter Docker Desktop and cause confusion while validating the real instance. Run the npm script, not `docker compose ... down -v` on the test file: the script leaves a container another session holds (see [the testing guide](testing-guide.md#running-the-suites)), and the raw command removes it with its data. `npm run test:down:all` removes held containers too.

---

## Step 3: Choose port/Mongo, then start

Why: this step decides how Ythril should run before you launch containers.

Default stack from `docker-compose.yml`:

- `ythril` (app server)
- `ythril-mongo` (MongoDB Atlas Local with vector search support)
- `ythril-ollama` (vision model for image embedding — media stack)
- `ythril-whisper` (speech-to-text for audio/video — media stack)
- `ythril-unstructured` (document parsing for PDF/DOCX/EPUB uploads)
- `ythril-doc-render` (PDF → page-image rendering for the VLM document-extraction path)
- `ythril-doc-nlp` (candidate mentions for the extraction of conversations; about 3 GB, built on the first start)
- `ythril-ollama-models` and `ythril-whisper-models` (one-shot: they download the vision and speech models, then exit; `ollama` and `whisper` start after them and run offline)

All long-running containers start on `docker compose up -d` — none is behind a Compose profile — and the two model fetchers run first and exit. To run a lean stack, switch the ones you don't need off in `.env`: `OLLAMA_REPLICAS=0` and `WHISPER_REPLICAS=0` drop the vision and speech sidecars together with their model fetch (`--scale ollama=0` would leave the fetch running), `UNSTRUCTURED_REPLICAS=0` does the same for document conversion, and `DOC_NLP_REPLICAS=0` for the extraction of conversations (`docker compose up --scale doc-render=0` leaves out the page renderer). These switches keep the containers from running; Compose still downloads or builds the images, unless you [leave the service out](dependencies.md#leave-a-sidecar-out). To use another model, add it to `OLLAMA_PULL_MODELS` or `WHISPER_PULL_MODELS` in `.env` (spaces or commas between names) and run `docker compose up ollama-models` (or `whisper-models`); a failed download prints a `WARN:` line in `docker compose logs ollama-models`, and `MODEL_PULL_TIMEOUT` (default 1800 seconds) bounds one download. Setting the **images / audio / video** levels to `off` in **Settings → Media Processing** (or `mediaEmbedding.levels` in `config.json`) stops Ythril *calling* the vision/STT sidecars, but does not stop the `unstructured`/`doc-render` document-processing containers — switch those off (`UNSTRUCTURED_REPLICAS=0`, `--scale doc-render=0`) if you don't upload documents.

Option A: keep defaults (port 3200 + bundled MongoDB)

Option B: port `3200` is occupied (use a different host port)

Set `YTHRIL_PORT` in `.env` (Compose auto-loads it, and the base `ports` mapping is `"${YTHRIL_PORT:-3200}:3200"`):

```bash
# .env
YTHRIL_PORT=3201
```

You will open `http://localhost:3201` instead of `http://localhost:3200`.

Note: a `docker-compose.override.yml` with a second `ports:` entry does **not** work here — Compose concatenates `ports` lists across files, so the base `3200` mapping still binds and startup fails. Change the host port with `YTHRIL_PORT`.

How to check what is using 3200 on Windows:

```powershell
Get-NetTCPConnection -LocalPort 3200 -State Listen |
  Select-Object LocalAddress, LocalPort, OwningProcess
Get-Process -Id <PID>
```

How to check what is using 3200 on Linux:

```bash
ss -ltnp '( sport = :3200 )'
# or
sudo lsof -nP -iTCP:3200 -sTCP:LISTEN
```

Option C: use an existing MongoDB instead of bundled `ythril-mongo`

Ythril can use any MongoDB that supports `$vectorSearch` (Atlas Local, Atlas, or MongoDB 8.2+).

Authentication note:

- The bundled `ythril-mongo` in this compose file is internal-only and uses no username/password by default.
- For an external MongoDB, use a real authenticated connection string from your database setup.
- If your username or password contains special characters (`@`, `:`, `/`, `?`, `#`), URL-encode them.

1. Add `MONGO_URI` to the `environment:` block of a `docker-compose.override.yml` for the `ythril` service, so it actually reaches the container. Setting it only as a host shell variable (`$env:MONGO_URI`) does **not** work — Compose does not forward it into the container, and the server reads `MONGO_URI` only from `process.env`.
2. Start only `ythril` and skip dependencies.

Example override:

```yaml
# docker-compose.override.yml
services:
  ythril:
    environment:
      MONGO_URI: "mongodb://ythril_user:YOUR_PASSWORD@my-mongo-host:27017/ythril?authSource=admin&directConnection=true"
```

Atlas connection string (use in place of the URI above):

```text
mongodb+srv://ythril_user:YOUR_PASSWORD@cluster0.example.mongodb.net/ythril?retryWrites=true&w=majority
```

Why `--no-deps`: the default compose file has `ythril` depending on `ythril-mongo`. When you use external MongoDB, you intentionally bypass that local dependency.

Start command (run exactly one):

```bash
# A) Default (port 3200 + bundled MongoDB)
docker compose up -d

# B) Alternate port (after setting YTHRIL_PORT in .env)
docker compose up -d

# C) Existing MongoDB (after adding MONGO_URI to docker-compose.override.yml)
docker compose up -d --no-deps ythril
```

---

## Step 4: Confirm services are healthy

```bash
docker compose ps
curl http://localhost:3200/health
curl http://localhost:3200/ready
```

What `docker compose ps` does:

- Lists the running containers in this compose project (`ythril`, `ythril-mongo`, `ythril-unstructured`, `ythril-doc-render`, and — unless disabled — `ythril-ollama`, `ythril-whisper`). The one-shot model fetchers `ythril-ollama-models` and `ythril-whisper-models` exit when their download ends, and `ps` hides exited containers: `docker compose ps -a` shows them, and `docker compose logs ollama-models` shows a `WARN:` line if a download failed.
- Shows whether each container is running.
- Shows health status when a healthcheck exists (`healthy`, `starting`, `unhealthy`).
- Shows port bindings (for example host `3200` to container `3200`).

Quick interpretation for this install:

- `ythril` should be `Up ... (healthy)`.
- `ythril-mongo` should be `Up ... (healthy)`.
- `ythril` should show `0.0.0.0:3200->3200/tcp` unless you changed host port.

Expected:

- `/health` returns `{ "status": "ok", ... }`
- `/ready` returns `200` with dependency checks when startup is complete

If you mapped a different host port (for example `3201`), replace `3200` in the URLs.

Why both checks:

- `/health` confirms the HTTP process is alive.
- `/ready` confirms backend dependencies are ready for real traffic.

---

## Step 5: Run first-time setup in browser

Open:

- `http://localhost:3200`

If you changed the host port, use that port instead (example: `http://localhost:3201`).

Then:

1. Enter an instance label.
2. Complete setup.
3. Copy the admin token immediately and store it safely.

Important:

- The initial plaintext admin token is shown once.
- Do not pre-create `config/config.json` from `config/config.example.json` for first run unless you intentionally manage config manually.

---

## Step 6: Validate authenticated access

Replace `YOUR_TOKEN`:

```bash
curl -H "Authorization: Bearer YOUR_TOKEN" http://localhost:3200/api/about
```

If you changed the host port, replace `3200` accordingly.

Why: this confirms token auth and core API routing are functioning.

### Check installed Ythril version

The same `/api/about` response includes `version`.

PowerShell:

```powershell
(Invoke-RestMethod -Headers @{ Authorization = "Bearer YOUR_TOKEN" } -Uri "http://localhost:3200/api/about").version
```

curl (raw JSON):

```bash
curl -H "Authorization: Bearer YOUR_TOKEN" http://localhost:3200/api/about
```

If you changed the host port, replace `3200` accordingly.

---

## Step 7: (Optional) Connect an MCP client

Use endpoint:

- `http://localhost:3200/mcp`

Example MCP config:

```json
{
  "mcpServers": {
    "ythril": {
      "url": "http://localhost:3200/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN"
      }
    }
  }
}
```

---

## Data persistence and lifecycle

Persistent data locations:

- Host bind mount: `./config` (config and secrets)
- Docker volumes: `ythril-data`, `ythril-mongo-data`, `ythril-mongo-configdb`, `ythril-mongo-logs`, `ythril-ollama-models`, `ythril-whisper-models`, `ythril-whisper-cache` (`ythril-mongo-logs` holds the search process's and the database runner's logs, where the cause of a database stop is read; `ythril-ollama-models` and `ythril-whisper-models` hold the vision and speech models, ~2 GB, which the sidecars read read-only; `ythril-whisper-cache` is the speech-model cache of installs before 6.6, which `whisper-models` copies from on upgrade and which can be removed afterwards with `docker volume rm <project>_ythril-whisper-cache`)

Common operations:

```bash
# Stop services, keep data
docker compose down

# Start again
docker compose up -d

# Full destructive cleanup (removes persistent data)
docker compose down -v
```

### Wiping Docker's disk (Windows)

`npm run docker:wipe` (or `npm run machine:free -- -Wipe`) deletes Docker Desktop's data disk: every image, container and named volume. Data in bind mounts survives it; with the override in [Workstation (Docker) setup](#workstation-docker-setup--one-time) that is `local-data/` and `config/`.

While the engine answers, the wipe first records the instance running from this checkout in `local-data/owner-instance/owner-instance.json` (services, images, builds, bind mounts and the commit; never an environment, and of a build only its argument names), stops it cleanly, and after Docker is back rebuilds every service with a `build:` at that commit (passed as the `GIT_REVISION` build argument, which the Ythril image keeps as its `org.opencontainers.image.revision` label; `unknown` when unset) and starts the recorded services with `docker compose up --wait`. The commit is the one the running images were built at, read from that label when every built service carries it, else the checkout's HEAD; the wipe says so when the two differ.

`npm run machine:free`, with or without `-Wipe`, frees the whole machine and ignores holds: it removes the test stack with its volumes, a container another session holds (`YTHRIL_TEST_STACK_HOLDS_DIR`, see [the testing guide](testing-guide.md#running-the-suites)) included, and restarts Docker, which ends every hold in any case.

It refuses, before stopping anything (and, with `machine:free -- -Wipe`, before it removes the test stack or prunes), when this checkout's compose project holds a named volume, running or not, that the compose file's `x-ythril: disposable-volumes:` list does not name, and always one at `/data`, `/data/db` or `/data/configdb`: the default `ythril-data`, `ythril-mongo-data` and `ythril-mongo-configdb` volumes are refused, so bind them as the override does first. Only the model volumes and the log and search-index volumes are named there; the models are fetched again by `ollama-models` and `whisper-models` at the next `docker compose up`, which then waits for the download. It is a list rather than a label on each volume because adding a label to an existing volume makes `docker compose up` offer to recreate it, which deletes it. It refuses as well while another project runs besides the test stack, because the wipe deletes it and brings back only this checkout's instance. At the same point, before anything is removed, it also refuses a pending record that neither `-UseRecord` nor `-DiscardRecord` was told about, a drive that would not hold the rebuild, and a registry the rebuild pulls from (Docker Hub, and npm for a built service) that does not answer. Volumes of other projects and anonymous volumes are not checked: the wipe deletes them. Not checked, and so deleted with the disk: an external volume (declared `external: true` or made by hand, so it carries no project label of this checkout's), a stopped instance of this checkout that was started under another project name (`-p`, or the variable that sets compose's project name; a running one is refused as another project), and everything while the engine is down. The check needs Docker 23 or newer (`docker volume ls --format json`) and, for a stopped instance, a compose that reports the project name from `compose config`: with an older Docker or a compose that does not report the name, the wipe refuses rather than passes, and so does a stopped instance whose `.env` is missing. The check runs only while the engine answers; with the engine down nothing is checked.

A wipe that stopped part-way leaves its record pending, and the next one refuses until told: `-UseRecord` restores that record, `-DiscardRecord` replaces it, and `-RestoreOnly` brings the recorded instance back without deleting anything. When the engine did not answer, nothing is recorded and the wipe ends by naming the `docker compose up` to run yourself. `npm run docker:compact` stops and brings back the same instance on its own.

---

## Update to newer image version

```bash
docker compose pull
docker compose up -d
```

Why: pulls latest images and recreates containers while keeping volumes (data).

---

## Quick troubleshooting

1. Port 3200 already in use

- Symptom: compose fails to bind `0.0.0.0:3200`.
- Fix: stop the conflicting process, or set `YTHRIL_PORT` in `.env` to a free host port (e.g. `YTHRIL_PORT=3201`) and use `http://localhost:3201`. Do **not** add a second `ports:` entry via `docker-compose.override.yml` — Compose concatenates `ports` lists, so the base `3200` mapping still binds and startup fails.

1. UI opens but setup/auth fails
   - Check logs:

     ```bash
     docker compose logs -f ythril
     ```

2. Ready check stays non-ready
   - Wait for MongoDB initialization.
   - Check mongo container status:

     ```bash
     docker compose logs -f ythril-mongo
     ```

3. Docker Desktop still shows stale resources
   - Refresh UI and run a clean down:

     ```bash
     docker compose down -v --remove-orphans
     ```

---

## Enable Networks (Workstation)

Use the UI wizard in **Settings -> Networks -> Enable Networks**.

What this does:

- Makes your workstation reachable from other Ythril instances via a public hostname.
- Installs and configures a Cloudflare Tunnel so traffic reaches your local Ythril securely.

Prerequisites:

- You are running Ythril on your own workstation.
- You can sign in as admin (and provide MFA code if enabled).
- You have a Cloudflare account with a domain managed in Cloudflare DNS.

### Workstation (Docker) setup — one-time

The `docker-compose.override.yml` file is gitignored and not included in the repo. Create it once in the project root with the following content, then commit it nowhere (it stays local):

```yaml
# docker-compose.override.yml — local workstation overrides, not committed
services:
  ythril:
    build: .
    image: ythril-local
    # Built from this checkout, never pulled: `docker compose pull`, and the restore after a
    # Docker wipe, must not look for `ythril-local` in a registry.
    pull_policy: never
    extra_hosts:
      - "host-gateway:host-gateway"
    volumes:
      - ./local-data/ythril:/data
      - ${USERPROFILE}/.ythril-local-connector:/home/node/.ythril-local-connector:ro
    environment:
      YTHRIL_LOCAL_AGENT_URL: http://host-gateway:38123
      YTHRIL_LOCAL_AGENT_ALLOW_REMOTE: "true"
      YTHRIL_LOCAL_AGENT_ALLOW_INSECURE: "true"
      # cloudflared runs on Windows and must forward to the host-exposed port,
      # not the internal container port 3200. Set YTHRIL_PORT in .env if you use a
      # non-default host port (e.g. YTHRIL_PORT=3210).
      YTHRIL_LOCAL_AGENT_ORIGIN: http://localhost:${YTHRIL_PORT:-3200}

  ythril-mongo:
    volumes:
      - ./local-data/mongo/db:/data/db
      - ./local-data/mongo/configdb:/data/configdb
```

After creating this file, rebuild and restart the stack:

```powershell
docker compose build
docker compose up -d
```

### Start the local connector

The Ythril container cannot spawn processes on your Windows host, so the local connector must be started separately. Run this in a terminal in the project root:

```powershell
npm run local-connector:start
```

Note: `local-connector:start` runs the compiled output under `server/dist/`, which is gitignored and is **not** produced by `docker compose build` (that builds the image, not your host `dist/`). Build it on the host first:

```powershell
npm install
npm run build:server
npm run local-connector:start
```

Or run straight from source with tsx (after `npm install`; the script builds the schema package it imports first, and nothing else):

```powershell
npm run local-connector:dev --workspace=server
```

Keep this terminal open (or set it up as a startup item) — the connector must be running before you use the wizard.

Why: the wizard communicates with a small HTTP helper process (`local-agent-connector`) that runs on Windows and executes cloudflared on your behalf. This process cannot be started from inside the Docker container.

#### Local connector environment variables

Every one is optional — the defaults are what the wizard expects, so change these only if your setup differs.

| Variable | Default | What it does |
|---|---|---|
| `YTHRIL_CONNECTOR_PORT` | `38123` | Port the connector listens on. The Ythril container reaches it at this port via host-gateway, so changing it means changing the local-agent URL to match. |
| `YTHRIL_CONNECTOR_BIND_HOST` | `0.0.0.0` | Bind address. `0.0.0.0` is deliberate so the container can reach it; see the security note below before narrowing it. |
| `YTHRIL_CONNECTOR_TOKEN` | *(none)* | Bearer token the connector requires. Ythril injects this automatically when it spawns the connector; set it by hand only when running the connector standalone. |
| `YTHRIL_CONNECTOR_TOKEN_FILE` | `~/.ythril-local-connector/token` | Where the token is read from when it is not supplied via the environment. |
| `YTHRIL_CONNECTOR_TUNNEL_NAME` | `ythril-local` | Name of the cloudflared tunnel the connector creates or reuses. |
| `YTHRIL_CONNECTOR_CLOUDFLARED_BIN` | `cloudflared` (from `PATH`) | Full path to the cloudflared executable. Set this when installation succeeded but the binary is not yet on `PATH` in the current session. |
| `YTHRIL_CONNECTOR_ALLOW_SERVICE_INSTALL` | `true` on Windows, `false` elsewhere | Whether cloudflared may be installed as a service so the tunnel survives reboots. See "Service install" below. |

The Ythril side of the same link:

| Variable | Default | What it does |
|---|---|---|
| `YTHRIL_LOCAL_AGENT_URL` | loopback default | Where Ythril reaches the connector. |
| `YTHRIL_LOCAL_AGENT_TOKEN` | *(none)* | Bearer token Ythril presents to the connector. Normally generated at spawn time. |
| `YTHRIL_LOCAL_AGENT_TOKEN_FILE` | connector's token file | Read when the token is not supplied via the environment. |

**Where the token lives, and who can read it.** The setup script writes the token twice, and both copies are private to
you: the connector's token file (`~/.ythril-local-connector/token`) is mode `0600` inside a state directory of mode
`0700`, and the repository's `.env`, which carries the same token as `YTHRIL_LOCAL_AGENT_TOKEN`, is `0600` too. The
script sets the modes on every run, so a directory or file an earlier version made more open is tightened. On Windows,
which has no Unix modes, the script gives the same files and the state directory an owner-only ACL (inheritance
removed, the current user the only entry) and stops if it cannot. The token never appears in a process's argument list,
where any local user could read it.

The Ythril container reads the token from `YTHRIL_LOCAL_AGENT_TOKEN`, which compose passes through from `.env`; the
token file mounted into it is only a fallback. A Linux host whose user id is not `1000` (the container's user) cannot
offer that fallback: the `0600` file belongs to a user the container is not, so it is unreadable there and the
environment variable is the only way the container learns the token. Keep `.env` filled in, and do not loosen the
file's mode to make the fallback work.

### Run the wizard

Once the connector is running:

1. Open **Settings -> Networks -> Enable Networks**.
2. Enter your public hostname (e.g. `ythril.example.com`).
3. Check "I understand this can install software, open Cloudflare login, create/update tunnel and DNS records, and start a background tunnel process/service on this machine."
4. Click **Run automatically**.

What happens on a fresh machine:

- `cloudflared` is installed automatically via winget (Windows) if not present.
- If you have never logged into Cloudflare from this machine (`~/.cloudflared/cert.pem` absent), the wizard opens the system browser for a one-time OAuth flow. Complete the authorization — the wizard waits and then continues automatically.
- The tunnel is created (or reused if it already exists), DNS is routed, `~/.cloudflared/config.yml` is written, and the tunnel process is started.
- Your public URL is set in the wizard automatically.

The acknowledgement checkbox is required precisely because these are real, persistent changes on your machine. DNS overwrite is a separate opt-in toggle (off by default) — enable it only if you intentionally want to replace an existing DNS record.

### Subsequent runs

On machines where `cert.pem` already exists and the tunnel is already created, the wizard is idempotent — clicking "Run automatically" again is safe and just re-validates/restarts the tunnel.

### Tunnel persistence (Windows service)

On Windows the wizard installs cloudflared as a Windows service automatically so the tunnel survives reboots without any manual intervention. When the wizard calls service install, a UAC elevation dialog will appear — click **Yes** to allow it.

If service install is intentionally unwanted, set `YTHRIL_CONNECTOR_ALLOW_SERVICE_INSTALL=false` in the environment before starting the local connector. In that case the connector will start cloudflared as a background process instead, but it will not survive reboots automatically.

Server note:

- On real servers, keep the local connector disabled. `YTHRIL_LOCAL_AGENT_ENABLED` is unset by default.

---

## Cloudflare Setup (Detailed)

This section is a full walkthrough for the Cloudflare side of workstation networking.

### Goal

Expose only your Ythril HTTP service to the internet through Cloudflare Tunnel, not your full workstation.

### Before you start

1. You own a domain (or subdomain) you can manage in Cloudflare.
2. Your Cloudflare zone status is **Active** (nameserver change completed).
3. Local Ythril works first (for example `http://localhost:3200/health`).

### Step A: Add your domain to Cloudflare (one-time)

1. In Cloudflare dashboard, click **Add a domain**.
2. Follow onboarding and copy the two Cloudflare nameservers.
3. Update nameservers at your registrar.
4. Wait until Cloudflare shows zone status **Active**.

Why this matters: `cloudflared tunnel login` requires an active zone. If no active zone exists, login may not complete and no `cert.pem` is written.

### Step B: Run one-click setup

Open **Settings -> Networks -> Enable Networks** and run one-click setup.

Start the local connector first (`npm run local-connector:start`), then click **Run automatically**.

On first run (no `cert.pem` yet), the wizard automatically runs `cloudflared tunnel login`, which opens your system browser for a one-time authorization. Complete it — the wizard waits and continues automatically.

Expected success signals:

- `C:\Users\<you>\.cloudflared\cert.pem` exists
- One-click setup completes and your public URL is set to `https://<your-hostname>`

### Step C: Manual Cloudflare fallback only

You normally do **not** need this section when one-click works.

Use these steps only if one-click reports DNS/tunnel mapping errors.

Manual path (Cloudflare dashboard):

1. Open **Zero Trust -> Networks -> Tunnels**.
2. Select your tunnel.
3. Open **Public Hostnames** and click **Add a public hostname**.
4. Set values:
   - **Subdomain**: e.g. `ythril`
   - **Domain**: your zone
   - **Service type**: `HTTP`
   - **URL**: `http://localhost:3200` (or the host port you set with `YTHRIL_PORT`)
5. Save.

This usually creates the DNS record for you.

CLI fallback (only if needed):

```bash
cloudflared tunnel route dns --overwrite-dns ythril-local your-hostname.example.com
```

### Step D: DNS proxy mode

Use **Proxied** (orange cloud ON) for the Ythril hostname.

Why:

- Public clients connect with HTTPS to Cloudflare edge.
- Cloudflare forwards through the tunnel to your local Ythril service.
- Your local origin can stay HTTP on localhost.

### Step E: Set Ythril public URL

In Ythril network settings, set your public URL to your Cloudflare hostname, for example:

- `https://ythril.example.com`

Do not use the one-time Cloudflare login callback URL as your service URL.

### Security model

With this setup, internet traffic reaches only what the tunnel hostname maps to.

- Good: hostname mapped to Ythril only.
- Good: the local connector is guarded by a bearer token, not by its bind address. It binds `0.0.0.0` by default (deliberately, so the Docker container can reach it via host-gateway), so do not rely on the bind for isolation. Operators who want to tighten the bind can set `YTHRIL_CONNECTOR_BIND_HOST`.
- Good: the token is kept private on disk. The setup script writes `.env` and the connector's token file at `0600` and the state directory at `0700` (an owner-only ACL on Windows), so another account on the machine cannot read the token the whole link rests on (see *Where the token lives, and who can read it* above).
- Avoid: adding extra ingress rules for unrelated local ports.

### Validation checklist

1. Local health works:

   ```bash
   curl http://localhost:3200/health
   ```

2. Public health works (replace hostname):

   ```bash
   curl https://ythril.example.com/health
   ```

3. Authenticated API works through public URL:

   ```bash
   curl -H "Authorization: Bearer YOUR_TOKEN" https://ythril.example.com/api/about
   ```

### Troubleshooting (Cloudflare-specific)

1. Error: "Cloudflare login did not complete (cert.pem still missing)"
   - Cause: browser window was closed before authorizing, or the 5-minute wizard timeout expired before you clicked Authorize.
   - Fix: ensure zone is **Active**, run `cloudflared tunnel login` in a terminal to authorize manually, then click Run automatically again.
2. Browser did not open during wizard
   - Cause: on headless or remote systems, `cloudflared tunnel login` cannot open a browser.
   - Fix: run `cloudflared tunnel login` in a terminal on the same machine — copy and visit the URL it prints — then click Run automatically again.
3. Public hostname resolves but app does not load
   - Check tunnel public hostname maps to `http://localhost:3200` (or your actual port).
   - Verify Ythril container is healthy with `docker compose ps`.
4. Connection works on localhost but not public hostname
   - Verify DNS record is proxied.
   - Verify tunnel is connected in Cloudflare dashboard.
   - Verify local firewall is not blocking local process binding unexpectedly.
