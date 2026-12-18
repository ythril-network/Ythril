# Hosting

> Part of the [Ythril Integration Guide](../integration-guide.md).

## Hosting

### Containers

The Docker Compose stack runs two containers:

| Container | Role |
|-----------|------|
| `ythril` | Brain server — REST API, MCP endpoints, Angular web UI (port 3200) |
| `ythril-mongo` | MongoDB Atlas Local with `mongot` sidecar for `$vectorSearch` (default) |

On first start, MongoDB needs to elect a replica set primary (up to ~3 minutes). The server prints the startup banner when ready.

### MongoDB Flexibility

Ythril requires a MongoDB instance that supports the `$vectorSearch` aggregation stage for semantic recall.  Any of the following work:

| MongoDB flavour | `$vectorSearch` | Notes |
|---|---|---|
| `mongodb/mongodb-atlas-local` (default) | ✓ | Bundled in `docker-compose.yml`; zero-config for new deployments |
| Managed MongoDB Atlas (M10+) | ✓ | Set `MONGO_URI` to your Atlas connection string |
| MongoDB 8.2+ (community / enterprise) | ✓ | Native support — no `mongot` sidecar required |
| MongoDB < 8.2 (vanilla) | ✗ | `recall` tool disabled; all other features work |
| Any of the above, as a replica set with change streams and an oplog window | required | The triple index of an RDF space follows the database's change stream, so a single `mongod` with no replica set is not supported. The oplog should span the longest time Ythril is stopped (hours, not days): an index whose stopping point the oplog no longer holds is rebuilt in the background and its queries read the records meanwhile (`ythril_rdf_index_rebuilds_total`), so nothing is lost. The bundled container and Atlas are replica sets. |

**Using an existing MongoDB 8.2+ cluster** — remove the `ythril-mongo` service from `docker-compose.yml` and point `MONGO_URI` at your cluster. Include the database name in the URI path (recommended):

```yaml
environment:
  MONGO_URI: mongodb://mongodb-0.example.com:27017/ythril?directConnection=true
```

**Using managed Atlas** — provide the `mongodb+srv://` connection string with the database name:

```yaml
environment:
  MONGO_URI: mongodb+srv://user:pass@cluster0.example.mongodb.net/ythril?retryWrites=true
```

> **Database name:** Ythril reads the database name from the path component of `MONGO_URI`. If no database name is specified in the URI, it falls back to `"ythril"`. All operations — including dump/restore — use the resolved name.

On startup, Ythril probes for `$vectorSearch` support and logs the result:

```text
  ✓ $vectorSearch available (MongoDB 8.2.1)
```

or, if unavailable:

```text
  ✗ $vectorSearch not available (MongoDB 7.0.0) — semantic search (recall) will be disabled
    Upgrade to MongoDB 8.2+, use Atlas Local, or connect to managed Atlas
```

If `$vectorSearch` is unavailable, all non-search operations (storing facts, entities, edges, files, sync) continue to work normally.  Only the `recall` MCP tool returns an error until a supported MongoDB is connected.

### Startup Output

**First run:**

```text
  ythril  ·  first-run setup required

  Open http://localhost:3200 to get started
```

**Configured:**

```text
  ythril  ✓ ready  ·  http://localhost:3200
```

### Debug Logging

```bash
DEBUG=1 docker compose up
```

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `CONFIG_PATH` | `/config/config.json` | Path to config file inside container |
| `DATA_ROOT` | `/data` | Root directory for file storage |
| `MONGO_URI` | `mongodb://ythril-mongo:27017/ythril?directConnection=true` | MongoDB connection string — any `$vectorSearch`-capable MongoDB works. The database name in the URI is used for all operations. **Options in the query string win.** Unless the string names them, the client runs with `connectTimeoutMS=10000`, `heartbeatFrequencyMS=5000` and `serverSelectionTimeoutMS=10000`, so a database that accepts connections and then stops answering is noticed, and an operation in flight when that happens ends with a retryable `503` (see [A failure of the store](03-auth-and-limits.md#a-failure-of-the-store-is-a-503-and-says-so-in-a-field)) instead of waiting out the driver's own, much longer, defaults. `serverSelectionTimeoutMS` in the string is honoured as well: before, the built-in figure replaced it without a word. The figures the client runs with, and which of them the string supplied, are logged once at start (`MongoDB client options: …`). `0` means *no limit* to the driver, so a term set to `0` removes its part of the bound; a `loadBalanced=true` string has no monitor, and only the selection wait applies. **Do not set `socketTimeoutMS` below your slowest legitimate read**: it ends healthy operations as readily as dead ones. A `timeoutMS` has no effect, and the server says so at start (the `YTHRIL_WRITE_TIMEOUT_MS` row says why). **Leave `retryWrites` unset (true)**: a transaction the write bound ends is sealed by a retryable write that carries the session's next transaction number, so a statement or commit of it that reaches the server late is refused instead of holding what it wrote; with `retryWrites=false` the driver sends no transaction number, nothing can be sealed, and the server says so once at start (`MongoDB connection string: retryWrites=false …`). `waitQueueTimeoutMS` is opt-in and absent by default: when you set it, a request that waits that long for a free connection answers the same retryable `503` as any other failure of the store. A changed `MONGO_URI` takes a restart. An **empty** `MONGO_URI` counts as unset: the server connects to the URI `config.json` holds, or this default. |
| `NODE_ENV` | `production` | Node environment |
| `PORT` | `3200` | HTTP listen port |
| `CLIENT_DIST` | (resolved from the image layout) | Directory the built Angular client is served from. Set by the Dockerfile; override it only when running the server against a client build in a non-standard location — a local dev checkout, or an image you re-layered. |
| `MODEL_CACHE_DIR` | `/app/model-cache` in the image, else `<DATA_ROOT>/.model-cache` | Where the bundled embedding model's weights are cached; the embedding process the server starts reads them from here. Baked into the image so a cold start does not download them; the `DATA_ROOT` fallback is for running from source. Point it at a persistent volume if you strip the cache out of your image, or **every** boot re-downloads the model. |
| `HF_HUB_OFFLINE` / `TRANSFORMERS_OFFLINE` / `YTHRIL_MODELS_OFFLINE` | `1` in the image, unset when running from source | Forbid fetching a model at runtime. Any of the three, set to anything other than `0`/`false`/`no`/empty, stops the bundled embedding model from reaching `huggingface.co`: a model that is not in `MODEL_CACHE_DIR` fails to load, with an error naming the cache and this flag, instead of being downloaded. The first two are the names the wider ecosystem uses (Python's `huggingface_hub` reads them, and `docker-compose.yml` already sets `HF_HUB_OFFLINE` on the `unstructured` sidecar); transformers.js reads none of them, so Ythril maps them itself. Set `HF_HUB_OFFLINE=0` in the image if you deliberately want to switch to a model it does not carry. The flags are read when the embedding process starts, so changing one while the server runs restarts that process at the next embed, and a model that had failed to load is tried again. |
| `DEBUG` | (unset) | Set to `1` for verbose logging |
| `MONGO_CONNECT_RETRY_MS` | `30000` | How long the **first** MongoDB connection may spend retrying before boot gives up. A container orchestrator's healthcheck can report MongoDB healthy while it is still finishing startup, so the first driver connection can have its socket reset mid-handshake — which used to kill the process outright. Only "not up yet" failures are retried: network errors and timeouts, server selection, a node that is not yet a primary or cannot yet serve reads (a restart, a step-down, an election), a connection pool with no free connection or one that is closed, a client or topology that is closed or not yet connected, and any error the driver itself labels retryable. Bad credentials, missing credentials, a malformed connection string and an error that is merely named like a store failure fail immediately, because waiting cannot help and retrying would turn a clear error into a boot that appears to hang. Each retry says so in the server log with the error's name and, when the server gave one, its code and code name (`MongoDB not ready yet (MongoNetworkError, attempt 3); retrying in …`). Backoff is jittered so several instances starting together do not retry in lockstep. |
| `YTHRIL_WRITE_TIMEOUT_MS` | `30000` | How long one database operation may take while a **seq hold** is open — the short window in which a write has taken its sequence number and every seq-paged reader of the space (a peer's pull, the push loop, the scanners) waits below it — and on every sync push door. The bound ends a write in two steps, in this order: the **server** first (the operation carries `maxTimeMS` = the bound), then the **client** 500 ms later as a backstop for a server that cannot answer or that received the command late (the server's deadline starts when the command *arrives*, the client's when it is *sent*). The backstop aborts the driver call and then **ends the server operation before it answers**: every such write carries a unique driver `comment` (`ythril-write-bound:<uuid>`), the operation is found by it in `$currentOp` (this connection's own operations), `killOp`'d, and `$currentOp` is asked again until twice in a row nothing is found, within at most 400 ms. Only then is the hold released and the caller answered a retryable `503`, so a write the bound ended does not land afterwards, and replication of the space continues. The 500 ms and the 400 ms together stay under the second the hold deadline's ceiling keeps below what a sender waits (a test derived from the constants holds that). **What is guaranteed, exactly:** the answer is not given while the write's server operation is known to be alive, except when it could not be confirmed gone in those 400 ms (the server refused the question, did not answer, or the operation is one `killOp` does not end, such as an upsert blocked behind another session's uncommitted insert); the caller is then answered anyway and the log line below is an `ERROR` that says the write may still be alive. **The residual:** a command still on its way to the server when the second look is made arrives after it and runs alone; the driver abort drops the connection it travels on, which drops most of them, and the second look catches one that is a round trip late, but a command delayed past both is not caught (closing that needs a token the write itself carries, which a plain write cannot). The connection's database user needs no extra right to list and kill its own operations on a deployment without access control; with access control, a user that may not do so leaves every backstop unconfirmed and logged as above. Background housekeeping jobs have their own per-operation figure, `YTHRIL_HOUSEKEEPING_OP_TIMEOUT_MS`. Minimum `1000`; `0` is refused, because to the driver it means *no bound*. A read inside a hold is bounded the same way (the bound as its `maxTimeMS`, and a client backstop that ends the call and closes its connection), and so is every statement of a transaction. A `timeoutMS` in `MONGO_URI` has no effect: the MongoDB driver ignores it (from 7.8.0, after CVE-2026-119179, where it could hand one call another's answer), and the server says so once when it connects (`MongoDB connection string: timeoutMS has no effect`). A `socketTimeoutMS` in `MONGO_URI` does act: one shorter than this bound ends the socket read on the client before the server's deadline, so leave it unset or above the bound, and the server says so once when it connects if it is below it (`MongoDB connection string: socketTimeoutMS=… is below the write bound`). When the client backstop is what ended a write (the server could not answer by its own deadline), the server log says so once, naming the collection and its space: `Write bound: the server did not answer … on <collection> (space <space>) by its own deadline`, followed by what became of the server operation: killed and gone (a warning), or `could not be confirmed gone` (an error). |
| `YTHRIL_HOLD_DEADLINE_MS` | `45000` | How long one record-position hold, or one file-tombstone position hold, may last in all, whatever it writes; each operation inside gets what is left, up to `YTHRIL_WRITE_TIMEOUT_MS`. The default is three quarters of the 60 s a peer waits for a push answer, so a stalled push answers `503` before the sender gives up, and a value within a second of those 60 s is refused at boot for the same reason: the last operation of a hold can be answered up to 500 ms after the deadline (the client backstop) and then up to 400 ms more while the backstop ends the server operation (see `YTHRIL_WRITE_TIMEOUT_MS`), and those two margins plus the ceiling stay under the 60 s (held by a test derived from the constants). A hold older than half of it is named in the server log (`record position held …`). Minimum `1000`. |
| `YTHRIL_WRITE_REQUEST_STRICT` | unset | Set to `1` (or `true`) by the runner of the database specs (`npm run test:standalone:db`), never in a deployment. A write to a record collection of a space with RDF on, made while no write request is open (the doors open one: every REST request that may write, every MCP tool call, every sync arrival), is then refused at the database door with an error that names where it came from, so a door that forgot to open a request is found by the test that drives it. Unset, such a write joins a marker of its own (a stamped write of several rows, or a command that commits one document at a time) or goes unmarked (one commit). Read on every write. |
| `YTHRIL_HOUSEKEEPING_OP_TIMEOUT_MS` | `240000` | How long one database operation of a background housekeeping job (the retention sweep, the queue and cleanup walks, the drains) may take before it is ended; a job does not run to a deadline of its own, so each operation is ended on its own. A write ended this way did not happen: it answers the same timeout as a write inside a seq hold (see `YTHRIL_WRITE_TIMEOUT_MS`) and cannot land afterwards. The default is below the five-minute interval the jobs run on, so one stuck operation ends before the next run starts, and well above a healthy bulk delete, so a slow job is not cut off. Minimum `1000`, maximum `3600000`; `0` is refused, because to the driver it means *no bound*. Where a housekeeping job runs inside a seq hold, the shorter of the two figures applies. An operation ended by this bound costs the job the one space it was working in, never the other spaces: the job reports it and goes on (see [Background jobs and the spaces they walk](11-setup-api.md#background-jobs-and-the-spaces-they-walk)). Read at start: restart to change it. |
| `SHUTDOWN_DRAIN_MS` | `8000` | How long in-flight HTTP requests get to finish after SIGTERM before their connections are forced shut. On SIGTERM the server stops watching `config.json`, waits up to 2 s for a config reload already running (that wait comes out of this budget), stops every schedule so none is armed again, then stops accepting new connections and waits for the running ones, and **alongside that drain, for a sync cycle in flight: it stops at its next page, never mid-page** (a trigger that arrives once shutdown has begun is refused `503 shutting_down`; the cycle wait is bounded at 5 s and never past the time the drain has left), then flushes config and closes MongoDB. A cycle that does not stop in time is logged by network and is ended by the database closing; the page it was on is re-sent next cycle, and the mark has not passed it. After the drain it also waits for the background work the server started and did not wait for (an audit row, a snapshot, a sweep): **at most 3 s, and never longer than what is left of this budget**, so a slow drain leaves it less or none. A job still running then is named in one warning, with its kind, space and age, and is ended by the database closing; the warning names the jobs whose work lives in memory only as not resumed (`ingest`, `audit-row`, `webhook-delivery-record`, `webhook-test-delivery`, `member-notice`, `network-note`, `dupe-rules`), names the jobs the shutdown's final webhook flush finishes as handed to the final webhook flush (`webhook-emit`, `webhook-retry-write`), which logs any it loses, and says the rest are resumed or redone after the next start. When more than 20 jobs run, it names the first 20 and counts the others by kind. The default is sized for **Docker's 10 s stop grace period** — the whole drain plus the flush has to fit inside it or the container is SIGKILLed mid-write anyway. Kubernetes allows 30 s by default, so raise this if your orchestrator gives you longer. |
| `SHUTDOWN_READY_GRACE_MS` | `2000` | How long to keep serving after `/ready` starts returning **503**, before the drain begins. On SIGTERM the server reports not-ready immediately so an orchestrator takes it out of rotation; this is the window for a readiness probe to notice. Kubernetes' default probe period is 10 s, so some probes will miss a 2 s window — raise it if your rolling updates still drop requests. **Set it to `0` on a single-instance deployment**: there is no load balancer to inform and the wait is pure delay. Comes out of the same stop-grace budget as `SHUTDOWN_DRAIN_MS`. `/health` (liveness) keeps returning 200 throughout — a liveness probe that fails on SIGTERM invites a SIGKILL mid-drain. |
| `RECALL_BUDGET_MS` | `25000` | End-to-end budget for one recall call. Every hop runs in series — embed the query, the per-type vector searches, the lexical channel, the cross-encoder — and each has its own timeout with nothing watching the total. This sits under the ~30 s a typical MCP client waits, so the server stops working before the caller stops listening. It is a **budget, not a hard abort**: the only hop it can cancel is the reranker, because that is the only optional one. **It is also the deadline of a traversal** (`traverse > 0`) on `recall` and `similar`: every walk query runs under what is left of it, and a walk that runs out ends the answer at the last whole match with `truncatedBy: "deadline"` and `nextSkip`. |
| `RERANK_MIN_BUDGET_MS` | `3000` | Below this much remaining budget the reranker is **skipped** rather than started, and recall returns the fused order. Starting a cross-encoder pass that cannot finish burns time that was needed to return the answer; a slightly worse ranking delivered beats a perfect one the caller has already given up on. The skip is logged. |
| `READ_SPILL_TOKEN_MAX_MB` | `64` | How many megabytes of read spills one token may hold — the part of a `recall` or `similar` answer that did not fit, kept for the token that asked (see [Reading a spill](04a-recall-api.md#reading-a-spill-get-apibrainspillsid-and-mcp-read_spill)). Measured as **raw JSON**, not as stored, because the decompressed size is what a reader pays. Past it a token's **own** oldest spills are evicted to make room; a single spill larger than the whole share is refused (`spillRefused: over-share`) and the answer keeps `nextSkip`. `1`–`16384`. |
| `READ_SPILL_TOKEN_MAX_COUNT` | `50` | How many read spills one token may hold. Past it, the token's own oldest spill is evicted — reading it then answers `410`. `1`–`100000`. |
| `READ_SPILL_INSTANCE_MAX_MB` | `1024` | How many megabytes of read spills the whole instance holds, raw JSON. At the ceiling a new spill is **refused** (`spillRefused: instance-ceiling`) rather than evicting another caller's — a busy token cannot push out somebody else's results. Spills live outside every space: they count toward no space's storage and no quota, and no backup carries them. `1`–`1048576`. |
| `METRICS_TOKEN` | (unset) | When set, `GET /metrics` requires this exact value as a Bearer token — the recommended path for Prometheus scrape configs. If unset, the endpoint falls back to requiring a valid admin PAT. |
| `TRUST_PROXY` | `false` | Express `trust proxy` setting (overrides the `trustProxy` config key). Default `false` — `req.ip` comes from the socket. **Set this when running behind a reverse proxy**, to the exact number of proxy hops (e.g. `1`), *not* `true` (which trusts the whole `X-Forwarded-For` chain and is client-spoofable). Also accepts `loopback` or a comma-separated CIDR/IP list. Rate limiting, the audit log and the per-address half of the second-factor lockout key on `req.ip` (the address key of [wrong second-factor codes](03-auth-and-limits.md#wrong-second-factor-codes-lock-the-token) counts only when this is set, or when the connection's own address is a public one), so a wrong value here is a security setting. It is read once at boot: **a change applies on restart**. |
| `SYNC_ALLOW_PRIVATE_PEERS` | `false` | Allow sync **peer URLs** to resolve to private/reserved addresses (RFC-1918, CGNAT, IPv6 ULA) — for same-host or LAN networks (overrides the `allowPrivatePeers` config key). Default `false`: sync connects only to public peers, and any peer that tries to move its URL onto a private address is refused. Even when `true`, crown-jewel addresses (loopback, link-local / cloud IMDS `169.254.169.254`, unspecified) stay blocked. |
| `MCP_OAUTH_TOKEN_TTL_DAYS` | `90` | Lifetime (in days) of PATs minted by the MCP OAuth browser-connector flow. Tokens expire after this many days, so an abandoned connector leaves no permanent credential behind; the connector re-consents when its token lapses. Each connector holds **one** token that a fresh consent rotates (never accumulates), and the total connector-token count is capped. Set to `0` to disable expiry (tokens never expire) if you need long-lived connector credentials. |

### A Malformed Setting Stops the Boot

Every numeric setting in the table above is **validated at start-up**, before the config file is read. A value
that is present but not a whole number in range makes the instance refuse to start, naming every offender at once:

```text
[ERROR] Refusing to start: 2 environment settings are malformed.
[ERROR]   • SHUTDOWN_DRAIN_MS="8OOO" is not usable — it is not a number. It sets how long in-flight requests
          get after SIGTERM, and must be a whole number between 0 and 300000.
[ERROR]   • RECALL_BUDGET_MS="30_000" is not usable — it is not a number. …
```

An **empty** value means "not set" and uses the documented default, which is the usual way to clear a setting in a
compose file. Surrounding whitespace is ignored, so a YAML block scalar cannot break a value.

This is deliberately a refusal rather than a fallback, because **a typo is never a preference.** These were read
with an unchecked `Number()`, so a mistyped value became `NaN` — and `NaN` does not fail, it quietly changes
behaviour. Measured:

| a typo in | did | so |
|---|---|---|
| `SHUTDOWN_DRAIN_MS` | `setTimeout(fn, NaN)` fires after **0 ms** | the graceful drain did not drain: in-flight requests were cut off at SIGTERM |
| `MONGO_CONNECT_RETRY_MS` | `elapsed < NaN` is **false** | zero retries, so a MongoDB that was still starting killed the boot |
| `EMBEDDING_DIMENSIONS` | serialises as **`null`** | the vector index was created with a null dimension |
| `RECALL_BUDGET_MS` | every comparison **false** | the recall budget silently stopped applying |

Two of those are guarantees this guide documents, lost without a word. `PORT` was the one already safe — Node
refuses `listen(NaN)` outright — and that is now the behaviour of all of them.

### Data Persistence

All persistent data lives in named Docker volumes:

| Volume | Contents |
|--------|----------|
| `ythril-data` | File storage (`/data/files/{spaceId}/`), upload chunks, media/face-model files |
| `ythril-mongo-data` | Brain data: facts, entities, edges, tombstones |
| `ythril-mongo-configdb` | MongoDB replica set keyfile |
| `ythril-mongot-data` | The vector-search index files (`/data/mongot`), rebuilt from the database when the volume is empty, so a Docker wipe may delete it; the first start after an upgrade to a Compose file that has it rebuilds the index |
| `ythril-mongo-logs` | The search process's log (`mongot.log`, beside the image's own `mongod.log`): where the cause of a database stop is read. Logs only, so a Docker wipe may delete it |

**The data volume should support hard links.** A file move gives the file its new name by a hard
link before it removes the old one, which is what makes a move unable to overwrite a file that appears at the destination
in that instant. A volume that refuses hard links (some network and FUSE file systems) still works: the move falls back
to a rename, `ythril_file_move_link_fallback_total` counts every such move and the log says so once an hour while it recurs, and a process outside
Ythril that writes at the destination in that same instant can be overwritten. A local volume of Docker, Kubernetes or a
host disk needs nothing.

The `config/` directory is a host bind mount — `config.json`, `secrets.json`, and `schema-library.json` are plain files that survive any container lifecycle event.

> **`schema-library.json` has no file watcher.** It is read when the instance starts, so an entry edited by hand takes a restart; a rule in it that no longer compiles is skipped and named by `invalidRules` until it is fixed ([Schema Library](06b-schema-library-api.md)).
>
> **Backup note:** All three files are required for a complete restore. `schema-library.json` holds the instance-level schema library; spaces using `$ref: "library:<name>"` will have broken validation if this file is missing after a restore.

### A config that is there but cannot be used

First-run setup starts in exactly one case: **there is no `config.json`**. A `config.json` that is there but is empty, holds only whitespace or
`null`, is not valid JSON, or cannot be read by the server user does **not** start setup: the server refuses to start, and the last line it writes
names the file and what to do, for example `config.json (/config/config.json) is there but cannot be read (EACCES: …). The instance is not treated
as new: first-run setup would write over it.` Setup is unauthenticated and writes a new instance id and a first admin token, so an unreadable or
damaged file must never open it to whoever connects first. Fix the file's permissions (and those of the directory that holds it), or put the file back
from a backup; delete it only if this really is a new instance. If your supervisor restarts the container in a loop, that line is the cause.

An **unmounted** config volume is a file that is absent, so it still starts first-run setup (on an empty directory inside the container): check that the
`config/` mount is there before you open the setup page on an instance you expect to be configured.

`secrets.json`, `schema-library.json` and `schema-catalogs.json` follow the same rule: one that is there and cannot be read stops the start with a line
naming it (before, the server went on with an empty secrets file, an empty library or no catalogs, and the next save replaced what the file held),
and the at-rest encryption step at start refuses an unreadable state file by name instead of skipping it, so a plaintext file never stays plaintext
unnoticed. A reload of these files while the instance runs that meets such a file keeps what is loaded and logs the failure. A file that reads but does
not parse is treated as before: the library and the catalogs start empty and the log says so.

The same rule holds for the backup configuration and the backups themselves: a `backup.json`, a backup directory or a file inside a backup that the
server cannot look at is a failure that is logged or answered, never "no backup configured", "no such backup" or "the backup holds no file for this
collection". An offsite copy that cannot look at the uploaded files stops with an error instead of copying a backup without them.

### Config File Permissions

On startup, Ythril checks that `config.json` and `secrets.json` are owner-read/write only (`0600`). If the files have looser permissions (e.g. `0644`, `0666`), the server automatically tightens them to `0600` and logs a `SECURITY:` warning:

```text
SECURITY: config.json had mode 0644 — auto-fixed to 0600
```

If auto-fix fails (e.g. the process doesn't own the file), the server logs an error and exits. This is common with Docker bind mounts on WSL2, where host files appear world-writable inside the container — the auto-fix handles this case transparently.

```bash
docker compose down        # stops containers — data intact
docker compose up -d       # reattaches volumes — picks up where it left off
docker compose down -v     # ⚠ permanently deletes all named volumes
```

`docker compose down -v` deletes the brain data (`ythril-mongo-data`) and with it each space's version counter, but not
`config/config.json`, which is a host bind mount. When the instance starts again on the empty database, the first write of
each space raises the counter to the [version mark](#versionmarks-in-configjson) in `config.json`, so new edits are stamped
above every version this instance handed out and a peer keeps them. Delete `config.json` as well and the instance has no
such memory: it is a new instance, and a peer's copy at a higher version wins until the records are sorted out by id and version.

### `versionMarks` in config.json

`versionMarks` is a map from space id to a number, kept by the server in `config.json`. It is the highest version (`seq`)
the space's counter may already have reached, up to 100,000 ahead of the counter. The instance keeps it outside
the database so that a restore onto an empty database, a wiped database volume with `config.json` kept, an import onto an
emptied space or a rename whose counter move failed cannot make the instance stamp a version below one it already handed out
(which a peer would silently drop). The first write of a space after the server starts raises the counter to the mark
before it stamps, and so does a write after the counter went backwards while the server runs.

- **The server writes it. Do not edit it.** The mark is saved in the background and no write waits on it. A value you lower
  by hand has no effect while the server runs, and a value that is not a whole number from 0 up to the version ceiling minus
  one step is ignored and named once in the log.
- **Never copy it to another instance.** It describes this instance's database only. A copy on another instance raises that
  instance's counter for nothing, and a space with the same id on a different brain would continue from numbers it never used.
- **Keep it with the database.** Back up and restore `config.json` together with the data (the restore does not touch it).
  A `config.json` lost together with the database, or put back from an older copy before the first start, leaves nothing to
  continue from: the records are then sorted out by id and version.
- **What you see.** A version may jump by up to 100,000 after a server start or a restore; versions are only compared, so nothing else
  changes. When the counter was below the mark the log says `Space '<id>': the version counter (<n>) was below the mark kept
  in config.json; raised to <m>.` and `ythril_version_counter_raised_total{reason="start"|"went_back"}` counts it. A background
  save of `config.json` that failed counts in `ythril_config_flush_failures_total`.

---

### Runtime Model Downloads

**The published image never fetches a model at runtime, and that is enforced rather than assumed.**

Ythril's embedding model (which runs in a child process of the server, see [the inference process](05b-media-embedding.md#configuration)) is baked into the image at `/app/model-cache`, and the image sets
`HF_HUB_OFFLINE=1`. Only one model is baked in — `nomic-ai/nomic-embed-text-v1.5`, the default — so this
matters the moment you change it.

Without the flag, the underlying library (`@huggingface/transformers`) allows remote model loading by
default. A cache **miss** is then a download from `huggingface.co`, which carries **your instance's IP
address and the model id it asked for** to a third party. Nothing configured it and nothing announced it.
That is the behaviour the flag turns off.

What each situation does now:

| situation | behaviour |
|---|---|
| the image, default model | loads from the baked cache — no network, ever |
| the image, a model id it does not carry | **fails to load**, with an error naming `MODEL_CACHE_DIR` and this flag |
| the image with `HF_HUB_OFFLINE=0` | downloads on a miss, and **logs a warning first** naming the host, the model, and the size. Under the shipped Compose file the image's own cache is read-only, so also set `MODEL_CACHE_DIR` to a folder under `/data` |
| from source, empty cache | downloads on first use, with the same warning — this is how you populate a cache |

The flag does **not** disable the bundled model: the library consults its on-disk cache *before* deciding
local-versus-remote, so a populated `MODEL_CACHE_DIR` satisfies the load with downloads switched off.

To use a different local model on an offline instance, populate the cache rather than opening the egress:

```bash
# On a machine WITH internet. Same image, same cache layout the offline instance expects,
# so nothing has to be assembled by hand.
WARM='import("./server/dist/brain/embedding.js").then(m => m.warmEmbeddingModel())'

docker run --rm -v "$PWD/cache:/cache" -e MODEL_CACHE_DIR=/cache -e HF_HUB_OFFLINE=0 -e EMBEDDING_MODEL=<model-id> ghcr.io/ythril-network/ythril node -e "$WARM"

# Then mount ./cache at MODEL_CACHE_DIR on the offline instance, set EMBEDDING_MODEL to the
# same id, and leave HF_HUB_OFFLINE=1. The load is a cache hit and never touches the network.
```

Changing the embedding model **invalidates every existing vector**, so plan the
[reindex](04d-brain-ops-api.md#reindex-space) that has to follow it.

Other model-loading components are separate processes with their own controls: the vision model and the
speech model are fetched by the one-shot services `ollama-models` and `whisper-models` before the **Ollama** and
**faster-whisper** sidecars start, so the first `docker compose up` waits for the download and the sidecars themselves
run offline. `OLLAMA_PULL_MODELS` (default `moondream`) and `WHISPER_PULL_MODELS` (default `base`) list the models; to add one, add it
there and run `docker compose up ollama-models` (or `whisper-models`). `MODEL_PULL_TIMEOUT` (default `1800` seconds) bounds a
fetch service's whole list, and a failed download prints a `WARN:` line in `docker compose logs ollama-models`. See
[dependencies](../dependencies.md#media--document-runtime-images-docker--kubernetes-sidecars). The `unstructured` sidecar's layout
models are baked into its image and it runs with `HF_HUB_OFFLINE=1` on an internal network with no route out.

**Every sidecar ceiling is raisable from `.env`, and none of them requires editing `docker-compose.yml`.**
Each container that carries a memory, CPU or process limit reads it from a variable with a default:
`OLLAMA_*`, `WHISPER_*` and `UNSTRUCTURED_*` for the model and extraction services, and for the two
document sidecars `DOC_RENDER_MEM_LIMIT`, `DOC_RENDER_PIDS_LIMIT`, `DOC_RENDER_CPUS`,
`DOC_OFFICE_MEM_LIMIT`, `DOC_OFFICE_PIDS_LIMIT` and `DOC_OFFICE_CPUS`, and the NLP sidecar's `DOC_NLP_MEM_LIMIT`, `DOC_NLP_PIDS_LIMIT` and `DOC_NLP_CPUS`. A job that exceeds its memory ceiling is OOM-killed, which
surfaces as a failed caption, transcription or extraction rather than a hung stack — so if large or dense
documents are failing, that is the first thing to check. Conversation extraction (`F-31`) needs the bundled
`doc-nlp` sidecar (reached via `NLP_SIDECAR_URL`; `DOC_NLP_REPLICAS=0` leaves it out), which
`/api/about/health` reports as `doc-nlp`. The full list with defaults is in
[`docs/dependencies.md`](../dependencies.md).

Every CPU default (`OLLAMA_CPUS`, `WHISPER_CPUS`, `UNSTRUCTURED_CPUS`, `DOC_RENDER_CPUS`, `DOC_OFFICE_CPUS`, `DOC_NLP_CPUS`) is
at most 2.0, so the stack starts on a 2-core host. Docker refuses a CPU ceiling above the host's cores
(`range of CPUs is from 0.01 to 2.00`) and the stack then does not start: on a larger machine raise a ceiling in `.env` up
to your core count (for example `OLLAMA_CPUS=8.0`), and on a host with fewer cores than a default, lower that variable. The app and the database carry
no CPU ceiling.

### Security Posture Check

At boot Ythril prints an aggregated **security posture** — one `✓`/`⚠`/`✗` line per check across transport
(TLS enforcement, peer scheme, `trustProxy`), encryption at rest, MongoDB auth, and the schema rules (`schema.rules.engine`
is a `fail` when the rule engine could not load — every rule then reports it could not be evaluated, so a `strict` space
refuses the writes its rules govern; `schema.rules.invalid` is a `warn` while stored rules no longer compile and are
skipped, named by `invalidRules` on `space_meta`) — so a weak setting is
visible in the logs instead of silently accepted. Admins can also fetch it live:

```http
GET /api/about/security      # admin token
→ { "checks": [ { "id": "transport.tls", "level": "warn", "message": "…" }, … ], "worst": "warn", "strict": false }
```

**Component liveness** is a separate, admin-only endpoint:

```http
GET /api/about/health        # admin token
→ { "level": "degraded", "down": ["doc-render"], "components": [ { "id": "doc-render", "configured": true, "reachable": false, "impact": "…" }, … ] }
```

`level` is `ok`, `degraded`, or `unknown`, and it is **reporting, never gating**:

- Everything probed here is **optional** — the render sidecars are opt-in, and the NLI judge ships with no endpoint at all. A component the operator never configured reports `configured: false` and does **not** count as a fault; otherwise the panel would be permanently yellow.
- A configured component that is unreachable is `degraded`, never "down". It degrades a feature, it does not stop the instance serving.
- `reachable: null` means the probe could not run, which is reported as `unknown` rather than folded into `degraded` — "we could not check" and "it is broken" want different responses.
- The **contradiction judge** (`nli`) is configured once it has both a base URL and a model, which is what the judge needs to call anything (a URL alone reports `configured: false`). It is probed by listing its models, through the same per-slot address guard as Test connection: an endpoint that lists, or answers without a model list, is reachable; a rejected credential, a 5xx, no answer or an address the `nli` slot may not reach is not. The answer is cached for 10 s per base URL and bounded at 3 s, so opening About never waits on a hung judge.

**This is not `/ready`.** `/ready` is the orchestration probe and gates on MongoDB and vector search only. Adding an optional sidecar to it would let a dead render container pull a healthy instance out of the load balancer — turning a degraded feature into an outage.

Levels are `pass` / `warn` / `fail` (`fail` = actively broken, e.g. `requireEncryptedTransport` on without
`trustProxy`, so requests would 403). Set **`security.strict`** (config) or **`YTHRIL_SECURITY_STRICT=true`**
to make any `fail` finding abort boot — the aggregate "don't start if misconfigured" switch, on top of the
individual `require*` flags.

### Diagnosing a Misconfiguration

*New in 2.1.*

Most deployment problems here are **configuration that looks correct and is refused**, not crashes. The
instance is designed so you never have to guess which: three endpoints answer three different questions,
and every refusal names the setting that would permit it.

#### Start here, in this order

| Ask | Endpoint | Answers | Does **not** answer |
|---|---|---|---|
| 1. Is my config coherent? | `GET /api/about/security` | Which settings conflict, which are unused, which would break something | Whether anything is reachable |
| 2. Are my components reachable? | `GET /api/about/health` | Per-component `configured` / `reachable` / `impact` | Whether the instance should serve traffic |
| 3. Should this pod take traffic? | `GET /ready` | MongoDB + vector search only | Anything about sidecars or models — **by design** |

`/ready` deliberately ignores optional components. Folding a dead render sidecar into it would let a
degraded feature pull a healthy instance out of the load balancer.

##### What `/ready` returns, and why it says so little

`/ready` and `/health` are registered **before every authentication middleware** — they have to be, an orchestrator
cannot carry a token — so both are **public**. That is why a failing check reports a **code**, never the underlying
driver message:

```json
{
  "ready": false,
  "checks": {
    "mongodb": { "status": "error", "reason": "unreachable" },
    "vectorSearch": { "status": "ok" }
  }
}
```

| `reason` | Meaning | What to check |
|---|---|---|
| `unreachable` | wrong host or port, firewall, DNS failure, connection refused or reset | connectivity to MongoDB |
| `timeout` | reachable, but did not answer inside 2 s | load on the database |
| `auth_failed` | credentials rejected | the user/password in `MONGO_URI` |
| `not_primary` | connected to a secondary, so writes would fail | replica-set state |
| `unsupported` | the server answered but lacks something required (e.g. no vector search) | MongoDB flavour and version |
| `error` | nothing more specific matched | **the server log** |

**The full message is in the log**, once per transition — a Kubernetes probe runs every few seconds, so repeating
it on every failed poll would bury everything else:

```text
[WARN ] Readiness: mongodb is failing (unreachable) — getaddrinfo ENOTFOUND mongo-a.internal
[INFO ] Readiness: mongodb recovered
```

Before this, the driver's message was returned in the response and logged **nowhere** — so the detail went to
whoever probed the endpoint, including anyone who could reach it, and an operator watching the logs of a failing
pod saw silence. A code is also the more useful thing for a probe: it is stable enough to alert on, which a driver
message never was.

#### The single most useful habit: read the posture block

It prints at boot and is live at `GET /api/about/security`. Every line is written to be actionable — a
`warn` or `fail` names the setting, the observed value, and what changes if you act. Two conventions
worth knowing, because they are easy to misread:

- **"nothing is using the permission; unset it"** means exactly that: the flag is on and provably
  unnecessary. Acting on it is safe.
- **"not resolved here"** means the opposite of a verdict. The posture check is synchronous and does
  **not** resolve DNS — resolving at boot would hang the block on a slow resolver. An endpoint written as
  a hostname is reported as `(hostname, not resolved here)`, and on a cluster where everything is a
  `*.svc.cluster.local` name, *none* of them will be counted as private. **That is not evidence the
  permission is unused.** Only endpoints written as IP literals can be classified from config alone.

#### Symptom → where to look

| Symptom | First check | Usual cause |
|---|---|---|
| A model endpoint is refused with `Blocked SSRF target` | the `warn` line the guard logged | private address without `allowPrivateModelEndpoints` |
| Endpoint refused, and the address it names is `169.254.*` / loopback | same | a crown-jewel address — **no** flag permits these |
| Endpoint refused with `DNS returned no records` | cluster DNS | not a policy decision at all; the name did not resolve |
| Nobody can sign in after enabling OIDC | `oidc.issuer` in the posture block | private issuer without `oidc.allowPrivateIssuer` |
| MCP works with a bearer token, browser connectors will not authorize | `mcp.publicUrl` in the posture block | `publicUrl` unset → loopback issuer |
| A setting in the UI is read-only | `lockedByInfra` in `GET /api/admin/media-config` | an env var is pinning it |
| A value in your manifest has no effect | startup log | you set a legacy env var alias *and* its replacement |
| Every API call 403s behind a proxy | `transport.trustProxy` in the posture block | `requireEncryptedTransport` on without `trustProxy` |
| Admins locked out: `429 MFA_LOCKED` | the `mfa.locked` rows in the [audit log](13-audit-log-api.md), and `ythril_mfa_lockouts_total` | wrong second-factor codes on that token (or address); wait `retryAfterSeconds`, or restart the server, which clears the lock held in its memory. If the address is locked for everyone, the proxy's address was counted: set `TRUST_PROXY` |

#### Every egress refusal is logged

An SSRF refusal writes one `warn` line naming the target, the address it resolved to, and the setting
that would permit it — so a blocked endpoint is diagnosable from `kubectl logs`, not only from whatever
a dialog happened to show:

```text
WARN  Blocked SSRF target (vllm.models.svc.cluster.local resolves to blocked address 10.1.2.4)
      — if this address is meant to be reachable, set allowPrivateModelEndpoints
      (YTHRIL_ALLOW_PRIVATE_MODEL_ENDPOINTS=true) for a self-hosted model endpoint, or
      allowPrivatePeers for a sync peer
```

The line is redacted like any other, so a key in a query string is not echoed into your log collector.

Grep for `Blocked SSRF target` to see every refusal at once. If your endpoint fails and **nothing** is
logged, the failure is not the egress guard — look at `GET /api/about/health` instead.

#### Why one endpoint works and another on the same subnet does not

Two private addresses in the same cluster can behave differently, and that is not a bug in your network:

- **Render/conversion/NLP sidecars** (`CONVERSION_SIDECAR_URL`, doc-render, `NLP_SIDECAR_URL`) are reached with a plain `fetch`.
  They are declared infrastructure, expected to be private, and are not subject to the egress guard.
- **Model provider endpoints** — every slot in the egress matrix below — go through the SSRF-guarded
  fetch, because those URLs are admin-settable and become egress targets.

#### Egress matrix — which model endpoints send content, and what guards them

An endpoint is only as private as the host it points at. This table is what actually happens, per slot.
`Guard` is the SSRF-guarded fetch (DNS resolution, IP pinning, redirect re-validation, crown-jewel ranges
blocked; the private-address permission lifts only the private-address refusal).

**It is complete, and a test keeps it that way.** `Slot key` is the identifier the code uses, and
`testing/standalone/egress-matrix.test.js` asserts this table's key column equals the server's own
`EGRESS_SLOTS` — the same list the per-slot permission and the security posture enumerate. The reason for
a gate rather than diligence: this table had **seven** rows while the code had ten, and the omission was
not cosmetic. `DOC_VLM_URL` was missing from the list of guarded endpoints above while the document VLM
was reaching an off-instance host with no guard at all — the doc stated the invariant the code had
broken, and nothing compared the two.

| Slot | Slot key | Env | Sends | Guard | Acknowledgement |
|---|---|---|---|---|---|
| Embedding | `embedding` | `EMBEDDING_URL` | record + query text | yes, when the provider is `external` | — |
| Vision (captions) | `vision` | `VISION_BASE_URL` | uploaded images | yes, when the provider is `external` | — |
| Speech-to-text | `stt` | `STT_BASE_URL` | uploaded audio | yes, when the provider is `external` | — |
| Reranker | `rerank` | `RERANK_URL` | the query **and** the passages it matched | yes, unless the URL is local | — |
| Contradiction judge | `nli` | `NLI_URL` | pairs of stored records | yes, unless the URL is local | — |
| **Document VLM** | `docVlm` | `DOC_VLM_URL`, `DOC_VLM_MODEL` | **rendered page images** | yes, unless it is the bundled model | — |
| Document repair | `docRepair` | `DOC_REPAIR_URL`, `DOC_REPAIR_MODEL` | draft transcription + OCR text | yes, unless it is the bundled model | — |
| Document verify | `docVerify` | `DOC_VERIFY_URL`, `DOC_VERIFY_MODEL` | draft transcription + OCR text | yes, unless it is the bundled model | — |
| Assist model | `assist` | `DOC_ASSIST_URL` | draft transcription + OCR text | yes, always | **required** |
| External face model | `faceExternal` | `FACE_RECOGNITION_EXTERNAL_MODEL` | **face crops (biometric data)** | yes, always | **required** |
| Decision model (extractors) | `decision` | `DECISION_URL`, `DECISION_MODEL`, `DECISION_API_KEY` | **conversation text** and the questions asked about it | yes, always | **required** |

Six things worth reading twice:

- **A cross-encoder must be one trained for QUESTION-to-passage relevance, and a weaker sibling of the right model is a regression rather than a smaller gain.**
  Measured on one corpus, same instance, same questions, same budget — only the model changed:

  | reranker | first answer right | within three |
  |---|---|---|
  | none | 45.7% | 60.9% |
  | `BAAI/bge-reranker-base` | **27.4%** | 45.2% |
  | `cross-encoder/ms-marco-MiniLM-L-6-v2` | **53.8%** | 64.0% |

  A cross-encoder's score REPLACES the retrieval's ordering, which is right when it knows better and
  catastrophic when it does not. The failing model saturated — 0.9958 for the right passage against 0.9969
  for a wrong one — so a difference of 0.001 overturned a vector margin of 0.100, and it did that
  confidently on every query. The one that worked separated the same pair 0.99997 against 0.653.

  The model this guide recommends, `BAAI/bge-reranker-v2-m3`, is NOT the failing one and ranks that same
  pair correctly. The trap is reaching for a smaller relative of it: `bge-reranker-base` is trained for
  passage-to-passage similarity, and on question-shaped queries it rates everything about the right subject
  as equally relevant.

  So: use `bge-reranker-v2-m3`, or a model from the MS MARCO family if you want something small enough to
  be comfortable on a CPU. And **measure it against no reranker on your own corpus before leaving it on** —
  there is no signal in the API that says a reranker is making things worse, because from the outside a
  worse ordering looks exactly like an ordering.

- **A reranker must accept 100 passages in one request, and the common self-hosted server does not by
  default.** One recall sends up to a hundred candidates in a single call, because the over-fetch IS
  the reranking mechanism — a cross-encoder can only reorder what the vector search already found. **One
  call however many spaces it searches:** a recall across several spaces merges their candidates and reranks
  them once. Builds up to 5.1.0 sent one call per space, so a broad recall on an instance reaching 15 spaces
  put 13 concurrent requests on the reranker at once, and builds up to 5.5.1 still sent one call per member
  for a recall through a personal view or on named spaces — size a reranker's concurrency for your recall rate,
  not for your space count.
  `text-embeddings-inference` caps a client batch at **32** unless you start it with
  `--max-client-batch-size 512`, and Ythril's request comes back `413`. The search still answers, ordered by
  meaning alone, and looks entirely reasonable; the only signs are a `WARN` in the log and
  `rerank_unavailable` in the answer's `degraded` array. If reranking appears to do nothing, check that
  array first.

- The **document VLM, repair and verify slots inherit the vision endpoint** when their own base URL is
  unset — so pointing vision at an external provider points all three there, and page images follow.
- **Two slots demand an explicit egress acknowledgement** before they will run: the assist model, because
  it is the path that sends document content off the instance; and the external face model, because its
  payload is biometric. Consent is keyed off the endpoint being *usable*, not off a tick, so it cannot be
  side-stepped by configuring an endpoint and acknowledging nothing.
- "Unless the URL is local" means the bundled/sidecar shape — loopback, or a bare hostname with no dot
  (a compose or cluster service name). Anything else is egress. An unparseable URL is treated as **not**
  local, so a malformed endpoint gets the guard rather than a bare fetch.
- Each slot's private-address permission is **its own** (`allowPrivateModelEndpointsBySlot`, or
  `YTHRIL_ALLOW_PRIVATE_<SLOT>`), resolved per-slot → instance-wide → closed. The full precedence rules
  are with the assist-model settings under
  [Document Processing Configuration](05a-conversion-pipeline.md#document-processing-configuration).

So a green sidecar next to a refused model endpoint tells you cluster DNS and reachability are fine, and
the difference is policy. That is the point at which `allowPrivateModelEndpoints` is the answer.

#### First boot takes longer than you expect

A cold start does work that no later start repeats: creating vector and lexical search indexes for each
space, and — on the bundled configuration — starting the embedding process and loading the model into it.

- **Subsequent boots:** a few seconds to ready.
- **First boot:** commonly **30–90 s**, and legitimately several minutes on a slow disk, a cold image
  pull, or a MongoDB that is itself still starting.

Size `startupProbe.failureThreshold × periodSeconds` to cover that, and let `livenessProbe` start only
after the startup probe succeeds. A startup budget tuned to the warm-boot time turns a normal first boot
into a crashloop, which then looks like a failure to start rather than a probe that was too impatient.

> **Upgrading to 2.1 from 2.0.x fixes a much worse version of this.** 2.0.0 reshaped existing vector
> indexes on startup and *waited* for each one to report READY — serially, with a 60-second ceiling per
> index. On an instance with a dozen spaces that was **over an hour of blocking startup**, enough to blow
> a 60-minute `startupProbe` budget and have a perfectly healthy upgrade killed mid-migration.
>
> From 2.1, index builds are confirmed **in the background**: boot completes in seconds, affected spaces
> report `indexStatus: "building"`, and each flips to `ready` when its build finishes. Semantic recall on
> a space that is still building answers from what the fresh-write scan and the lexical channel find, and says so: the
> recall's `degraded` array carries `index_not_ready` (filtered or not) when records older than the fresh-write window
> may be missing, and none on a newly-created space, which holds nothing older. `INDEX_READY_TIMEOUT_MS` (default 10 minutes) bounds how long the
> background check waits before marking a space `failed`; raise it for very large collections.
>
> **A search service that starts late heals by itself.** `mongot` (the search process next to `mongod`) can start
> after the app. The app keeps asking for it, backing off from 5 seconds to 5 minutes for as long as it runs, and
> builds the missing indexes when it answers: no restart and no rebuild is needed. Until then the affected spaces stay
> `building` (`GET /api/spaces` adds `indexWaiting: true` to them), and `INDEX_READY_TIMEOUT_MS` does not run against
> a service that is not there: it starts when the indexes are confirmed after the service is back, not at boot. A
> space is marked `failed` only for a build that really failed or timed out, never for a late service, so an alert
> keyed on `failed` no longer fires for that case. `GET /ready` agrees with this: its own search probe marks the
> service up at once when it succeeds, and a failed probe there never marks it down. A database with no search
> component at all (plain MongoDB Community) is checked once an hour instead.
>
> **Database memory.** The memory of the database container is `YTHRIL_MONGO_MEM_LIMIT` (default `4g`; the database
> cache is sized from it). Building and serving the vector indexes of a space of tens of thousands of records needs
> more memory than a small limit gives. The figure at `4g` for a given record count has not been measured, so watch
> `docker stats` as a space grows and raise the limit before it is reached.
>
> **The search process's heap** is a share of that same limit: `YTHRIL_MONGOT_HEAP_PERCENT` (default `25`, so 1 GiB at
> `4g`; sensible range 1-90, though the JVM takes any 1-100 value as given), passed to `mongot` as
> `-XX:MaxRAMPercentage`. It is the JVM's own default made visible, and it still follows the limit, so raising
> `YTHRIL_MONGO_MEM_LIMIT` raises the heap with it. The rule, measured on the shipped image (Q-373): the
> heap needs a fixed floor of about 128 MiB to build any index at all, and above it it does **not** grow with records
> times dimensions: an index's vectors are memory-mapped outside the heap, so what grows with the records times the
> vector width of every index is the container's memory, not the heap. Raise `YTHRIL_MONGO_MEM_LIMIT` as spaces grow; lower the share only to give the database cache more of a tight limit, and
> never below that floor. Changing either value recreates the database container, and every search index is rebuilt
> on its next start (recall answers with `index_not_ready` until each one serves). A value the JVM refuses (not a
> number) keeps the container from ever turning healthy, and it restarts every few minutes; `mongot.log` names the
> refusal (`Improperly specified VM option 'MaxRAMPercentage=…'`).
>
> **After the database stopped.** When `mongot` runs out of heap it dies, and the image's runner stops the database
> with it within about two seconds; the container exits with code 0 and `docker logs` says nothing useful (its logging
> driver is `none`, because the database's slow-operation lines carry command bodies). The cause is on the
> `ythril-mongo-logs` volume:
>
> ```bash
> docker exec ythril-mongo tail -n 50 /var/log/mongodb/mongot.log    # while it runs
> docker run --rm --volumes-from ythril-mongo alpine tail -n 50 /var/log/mongodb/mongot.log   # after it stopped
> ```
>
> `Terminating due to java.lang.OutOfMemoryError: Java heap space` in `mongot.log` means the heap is too small: raise
> `YTHRIL_MONGO_MEM_LIMIT` (or the share). `restart: unless-stopped` starts the container again either way.
>
> **The log does not rotate.** `mongot.log` grows by a few KB a minute idle and about 100 KB a minute while an index
> builds (roughly 5 MB a day idle). Truncate it in place when it has grown, which the
> running process tolerates: `docker exec ythril-mongo truncate -s 0 /var/log/mongodb/mongot.log`.
>
> **If you are upgrading a 2.0.x instance with many spaces, upgrade straight to 2.1** rather than
> restarting 2.0.x, and there is no need to raise the startup budget for it.

Note also that a newly created space returns immediately with `indexStatus: "building"` — it is writable
at once, and recall finds what it writes through the fresh-write scan while the index builds, with no `degraded` reason
(a new space holds nothing the index should already serve). That is expected, not a fault.

### Running Multiple Brains on One Host

You can run any number of Ythril instances on a single server. Each is a fully
independent brain — they know nothing about each other until you explicitly connect
them into a sync network. This is a supported and common topology (e.g. one instance
per team, project, or tenant, all behind subdomains like `a.ythril.example.com` and
`b.ythril.example.com`).

The **only** requirement is that each instance gets its own copy of three pieces of
state. There is no instance ID baked into collection names or file paths, so isolation
comes entirely from pointing each instance at distinct storage:

| Axis | Env var | What collides if two instances share it |
|---|---|---|
| **Database** | `MONGO_URI` (database name in the path) | All knowledge collections. Spaces are stored as collections named `<spaceId>_facts`, `<spaceId>_entities`, etc. — there is **no** per-instance prefix, so two instances on the same database that both have a space called `default` read and write the *same* `default_facts`. |
| **Config directory** | `CONFIG_PATH` | `config.json`, `secrets.json`, `schema-library.json`, `schema-catalogs.json` all live in this directory. Sharing it means each instance's config writes overwrite the other's tokens, spaces, and networks. |
| **Data root** | `DATA_ROOT` | File **bytes** live on the filesystem under `<DATA_ROOT>/files/<spaceId>/` (plus upload chunks, media/face-model files and `import-spool/`, where an admin import keeps the body it restores until its act completes) — **not** in MongoDB. Sharing this directory collides the file stores the same way a shared database collides collections. A space import needs free disk under the data root for its whole inflated body (up to `importBodyMaxBytes`, 1 GiB by default). |

Plus a distinct published **port** per instance.

**Multi-tenant on shared hardware — isolate cryptographically, not just logically.** If the tenants on
one host don't trust each other (e.g. you resell Ythril), give **each instance its own `mongod` on its
own encrypted volume with its own key** (LUKS/dm-crypt, a cloud encrypted disk, or MongoDB Enterprise
at-rest encryption) — do **not** share one `mongod` across tenants. Then one tenant cannot decrypt
another's data even with full disk access, because it's a different key and a different process, and
semantic search stays fully intact (each instance queries its own plaintext-in-memory data). Combine
with [Encryption at Rest](02a-encryption-at-rest.md#encryption-at-rest) for the app's own state files and
[`requireEncryptedTransport`](#transport-security-encryption-in-transit) for the wire. "Same host" is
not a trust boundary; a co-tenant on loopback is still untrusted. Application-level field encryption in
a *shared* `mongod` is deliberately **not** offered — it would break vector/text recall (you can't
cosine-compare or regex encrypted values), so isolation lives at the storage boundary instead.

> **Common pitfall — the silent `ythril` fallback.** Ythril takes the database name
> from the *path* of `MONGO_URI`. If the path is empty (e.g.
> `mongodb://mongo:27017/?directConnection=true`), it falls back to `"ythril"`. So if
> you point two instances at the same MongoDB server and neither URI names a database,
> **both silently land in the `ythril` database and corrupt each other's data** — with
> no error and no warning, because neither instance can see the other's collections
> until they clash. Always put an explicit, distinct database name in each
> `MONGO_URI`.

#### Option A — separate stacks (each with its own bundled MongoDB)

Simplest, fully isolated by construction. Each brain is its own Compose project with its
own `ythril-mongo` service and volumes:

```bash
# Brain A — default, port 3200
docker compose up -d

# Brain B — separate project + compose file, port 3201
docker compose -p ythril-b -f docker-compose.brain-b.yml up -d
```

Keep the `config/` bind mount and data volume separate per brain (the `-p` project name
namespaces the named volumes automatically; give each its own `config/` host directory).

#### Option B — one shared MongoDB, a database per instance

Run a single MongoDB server (or cluster) and give each Ythril instance its **own
database** on it. This is exactly as isolated as separate machines — the database
boundary is a hard wall — while sharing one `mongod` and its RAM/cache overhead.

```yaml
services:
  ythril-a:
    image: ghcr.io/ythril-network/ythril:latest
    environment:
      MONGO_URI: mongodb://shared-mongo:27017/brain-a?directConnection=true   # ← distinct DB
      CONFIG_PATH: /config/config.json
      DATA_ROOT: /data
    volumes:
      - ./config-a:/config      # ← distinct host directory
      - ythril-data-a:/data     # ← distinct named volume
    ports:
      - "3200:3200"

  ythril-b:
    image: ghcr.io/ythril-network/ythril:latest
    environment:
      MONGO_URI: mongodb://shared-mongo:27017/brain-b?directConnection=true   # ← distinct DB
      CONFIG_PATH: /config/config.json
      DATA_ROOT: /data
    volumes:
      - ./config-b:/config
      - ythril-data-b:/data
    ports:
      - "3201:3200"

volumes:
  ythril-data-a:
  ythril-data-b:
```

Note that the `CONFIG_PATH` and `DATA_ROOT` *values* can be identical (`/config`,
`/data`) — what makes them distinct is the volume or bind mount behind each, since every
container has its own filesystem. If you instead run instances as **bare processes** on
the host (no containers), give each a genuinely different `CONFIG_PATH` and `DATA_ROOT`
path.

The shared MongoDB must be `$vectorSearch`-capable (see [MongoDB Flexibility](#mongodb-flexibility));
one capable server backs every database.

#### Networking co-located instances together

Instances on the same host can still form a sync network with each other. Because peer
URLs are SSRF-validated, address peers by a **resolvable public hostname** (e.g.
`https://a.ythril.example.com`), not `localhost` or a private/loopback IP — those are
rejected at member-add time. See
[Join Troubleshooting: private or local URLs rejected](08-networks-api.md#join-troubleshooting-private-or-local-urls-rejected).

### Recovery After Downtime

Networked brains reconnect automatically. On the next sync cycle after coming back up, each brain requests everything after its last recorded watermark. Tombstones propagate deletions that happened during downtime. No manual reconnection step required.

### Security Headers

Ythril sets the following headers on every response:

| Header | Value | Purpose |
|---|---|---|
| `X-Content-Type-Options` | `nosniff` | Prevents MIME-type sniffing |
| `Content-Security-Policy` | `frame-ancestors 'self'; object-src 'none'; base-uri 'self'; font-src 'self'` | Blocks cross-origin embedding, plugin injection, base-tag hijacking, and any font fetched from a third party — the UI serves its own, so an air-gapped instance renders correctly and no operator's IP reaches a font CDN. Cross-origin embedding is possible only by explicitly allowlisting origins under `embed.allowedOrigins` — see [Theme API](15-about-and-embedding.md#enabling-cross-origin-embedding-opt-in) |
| `Referrer-Policy` | `no-referrer` | Strips referrer on outbound requests |
| `X-Request-Id` | UUID | Unique per-request ID. **Every log line the request's own work produces carries it**, so this value is what you grep the server log for. |

**Compression**: Ythril compresses its own responses (gzip/deflate, negotiated per request) — you do not
need to configure it on a proxy, and enabling it there as well only re-compresses what is already
compressed. Measured on the shipped bundle: `main-*.js` 18 169 -> 6 504 bytes, `/metrics` 18 491 -> 3 132
bytes. **Server-Sent Events are deliberately excluded** (`/api/brain/spaces/:id/events`, the About
heartbeat): a compressor holds bytes back until it can emit a block, which turns a live stream into
batches. If you enable compression on a proxy in front, exclude `text/event-stream` there too.

**Caching**: content-hashed build assets (`main-<hash>.js`, `chunk-<hash>.js`, `styles-<hash>.css`) are
served `public, max-age=31536000, immutable`. Everything else — `index.html` above all, and the unhashed
`assets/i18n/*.json` — is `no-cache`, which still permits a `304` but never a stale read. Do not add a
blanket `Cache-Control` on your proxy: caching `index.html` pins a browser to chunk hashes that the next
release deletes, and the browser then requests JavaScript and gets HTML.

**HSTS**: Since Ythril does not terminate TLS itself, `Strict-Transport-Security` should be set on your reverse proxy (Traefik, Nginx, Caddy).

**CORS**: No `Access-Control-*` headers are set. The Angular SPA is served from the same origin, so cross-origin browser requests are blocked by default. If you need CORS for a custom frontend, configure it on your reverse proxy.

### TLS Termination

Ythril listens on plain HTTP. Place a reverse proxy in front to terminate TLS.

**Idle connections.** Ythril keeps an idle keep-alive connection open for 95 seconds, longer than the proxy
defaults for idle upstream connections (Traefik 90 s, nginx 60 s), so the proxy is always the side that closes it.
If your proxy holds idle upstream connections for longer than 95 seconds, lower that setting below 95 s. Otherwise,
after a busy moment on the server, a request the proxy sends on a connection Ythril is just closing fails with a
502 and leaves nothing in Ythril's log.

#### Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name brain.example.com;

    ssl_certificate     /etc/letsencrypt/live/brain.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/brain.example.com/privkey.pem;

    add_header Strict-Transport-Security "max-age=63072000; includeSubDomains; preload" always;

    location / {
        proxy_pass http://127.0.0.1:3200;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Event streams (brain changes, the log tail, and an MCP call the server answers as one SSE
        # frame) — disable buffering, or a client sees nothing until the response ends
        proxy_buffering off;
        proxy_cache     off;
        proxy_read_timeout 86400s;
    }

    client_max_body_size 512M;
}
```

`client_max_body_size` is the outer cap on every request body, the admin import's included: a space export larger than
it is refused by nginx before it reaches Ythril, whatever `importBodyMaxBytes` says ([Admin API](12-admin-api.md#import-space)).

#### Caddy

```caddyfile
brain.example.com {
    reverse_proxy localhost:3200
    header Strict-Transport-Security "max-age=63072000; includeSubDomains; preload"
}
```

Caddy provisions TLS certificates automatically via Let's Encrypt/ZeroSSL.

#### Traefik (Docker labels)

```yaml
labels:
  - "traefik.enable=true"
  - "traefik.http.routers.ythril.rule=Host(`brain.example.com`)"
  - "traefik.http.routers.ythril.entrypoints=websecure"
  - "traefik.http.routers.ythril.tls.certresolver=letsencrypt"
  - "traefik.http.services.ythril.loadbalancer.server.port=3200"
  - "traefik.http.middlewares.ythril-hsts.headers.stsSeconds=63072000"
  - "traefik.http.middlewares.ythril-hsts.headers.stsIncludeSubdomains=true"
  - "traefik.http.routers.ythril.middlewares=ythril-hsts"
```

### Transport Security (encryption in transit)

Ythril is secure-by-default on the wire, and adds an instance-wide switch to make TLS mandatory.

**Sync peers must use HTTPS.** A network member / invite URL is rejected unless it is `https://`. This
is deliberately independent of address: a peer on loopback or a private range is still required to be
HTTPS, because on shared hardware "same host" is **not** a trust boundary — a co-tenant reachable over
loopback is still untrusted. (Address reachability is governed separately by `allowPrivatePeers`.)

- To permit plaintext `http://` peers on a network where every peer *and* co-tenant is trusted, set
  `allowInsecurePeers: true` (or env `SYNC_ALLOW_INSECURE_PEERS=true`). This is a clear, explicit opt-out;
  new peers are HTTPS-only without it. A peer added before this default that is still `http://` continues
  to sync but logs a one-time warning each boot until you fix its URL or opt in.

**`requireEncryptedTransport` — instance-wide "encrypted only".** Set `requireEncryptedTransport: true`
(or env `REQUIRE_ENCRYPTED_TRANSPORT=true`) to enforce TLS everywhere:

- every inbound request must have arrived over HTTPS — plaintext requests get `403` (the `/health`,
  `/ready`, and `/metrics` probes stay reachable so orchestration isn't broken);
- `http://` sync peers are hard-blocked at admission **and** connection time, overriding
  `allowInsecurePeers`.

> **Requires `trustProxy`.** When a reverse proxy terminates TLS, Ythril only knows a request was
> encrypted from the `X-Forwarded-Proto` header, which it trusts **only** once `trustProxy` is set to your
> proxy hop count. Enable `requireEncryptedTransport` together with a correct `trustProxy`, or every
> proxied request will look plaintext and be rejected.

⚠️ **`allowInsecurePlaintext` is retired and does nothing.** If you have it in `config.json`, remove it.

In early versions it opted the instance *in* to a boot warning when the host had a non-loopback interface.
That warning was replaced by the startup security posture, and the key was left behind with no reader —
while the posture line written for it claimed it "disabled the plaintext-exposure guard", describing a
guard that never existed under that name. Setting it or clearing it changes nothing either way;
**`requireEncryptedTransport` above is the control that rejects plaintext requests.**

The key is still accepted so an existing config keeps loading, and the posture now reports it as retired
rather than as a disabled guard.

**Multi-tenant on shared hardware.** Run each tenant as its own Ythril instance with its **own MongoDB on
its own encrypted volume/key** — do not share one `mongod` across tenants. That keeps cross-tenant data
cryptographically isolated (different key + process) while leaving semantic search fully intact, and it
pairs with `requireEncryptedTransport` for encryption in transit.

### Resource Requirements

| Component | Minimum | Recommended |
|-----------|---------|-------------|
| CPU | 1 core | 2+ cores |
| RAM | 1 GB | 4 GB (MongoDB uses available RAM for its WiredTiger cache) |
| Disk | 5 GB (OS + images) | Depends on data volume — plan for file storage + brain data + MongoDB journal |
| Network | Any | Low-latency link between syncing brains improves convergence time |

MongoDB Atlas Local runs a `mongot` sidecar for vector search. This adds ~300 MB RAM overhead on top of baseline `mongod` usage.
Its first boot restarts `mongod` once more after the replica set already has a primary, so the compose healthcheck runs the image's own `/usr/local/bin/runner healthcheck` before it asks for a primary: `docker compose up --wait` returns only after that restart. A healthcheck you write for your own deployment should begin the same way.
On the bundled configuration the embedding model runs in a child process of the server, which counts against the `ythril` container's `mem_limit` (`YTHRIL_MEM_LIMIT`) and shares its cores;
it sizes its threads to the container's CPU quota (`cpus:`, a pod's CPU limit), not the host's cores (640 ms per text against 54 ms on one CPU of sixteen): see [the inference process](05b-media-embedding.md#configuration).
One RDF import may hold a quarter of the smaller of Node's heap limit and half the container's memory limit, so a small `mem_limit` gives a small import room; Node's heap limit stops following the container past 4 GiB, and a larger room then needs `--max-old-space-size` in `NODE_OPTIONS` ([the RDF import](06f-exports.md#rdf-import)).

### Upgrading

Upgrading, what each version's first boot changes, and rolling back are in
[Upgrading and Rolling Back](02b-upgrading.md).

---
