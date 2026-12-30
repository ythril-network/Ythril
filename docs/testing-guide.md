# Testing guide

How to run Ythril's tests, how to write one that CI will actually run, and how CI is put together. The
[dev guide](dev-guide.md) covers setup and building; this page is the reference for tests and CI.

Two rules run through everything below, because both were learned the expensive way:

- **A number written here is a number that will be wrong.** Where a figure matters, this page gives the command that prints it.
- **A test that does not run, or runs and proves nothing, looks exactly like a test that passes.** Most of what follows
  is the machinery that makes those two cases loud: skips that CI refuses, files CI must reach, waits that name what never held.

## Running the suites

Run `npm run preflight` first, always. It runs the structural checks in one command, and `scripts/preflight.mjs` is the list. It runs the
test files the branch's changes reach, as `testing/_shared/reached-test-files.mjs` answers from the import graph against the merge base
with `origin/main`: the pure standalone files they reach (`ran N of M pure files: <why>`), the client specs vitest's `--changed <merge base>`
reaches, the client specs that read changed source as text, which vitest cannot see because it follows imports (after a server change those that
name server source, after a change under `client/src` those that list the tree, name a changed file or build the name of the file they read), and, in the stage `test:standalone (reached database files)`, the database test files they reach, against a MongoDB of the run's
own (the one the container runner starts for it, `YTHRIL_TEST_MONGO_HOST`, else one the stage starts and removes), at most 10 recorded
minutes of them; over that it runs the ones within two imports of a changed file, nearest first, while they fit the same 10 minutes, and
names the rest as left to CI's Full run. On a processor without AVX2 this stage and `npm run test:standalone:db` leave out the database files that
make the database run JavaScript (`$function`, `$where`), because one such query ends the database there: they are found from the imports
(`testing/_shared/server-side-js.mjs`), the run's last lines name them, and CI runs them. A change
to a package file, a lockfile, a tsconfig, the test harness (`testing/_init/`, `testing/_shared/`, `scripts/preflight.mjs`,
`scripts/_shared/`) or a file it cannot place runs every file, and says which file. A deleted file does the same, except a deleted test, which
only brings in the tests that name it. `npm run preflight:static` also leaves out the client
unit tests, the production build and its budgets and the database files, and is never a push
pass. Both end at the first stage that fails. `npm run preflight:static -- --keep-going` runs every static stage, also after a red one, and
ends with a list of every red stage and the first failure line each printed; use it while you build, to see all red gates in one run. It is
never a push pass either, and `--keep-going` is refused without `--static`. When the server build is red, the stages that read it still run and are named,
because what they read can come from an older build; the run's record counts them as not run and holds no test results. The changelog step compares a branch with the release line it tracks (`origin/release/<line>`), else with `origin/main`;
`PREFLIGHT_CHANGELOG_BASE` names another base. The first step of every run, `scripts/unregistered-local-files.mjs`, fails when the checkout holds a file git does not track that no rule naming a
place registers: a file `git status` lists as untracked, or one that only a catch-all ignore rule (`*.log`, `*.txt`, any `*.<ext>` or other
pattern with a `*` and no `/` in `.gitignore`, and a stray `.DS_Store` or `Thumbs.db`) hides. It prints each path with the rule that hid it,
and exits 1. Scratch (logs, stack dumps, test output, request payloads, throwaway scripts) goes outside every checkout, under the folder `YTHRIL_TEMP_ROOT` names
(an absolute path; unset, a `ythril` folder in the operating system's temporary folder; `scripts/_shared/scratch-root.mjs` decides), and no `.gitignore` rule registers a scratch folder inside one; a file you mean to keep local needs a `.gitignore` rule that names its path, as `config/config.json` has. Then run the suites your change reaches. A maintainer's bundle then has its one full run on
CI, before its pull request (see [The CI job graph](#the-ci-job-graph)), and a commit made after that run reruns locally only
the test files its diff reaches.

| Suite | Needs | Run |
|---|---|---|
| Client unit tests (Vitest + jsdom) | nothing | `npm run test:client` (it writes no report: preflight's client step runs ci.yml's command and does), and `npm run build:client` (it catches template errors in components that have no spec) |
| Standalone, all of it | `server/dist`, a test MongoDB, the test stack | `npm run build:server`, `npm run test:up`, `npm run test:standalone` |
| Standalone, the text-only kind (pure files that read only tracked text) | nothing: no build, no install of its own | `npm run test:standalone:text` |
| Standalone, the pure third without the text-only files | `server/dist`, and a built client for the one case that reads it (CI's job builds both; locally that case skips without one) | `npm run test:standalone:pure` (run the text kind too, or `npm run test:standalone`, to run every pure file) |
| Standalone, the database third | `server/dist`, the test MongoDB | `npm run test:standalone:db` |
| Standalone, the instance third | `server/dist`, the instances it drives | `npm run test:standalone:instance` |
| Integration | the test stack | `npm run test:up`, `npm run test:integration` |
| Sync | the test stack | `npm run test:up`, `npm run test:sync` |
| Red team | the test stack | `npm run test:up`, `npm run test:redteam` |

`npm run test:up` (and `test:up:rebuild`) first runs `node testing/_init/stack-down.mjs --for-start`, which takes down a stack
that was started from the same compose file under either project name (`ythril-test`, and the default project, named
`testing` and written out as `-p testing`): the two stacks hold the same container names, so a stack left under the other
name would otherwise block the new one at the first container. The default project's volumes go on a start too; before,
a start left them. That module is the one place that takes the stack down: no package script spells a compose `down` of
the test file (`a-script-that-starts-the-test-stack-first-downs-both-projects` refuses one).

`npm run test:down` runs the same module without `--for-start`. It removes the stack's containers and volumes of both
projects and wipes the instances' bind-mounted configs under `testing/sync/configs/`, except what another session holds:
a container a live hold names stays running with its volumes, a network it is attached to stays, and the config of a
kept instance stays. It prints one line per kept container with the holder's label. While anything of the stack is held,
`test:up` refuses to start (exit 1, the holder's label and how to end the hold), and removes and wipes nothing: two
sessions on one database server would change each other's server-wide settings. `npm run test:down:all` ignores holds
(and reads none), for the session that holds the stack and wants it gone. `npm run test:down:clean` is `test:down`
followed by a prune of the build cache, dangling images and unused volumes. Compose's own `down` is not what runs: it
would remove a held container with the rest.

**Holds.** A hold is a file `*.json` in the directory the variable `YTHRIL_TEST_STACK_HOLDS_DIR` names, written by whatever
books the stack for a session (the maintainers' machine has a booking tool that writes them, and the variable points at its
directory). The file is a JSON object: `label` (text, printed beside the kept container), `expiresAt` (epoch milliseconds, or
`null`, or left out for a hold with no end) and `containers` (container names) and/or `project` (a compose project). A hold is
live while it has not expired and one of its keys is the name or the compose project of a running container (every key is
matched against both), and it keeps those containers. A hold written a moment before its container runs does not count yet.
Unset or empty, no hold is read and the take-down removes everything of the stack, which is what CI and a machine with no
booking tool get; the module prints one line saying so. A set variable whose directory is missing or unreadable ends the run
(exit 1) naming it, and so does a hold file that cannot be read, after one more try. A file with neither `containers` nor
`project` books memory for a run and holds nothing of the stack. A hold whose `containers`, `project` or `expiresAt` has the wrong
shape is read as a hold on everything and is printed. With something held, the volumes that go are those the removed containers
mounted; a leftover volume nothing mounts goes with the next take-down that finds nothing held. Docker that
fails to list, or does not answer within its time, ends the run with exit 1 and the reason before anything is removed; a removal that
fails is named, the others are still tried, and the run ends with exit 1.

`npm run test:all:core` runs the stack suites and then
standalone, never stops at the first failure, and prints one status line per suite; it does not run the client suite, so
run that beside it. `npm run test:all` is `test:all:core` plus the cleanup, and does **not** start the stack. CI runs
the same npm scripts, split across jobs.

To run one file: `node --test testing/<suite>/<file>.test.js`. To run part of a stack suite through its runner, pass
node's own flags after `--`, for example `npm run test:integration -- --test-name-pattern=<pattern>`. A run that is
narrowed like that is recorded as a subset, never as the whole suite. `--shard=<k>/<n>` runs only shard `k` of the `n` CI
cuts Integration or Sync in (the same files CI's shard job `k` runs); without it the whole suite runs.

### The thirds of standalone

`testing/standalone` is one folder and three kinds of file, and the kind decides what it needs and how it runs:

- **pure**: needs `server/dist` and nothing else, except that `no-external-assets` reads a client build: CI's job
  makes one, and a local run without one skips that case (`npm run build:client` makes it). Runs at node's default width.
- **database**: opens the test MongoDB through `testing/standalone/_mongo-harness.mjs`, directly or through a helper that
  does. Runs a few files at a time, because every one of them shares one database and the full width ran it out of memory.
  The kind is derived from the imports, never from the file's name. Importing the harness also keeps the local
  embedding model offline with an empty cache, so no database test downloads a model inside its timeout; a test that
  needs ranking uses the stub embedder (`EMBEDDING_URL`), and no database test sets the model variables itself.
- **instance**: declares `@needs-instance` in its header comment and drives a running Ythril. Runs one file at a time.

A pure file may also declare `@ci-only` in its header comment (anchored to a header line, like `@needs-instance`). It stays a pure file: CI's `standalone-pure` job and `npm run test:standalone` run it, and only preflight's pure batches leave it out, for a test that is too slow, or too sensitive to a loaded machine, to run at every push (the `every-server-entry-module-loads-<n>-of-<k>` files, the module-by-module load gate cut into shards, are the ones today).

A pure file whose imports reach nothing a build or an install writes (no `server/`, `client/` or `schema/` import, no `dist` or `node_modules` path, no package, no `fetch`, no process but git) is **text-only**, and `testing/_shared/text-only-test.mjs` decides that by computation, never by a list. The preflight runs those files in a source stage, `text-only standalone tests`, before it builds anything, and the pure units after the builds leave them out, so each file runs once. CI's `standalone-pure` job runs them as its first step, before `npm ci` and the builds (`node testing/_init/run-standalone.mjs --only=text`), which is the guard for what a static rule cannot see, a build path that lives in a document or a data file: a test the classifier wrongly calls text-only fails there for want of what it needs, while on a developer machine a stale `server/dist` can let it pass until CI runs it. `a-ci-only-test-runs-in-a-ci-job` holds that every `@ci-only` file is a pure file that a CI job runs, so the marker can never mean "runs nowhere".

You do not choose the kind: write the file and the split reads it. `npm run test:standalone` (and every kind of it but the text kind, which reads no build) refuses to start when
`server/dist` is older than the server source (`--allow-stale` overrides it when you know the build is what you meant),
because a test run against the build from two branches ago has cost real debugging time.

The database third finds its MongoDB through `YTHRIL_TEST_MONGO_HOST` and `YTHRIL_TEST_MONGO_PORT`; the defaults are the
loopback port the test stack publishes (see `testing/docker-compose.test.yml`).

**On a machine with room, `npm run test:standalone:db` does not use that MongoDB.** It starts a few fresh ones of its own
(`testing/docker-compose.db-shard.yml`, an override of the same `ythril-mongo-a` service: a compose project per shard, ports
27400 and up on loopback), runs every database-backed file against one of them (the shard is a hash of the file's name, so a
file stays put when others are added), starts the slowest files first (`testing/_shared/db-file-weights.json`, regenerated with
`node testing/_init/record-db-file-weights.mjs` after a run), and removes the containers and their volumes when it ends, or
when it is interrupted. Measured on a 24-core machine with a 16-CPU, 15.6 GiB Docker VM: 1 179 s on one MongoDB, 340 s on four,
the same 5 426 tests and the same verdicts. The count follows the Docker VM (four CPUs and 3 GiB per shard, at most
four shards); a host the size of CI's runner (4 CPUs) gets one, which is the old path against the MongoDB you started. Set
`YTHRIL_TEST_DB_SHARDS=1` to force that path, or a number up to 8 to force a count. Where `docker` does not answer (inside a
container) and no count is set, the run is refused rather than quietly put on one MongoDB. A runner in a container starts
the shards from its host instead, with `node testing/_init/db-shard-stack.mjs up` (it prints the count) and
`node testing/_init/db-shard-stack.mjs down <count>` after. It forwards the ports 27400 and up into the container and sets
`YTHRIL_TEST_DB_SHARDS=<count>` with `YTHRIL_TEST_DB_SHARDS_STARTED=1`. The run then checks that every shard answers before a
file runs, and leaves the shards to be removed by whoever started them. One sharded run at a time: a second run's start removes
the first run's shards. A file's process also ends 10 s after
its database is closed (`closeTestMongo`), because a restore leaves a server-side poll running that held twelve files for 60 s
each after their tests had passed.

**One database file, against a MongoDB of your own.** A single `-db` file run against the stack's MongoDB (port 27117) holds the
stack: nobody else can start it or take it down while the file runs. `db-shard-stack.mjs` starts one fresh MongoDB for you
instead, in a compose project of its own that no other run names, and Docker picks its loopback port. Use it from a shell:

```bash
(
  set -euo pipefail
  out=$(node testing/_init/db-shard-stack.mjs own-up myfile | tail -n 1)
  read -r name port <<< "$out"
  [[ "${port:-}" =~ ^[0-9]+$ ]] || { echo "own-up printed no port: '$out'" >&2; exit 1; }
  trap 'rc=$?; node testing/_init/db-shard-stack.mjs own-down "$name" || rc=1; exit $rc' EXIT
  YTHRIL_TEST_MONGO_PORT="$port" node --test testing/standalone/<file>-db.test.js
)
```

```powershell
& {
  $ErrorActionPreference = 'Stop'
  $last = @(node testing/_init/db-shard-stack.mjs own-up myfile)[-1]
  if ($LASTEXITCODE -ne 0) { throw 'own-up failed' }
  $name, $port = "$last" -split ' '
  if ($port -notmatch '^\d+$') { throw "own-up printed no port: '$last'" }
  $env:YTHRIL_TEST_MONGO_PORT = $port
  $rc = 1
  try { node --test testing/standalone/<file>-db.test.js; $rc = $LASTEXITCODE }
  finally { Remove-Item Env:YTHRIL_TEST_MONGO_PORT -ErrorAction SilentlyContinue; node testing/_init/db-shard-stack.mjs own-down $name; if ($LASTEXITCODE -ne 0 -and $rc -eq 0) { $rc = $LASTEXITCODE } }
  if ($rc -ne 0) { throw "the run or the removal failed (exit $rc)" }
}
```

Both stop before the file runs when `own-up` fails or prints no port: without a port the file would run against the stack's
database (PowerShell: assigning `$null` to the variable removes it, and the harness falls back to 27117) or skip every test
(bash). Both remove the database when the run fails, too, and both end non-zero when the file failed or the removal did:
bash by `exit $rc` in the trap, PowerShell by a `throw` (an `exit` inside `& { }` would close the shell you pasted it into;
a script file can use `exit $rc`). PowerShell 5.1 does not throw for a failing `node --test`, so the block saves its code
(`$rc`) before the removal overwrites `$LASTEXITCODE`.

`own-up <label>` prints `<name> <port>` alone on its last line; the name is the label and eight random hex characters, so two
starts of one label are two databases. A label is lower-case letters, digits and hyphens, 1 to 40 characters, beginning and
ending with a letter or digit. Port 27117 belongs to whoever runs the stack; an own database never uses it. An own database is
one session's: two runs of the same file at once on one database drop each other's data, so give each run its own start. A start
that fails prints its container's state and removes what it made; one interrupted by Ctrl+C stops the `up` in flight, waits
for it to end, and then removes the project without printing the state, so the removal is not held up. When a start was stopped
by its time limit or by an interrupt, the database may still come up, and the error names the `own-down` command that removes
it. `own-list` shows every own database with its state, its port and the command that removes it, and `own-down <name>`
removes exactly that one (a project whose container is gone but whose network remains too), after printing its container's
state. A run killed hard skips its clean-up and leaves its database behind, so every start first removes the own databases
whose container has stopped (exited or dead), printing each, and leaves alone one that runs, is being made, restarts or is
paused; a leftover whose removal fails is printed with its `own-down` command and still counts. A leftover that still runs is
stopped by the machine's Docker booking reaper once no booking has covered it for 30 minutes, and the next start removes it.
`npm run test:down` takes down the stack's projects only and never one of these, and `npm run machine:free` prunes after
removing the stack, which leaves a running own database alone and removes a stopped one, and ends by restarting Docker, which
stops them all (their data is not kept). The most is 8, counted after the stopped ones are removed: a start that still finds
8 is refused, naming `own-list`, and two starts begun at the same moment can both pass the check.

**CI runs the database third as one job per shard, not as one job.** A runner has room for one MongoDB, so
`Standalone (database, shard <i>)` is a matrix: each job starts the one `ythril-mongo-a` and runs
`YTHRIL_TEST_DB_SHARDS=<count> YTHRIL_TEST_DB_SHARD_INDEX=<i> npm run test:standalone:db`, which runs exactly shard `<i>` of
the plan (`dbFilesThisProcessRuns` in `testing/_shared/db-shard-plan.mjs`) against the MongoDB already at
`YTHRIL_TEST_MONGO_PORT` and starts no container. An index with no count, or outside `0` to the count minus one, ends the run
non-zero: it never falls back to every file or to none. Each job uploads `test-results-standalone-db-<i>-<attempt>`, and its
results files are named by shard and unit (`dbBatchLabel`), so the merged download holds every shard's. You can run one the
same way against your own MongoDB. `ci-runs-every-db-shard-exactly-once` holds that the matrix is exactly the plan's indices
(every database-backed file runs once) and `a-db-runner-runs-one-shard-of-n` holds the runner's side. Every standalone shard is planned inside a time
budget of recorded seconds (1 876 s a database shard, 725 s a pure shard; `a-planned-shard-stays-inside-its-time-budget`): when a new file tips a shard
over, add a shard or cut better, and regenerate the committed tables with `node testing/_init/record-shard-seconds.mjs <file-times-all.json>`, never raise a budget.

To print how many files each kind holds, and how many files a stack suite selects:

```bash
node -e "import('./testing/_shared/standalone-split.mjs').then(m => { const s = m.splitStandalone(); for (const k of Object.keys(s)) console.log(k, s[k].length); })"
git ls-files 'testing/integration/*.test.js' | wc -l
```

### Document sidecars

The integration suite includes tests of the document sidecars. `doc-render` is in the default test stack. `doc-office`
(LibreOffice) is opt-in, behind the compose profile `office`:

```bash
docker compose -p ythril-test -f testing/docker-compose.test.yml --profile office up -d doc-office
```

Without it those tests skip on your machine. In CI the integration job starts it, so a skip there is an unexpected one
and fails the run (see [Skips](#skips)).

## Reading durations

A suite that got slower is a defect nobody reports, so every run leaves a record of how long each test took.

**On a pull request or a main run**, there are three places to read the timings, none of which needs any access beyond the repository:

1. **The job's own log.** Each job ends with node's usual summary (`# pass`, `# fail`, `# skipped`) because the console
   reporter stays on beside the recording one.
2. **The `test-results-<job>-<attempt>` artifacts** of the run, kept for 30 days. Each holds the JSONL files below.
3. **The step summary of the `CI advisory` job**, which downloads those artifacts and writes the run's timings. That job
   is not a required check and may fail without failing the run.

**A full run is a third kind of run.** A maintainer's push to `full-run/<bundle>` (see [The CI job graph](#the-ci-job-graph))
leaves the same three places, and its timings are read in that run's own step summary: the recorder below never records one.

**A pull request that reuses a Full run is a fourth.** When a green Full run of the pull request's own tree exists, the
pull request's suite jobs and `CI advisory` are skipped, so its run holds no durations of its own: its `Full run reuse` job's
step summary names the Full run it relies on, and the durations are that Full run's (its places above). `Build & Test` of
the pull request downloads that run's `test-results-<job>-<attempt>` artifacts and reads them as it reads its own. A pull
request that did not reuse (no Full run of its tree, a moved `main`, a `ci:full` label) reads as any other.

**The job's own log is public and unmasked.** Anyone can read it, and nothing rewrites it: the masking below covers the
files a run uploads, not the console. A secret that reaches the console is published. So the question is what can reach
repository code in `ci.yml` at all, and the answer is short:

- **A read-only job token, only where a step declares it.** Three steps hold the job token, each named by the workflow gate:
  the `CI advisory` job's timings step (`GH_TOKEN`, to read the last runs of main from the Actions API), the `reuse` job's
  deciding step and `Build & Test`'s verify step (`GH_TOKEN`, to read a Full run), and that gate's download of the reused
  run's results (`github-token`). No other step sets it; the workflow-level permissions are `contents: read`, and only those
  three jobs (`CI advisory`, `reuse`, `Build & Test`) add `actions: read`.
- **The cache token, in `prepare` and `layer-cache`.** The step that exposes the Actions cache to Buildx puts the runtime
  token and cache URL in the environment of the steps after it in that job, so `layer-cache` can send the layers to the
  cache (on a push to main only) and `prepare` can read them back.
- **Test-only credentials.** The harness MongoDB's password is a known value published in the compose file and the
  database listens on loopback only; the tokens the test stack mints belong to its own throwaway instances.
- **Not the recorder's token.** The test-run recorder is refused under CI (`GITHUB_ACTIONS` or `CI` set), so CI never holds
  its write token, and every test child's environment has the recorder's variables stripped
  (`testing/_shared/test-child-env.mjs`).

Every checkout in `ci.yml` and the image-pin check sets `persist-credentials: false`, so the token a checkout would leave in
`.git/config` is not on disk for the tests and dependencies that follow. The release workflow (`publish.yml`) is the stated
exception: it runs only on a version tag or by hand, never for a pull request, and it holds the registry secret because it
publishes the image, plus a job-scoped OIDC token (`id-token: write`, on the `publish-schema` job alone, in the GitHub
environment `npm-publish`, which admits only `v*` tags) with which npm publishes the schema package by trusted publishing: no npm
token exists. `scripts/publish-schema.mjs` refuses to run when one is in its environment (`NODE_AUTH_TOKEN`, `NPM_TOKEN`, or an
`npm_config_` key ending in `_auth` or `authtoken`), because npm would use it instead of the OIDC exchange.
It also reads that environment and its deployment policies from GitHub's public API (unauthenticated, so no token reaches the job) and
refuses unless only the `v*` tag policy is set. `the-schema-package-publishes-by-trusted-publishing` holds the job's shape. The dump of the stack's container logs on a failed job is the same channel: it
prints to this public log, so what a container prints is as public as what a test prints. `ci-workflow-is-sound` holds
the checkouts and every place the workflows hand a credential to repository code, and
`a-test-child-environment-is-one-module` holds the stripped environment, so a credential added to a job fails a gate
before it reaches a log.

**On your machine**, the same JSONL lands in `test-results/` (gitignored). Every runner (`run-suite`, `run-standalone`,
preflight) clears its own suite's earlier files first (preflight does it before its first stage, so the text stage's files stand), so what is there is only the last run's, one file per `node --test`
invocation: `test-results/<suite>-<batch>.jsonl`.

`YTHRIL_TEST_RESULTS_DIR` moves that folder out of the checkout: an absolute path, honoured by every runner, by `test-times.mjs` and by preflight's client report (`client.json`). Unset, the folder is `test-results/` in the checkout, which is what CI uses and uploads, so CI is unchanged; a relative value is refused. The test children a runner starts do not inherit it (`testChildEnv`). The folder's place is decided in one function, `timingResultsDir` in `testing/_shared/timing-reporter.mjs`.

### The line shape

One JSON object per test, per `describe` block and per file, then one closing line that says the file is whole. The
fields and their meanings are one exported description, `TIMING_SCHEMA`, and the closing line's is `TIMING_END_SCHEMA`,
both in `testing/_shared/timing-reporter.mjs`. This page does not repeat them:
a second list is a list that drifts. A test builds a real line and diffs its keys against the schema.

Four things to know when you read a file:

- **A file without its closing line is incomplete**, and every reader treats it as a failed run, never as a short one.
  `readTimingLog` in the same module is the reader to use.
- **A skipped suite counts as a skip**, which node's own `skipped` total does not. Skips are counted from the events.
- **A failure is read from the failure events**, never from a count: a file whose `before` hook throws shows `fail 0` in
  node's tail and exit status 1.
- **A failure message is stored as its first line, capped, with token-shaped strings masked.** No stack, no diff.
  The client's Vitest report (`client.json`) is the other half of a run's artifacts, and holds full messages; the
  client job rewrites it through the same masking, in place, before it uploads it (`scripts/mask-client-report.mjs`),
  and removes a report it cannot read rather than upload it raw. The recorder masks what it stores for itself as well, so a
  report that reached it unmasked still stores no secret.

The recording is attached to a `node --test` run only by `testing/_shared/timing-reporter-flags.mjs`. It makes the
destination directory first (node exits 7 when it is missing), names the default reporter beside ours so the console
output is unchanged, and never throws into the run. A reporter fault costs one warning on stderr; the exit status stays
the tests'. If you write a new runner, call that helper; a source gate finds runners by what they call.

### Where the time goes inside a file

A node file's duration includes loading its module. A client file's is vitest's own, from its start to its end, and leaves out
collection and setup, so a client figure is not comparable with a node one. When a file is slow, ask three questions: how long its hooks took, how
long it spent waiting, and how long it spent working. The hooks are in the suite records. The waits are recorded by the
shared wait helper when `YTHRIL_TEST_WAIT_TIMING_FILE` names a file to append them to (one `{"type":"wait",…}` line per
wait, held or timed out); nothing sets it for you, so set it for a run you want to break down. Work is what is left.

### Trends

```bash
node scripts/test-times.mjs --trend [--last N] [--flags]
```

`--trend` reads the recorded runs (branch `main`, whole-suite runs, passed) from the Ythril instance you point it at, not
from GitHub, so it needs the recording setup below. It prints the newest `--last N` runs of each suite (the client is a suite
like the others), and states the day of the first recorded run so a short history is not read as a long one. `--flags` also
judges the newest run of each suite against the ones before it and names a file or a suite that is slower than it has been.
The thresholds are constants beside the function that applies them in `scripts/test-times.mjs`; read them there. A client
file takes a few seconds, so a client file's flag cannot fire (a file must be 30 seconds over its usual); the client suite's can.

### The summary of one run

```bash
node scripts/test-times.mjs --summary --results <folder of downloaded results>
```

This is what the `CI advisory` job runs over the artifacts it downloads (`test-results-*` of this attempt, merged into one
folder: every job's `*.jsonl` and the client's `client.json`). It prints, and writes to the run's step summary: a row per
suite, the client's included (tests, passed, failed, skipped, files, test time, wall time, outcome, where `incomplete` means the
results were cut off, or a client test never reached a verdict, and are not read as passed), the slowest files and tests, every
skip with its reason (the ones CI does not expect are marked), and the failures, each message as inline code. A client report
that cannot be read is one line saying why, never quoting it. With `GH_TOKEN` it also names the files and suites slower than the last ten runs of `main`, read
from their artifacts, so it needs no Ythril instance; a baseline GitHub will not give is a warning and the summary still
prints. It records nothing.

## Recording runs to a Ythril instance (optional)

This is for maintainers who want a long history of how long main takes. Nothing else needs it, and the line
`test-times: not recorded: …` that a run may print is normal when it is not set up.

`scripts/test-times.mjs` turns the JSONL into one `Test-Run` chrono entry per node suite, and the client's vitest report
(`test-results/client.json`) into one more, suite `client`, and writes them to a Ythril instance you point it at. The fields
of an entry are one exported description, `TEST_RUN_SCHEMA` (declared in `scripts/_shared/telemetry-record.mjs`, exported from the script), and the recorder builds its object from that
list, so a field outside it is a bug. **The recorder is run by hand**: nothing runs it after a local run or after a CI run,
so a history has the gaps of the days nobody ran `--record` or `--record-ci`. Its commands:

```bash
node scripts/test-times.mjs --record              # record the local run in test-results/
node scripts/test-times.mjs --record-ci           # record the completed CI runs not yet recorded
node scripts/test-times.mjs --record-ci <runId>   # the same, and fail unless that run is among the runs listed
node scripts/test-times.mjs --rewrite <recordKey> # record one run again from its own results
node scripts/test-times.mjs --help                # every flag and variable, printed
```

| Variable | Meaning |
|---|---|
| `YTHRIL_TEST_RUNS_URL` | The Ythril instance to record to, for `test-times.mjs` and for `trade.mjs --record` / `--history`, and to read from for `test-failure-rates.mjs`. `https`, or `http` to `127.0.0.1`, `localhost` or `[::1]`. |
| `YTHRIL_TEST_RUNS_TOKEN` | A token that may write chrono entries in the space the scripts record to. Never printed, never stored, never in a payload, and never handed to the `gh` and `git` children of `trade.mjs`. |
| `YTHRIL_TEST_RUNS_LOCK_WAIT_MS` | How long a recorder waits for the record lock (one per repository, in the git common dir), in milliseconds; a positive integer, default 120000. Both `test-times.mjs` and `trade.mjs --record` honour it. |
| `GH_TOKEN` | A token that may read this repository's Actions runs and artifacts, for `--record-ci` and `--rewrite`, and for `trade.mjs --record`, which refuses at once without it. |
| `GITHUB_API_URL` | The Actions API base. Defaults to the public GitHub API. |
| `YTHRIL_TEST_RUNS_LISTING_WAIT_MS` | For `--record-ci <runId>`: how long, in milliseconds, the listing is read again for a run it does not hold yet before the pass fails. A positive integer; default `180000`. |
| `YTHRIL_TEST_RUNS_LISTING_INTERVAL_MS` | The pause between two of those reads, in milliseconds. A positive integer; default `20000`. |

What the recorder guarantees, and why each is there:

- **A recording problem is never a test failure.** Unconfigured, unreachable or refused, it keeps the payload in
  `test-results/unrecorded/`, prints one line saying why, and exits 0. The next `--record` that can reach the instance
  sends what was kept.
- **One record per run.** The identity is `recordKey` (`source:runId:attempt:job:suite`). The recorder finds by it, then
  updates or inserts, under a lock so one repository (every worktree of it) has one writer, and collapses duplicates of a key to the newest.
- **The CI walk stops at the first recorded run.** `--record-ci` goes newest run first and stops at a run the instance holds a
  record of for every job whose results artifact the run still lists, deciding that from the artifact list and the keys it
  holds, with no download. A run recorded in part is completed (only the jobs it lacks are written), a recorded run whose
  artifacts have expired is left as it is, and a recorded run with an artifact that can never be read (not a zip, past the
  size cap, or a client job's artifact with no readable `client.json`, which is read by that exact entry name from that job's
  artifact and from no other) is said once per pass and does not fail it. When a pass meets no completely recorded run it
  says what it met: runs recorded but missing a job's record are completed and the walk goes on.
- **Only trusted CI runs are read.** `--record-ci`, the baselines and `--trend` start from one function that admits a
  push to `main` of this repository through `ci.yml`, decided from the run object the Actions API returns and from nothing
  an artifact says about itself. A pull request, a fork or another workflow, a full run included, is never recorded.
  Artifact bytes are read as hostile input: size caps, no `..` or absolute names, nothing written to disk.
- **A caller that waits for a run names it, and a pass that did not list it fails.** The listing is a page of the completed
  pushes to `main`, and a page older than the run just finished lists nothing of it: the pass used to record what it found,
  print `recorded 0 record(s)` and exit 0, a success that recorded nothing of the run asked for. `--record-ci <runId>` takes
  the id the Actions API gives the run and records as the bare form does, but looks for that run in the listing before it
  writes anything, and a pass that does not find it exits 1. A run absent from the listing is refused as **not in the
  listing of completed pushes to main**, with the reasons it may be absent (a stale listing, or a run that is not a trusted
  one); a run the listing holds but the trust function refuses (a full run, a pull request's) is refused as **not a trusted
  run**, and its artifacts are never requested. An id that is not a positive integer is refused as such before any request is
  made. The listing lags a run that has only just finished, so a pass that names a run which the listing does not yet hold
  reads the listing again, every `YTHRIL_TEST_RUNS_LISTING_INTERVAL_MS` (default 20000) for up to
  `YTHRIL_TEST_RUNS_LISTING_WAIT_MS` (default 180000), before it refuses, and the refusal says the listing was read again for that
  long; the bare form and `--rewrite` read it once. The bare form keeps its stopping rule, and every pass prints the newest run it listed, so a stale page is visible.
- **Incomplete is not passed.** A results set without its closing line, with a wrong count or a torn last line is recorded
  as `incomplete`. The client's report is `incomplete` when a test never reached a verdict, when the test command's own
  result (`runnerOutcome`, written into the report by CI's mask step and by preflight) says it did not succeed and no
  failure is counted, or when vitest says `success: false` with none; a report from before that stamp existed is read
  without it, and a test command that died outside the assertions leaves such a report looking clean. A baseline is drawn
  only from whole-suite, passed, `main` runs, each suite on its own, and the run being judged is left out of its own baseline.
- **The client is one suite, counted once per cause.** A spec file that never collected, or whose `beforeAll` threw, is one
  failure with its reason (or `(no message)`); a run in which every file failed so is `failed`, not refused. A local run is
  `full` when every `.spec.ts` tracked at the recorded commit is an entry of the report; a CI run's client job always runs the
  whole suite. A client report older than the commit being recorded is not that commit's run: it is said in one line and not
  recorded, and the node suites beside it are. Each suite's trouble is only that suite's.
- **Layout is a label, and time is the job's own.** `layout` says `ci-parallel-v2` when a run left results of more than one
  test job and `ci-serial-v1` when it left one, read from the artifact names, never from a job's name. It is not a key to
  compare records by: records written before this was derived so all say `ci-serial-v1`, and their `wallMs` was the run's, not
  the job's. A job's `wallMs` is the span its own results recorded (a node suite's start and end, the client report's start
  to the end of its last file); a job whose results record none has none.
- **CI never holds the token.** Recording is refused when `GITHUB_ACTIONS` or `CI` is set, and `run-suite`,
  `run-standalone` and preflight strip the `YTHRIL_TEST_RUNS_` variables (and the marker variable `node --test` sets
  in its own children) from the environment of every test they start, so a test cannot read the recorder's
  credentials. Both are dropped in `testing/_shared/test-child-env.mjs`, which every test child's environment is built
  by.
- **The connection is guarded in one place**, `scripts/_shared/ythril-api.mjs`: a URL that is not `https` or loopback is
  refused at construction, redirects are errors, a request times out, and an error never contains the token or the URL's
  credentials. `benchmarks/` uses the same module.
- **Entries expire** under the retention the chrono type declares on the instance, so the history is bounded. The
  declaration is not written by hand: `node scripts/test-times.mjs --type-schema` prints the `schema_update` arguments
  (the `Test-Run` type, one year of retention, embeddings suppressed, and the server's default chrono types beside it,
  in merge mode), generated from the same list the recorder writes its records by. Send them with `schema_update` on
  `y-proj-ythril` once, and read the type back with `space_meta`; without that, nothing bounds the history.

`node scripts/test-failure-rates.mjs [--since <days>]` reads the records back (default: the last 30 days) and names every
test that failed on a commit that also passed, as its failures over the runs that ran its file ("1 of 2"), highest rate
first. A run is one attempt of one recorded run; a test is named when its file ran without it failing in another attempt
of the same run, or in another run of the same commit and kind. A record from uncommitted changes never pairs, and a pull
request run pairs only within its own run. Exit 0: none; 1: it names some; 2: the records hold no result per test, fewer
than two runs do, or they cannot be read, never a pass. Every answer says the kinds of run it rests on and those absent (a
CI record without a kind is a push to main, a local one local), the records and runs read, and the records it left out.
`--list never-failed,together` (or `--list all`, which adds the first list) prints two more lists over the same runs:
the slowest tenth of the test files by the per-file times of `test-results/file-times-all.json` (written by
`node scripts/test-times.mjs --preflight-costs`; the client's files, whose times are vitest's, are ranked among themselves)
that have no recorded failure in the span, each with its time and the number of runs that ran it, a file that ran in fewer
than two runs being left out and counted; and the groups of two or more tests that each failed at least twice and failed in
exactly the same runs every time, compared over the runs that ran both tests' files. Exit 0: the asked lists are empty;
1: one holds an entry; 2: the records hold no result per test, fewer than two runs do, or the per-file times cannot be read
(missing, stale or empty), never a pass.
The rules are `scripts/_shared/failure-rates.mjs`; the reading, shared with `--trend --flags`, is
`scripts/_shared/test-run-reads.mjs`.

## Skips

A skipped test proved nothing, and a green run with skips in it is how an unbuilt client, a sidecar that never started and
an embedder that never loaded each read as "passing". So the rule is: **a skip is allowed on your machine for something you
can fix there, and refused in CI unless it is expected.**

- **Skip with `t.skip(reason)`** (or the `skip` option), always with a reason that tells the reader what to do. Never print
  a line and `return`: no reporter can tell that from a pass. A source gate refuses a test body that returns on an absent
  input without asserting anything (`a-test-that-finds-its-input-absent-says-so`).
- **An input that is absent locally and must be present in CI** goes through `testing/_shared/absent-input.mjs`.
  `requireInput(t, present, why)` skips off CI and **throws on CI**; `absentInputReason(why)` is the same for a `skip`
  option evaluated up front. The CI half lives inside them so a caller cannot forget it. CI means `CI` or
  `GITHUB_ACTIONS` is set to something other than `''`, `false` or `0`, which GitHub Actions always does; that one
  reading is `testing/_shared/running-under-ci.mjs`, and the recorder, the suite runner and the changelog check use it
  too.
- **`requireEmbedding(t, available)`** is that rule for the embedder, and is how every test that needs a model asks for it.
- **A skip that is expected in CI** carries the reason prefix `expected-in-ci:` followed by exactly one cause, for example
  `expected-in-ci: corpus not fetched`. Only the files on the list in `testing/_shared/expected-in-ci.mjs` may use it,
  each with the reason it is allowed and the causes it may name; the source gate
  (`a-skip-that-expects-ci-lives-in-a-listed-file`) checks the list both ways, and the CI gate reads the same list. Adding a row is a decision about what CI is
  allowed not to run, made in review, and it must be the absence of something CI never has, not of something it is
  supposed to bring up. One cause per skip: a message that joins two causes with `||` excuses the one that should fail.
- **CI fails on any other skip**, in the gate job, from the JSONL: `scripts/unexpected-skips.mjs`, which also reads the
  client's Vitest report (`client.json`, written by the client job). A skipped test fails the run unless its reason starts
  `expected-in-ci:` AND its file is on the list; the client suite has no expected skips at all, so anything it does not
  pass or fail is named. It exits 2, not 0, when the results cannot answer (a missing or cut-off file).
  `node scripts/skip-check.mjs <run id>` reads that step's verdict for one finished run, with the same exit codes; a
  partial re-run whose gate job did not reach the step answers 2. On a pull request that reused a Full run (see
  [The CI job graph](#the-ci-job-graph)) the step read that Full run's results, so its verdict is the Full run's, not one of
  the pull request's own suites.
- **What local preflight's missing database half costs and saves** is measured, not argued: `node scripts/trade.mjs` (optionally
  `--limit N`, or `--line full-run/bundle-<n>` for one Work-Log line) reads the Full runs through `gh` and counts each by the
  conclusion of its database step in every attempt. It reports CI minutes saved (the database step of each Full run, a proxy
  for the local time skipped), CI minutes the failures cost (the repeats they caused), and the calendar time from a failing step
  to the next green one on its own line, apart from the CI minutes. Runs from before the change are the baseline, reported
  separately; pull request runs of `ci.yml` are outside it. A cancelled database step is excluded as superseded only when a
  newer run of the same ref was created no later than the cancel (`full-run.yml` cancels per ref); otherwise it is a timeout
  and counts as a failure. A run the report leaves out is named with its kind (`superseded`, `never-started`, `not-a-bundle`,
  `unread-budget`, `unplaced`, `missing-field`). It exits 2 on a bad argument (refused before any `gh` call), when `gh` is
  missing or logged out, when any read fails, and when the listing fills its limit. A ten-minute budget ends the reading: it
  is checked before every attempt's `gh` call and every `git` placement, so a call in flight can run past it by its own 60
  seconds, and the runs it did not reach are named `unread-budget`.
- **Recording that trade, and reading it back** (Q-590): a printed figure cannot show a trend, so
  `node scripts/trade.mjs --record full-run/bundle-<n>` (one or more refs) writes ONE `Trade` chrono entry per bundle to the
  instance `YTHRIL_TEST_RUNS_URL` names, in `y-proj-ythril`, keyed `properties.recordKey` = `trade:<n>`; the refs of one bundle
  (`bundle-106-a0`, `bundle-106-a`) are one record. Every figure is a JSON number (failures, timeouts and unresolved failures
  are counts; minutes are rounded to two decimals); the entry's `startsAt` is the first counted run's creation and `endsAt`
  the last completion of a counted run. It reads with the limit it is given (`--limit`, default 500) and, when that listing fills
  the limit, reads once more at 5000 (two reads at most); a listing that fills 5000 is refused naming `--limit`. A re-record
  replaces the stored record, writing every field again (an optional field the new record lacks is deleted, not kept), only when
  its run ids contain every run id the stored record holds (the listing shows the latest runs only); otherwise it **keeps** the
  stored record and says it holds runs the listing no longer shows.
  - **Refused, named, with nothing sent:** an unknown cut-over, a bundle with no counted run after it, a bundle with a run that
    is `unread-budget`, `unplaced` or `missing-field` (its figures would be partial), and a bundle whose number the listing
    spells two ways (`bundle-106` and `bundle-0106`: one bundle, two sets of figures, so the refusal names both). A number is read
    under every spelling when any spelling is asked for. One refused bundle stops the whole call; the others are not written either.
  - **Exit 2, never 0, when a recording did not happen:** a bad argument (`--record` with no ref, with `--line`, a ref that is no
    bundle: refused before any `gh` call), `YTHRIL_TEST_RUNS_URL` or `YTHRIL_TEST_RUNS_TOKEN` unset, `GITHUB_ACTIONS` or `CI`
    set (CI never holds the token), a refused bundle, a write the instance refused, or the record lock still held by another
    recorder when `YTHRIL_TEST_RUNS_LOCK_WAIT_MS` (default 120000) runs out (nothing was written; run it again). 0 is a record
    written or kept.
  - **The type is declared once, by hand, before the first `--record`:** `node scripts/trade.mjs --type-schema` prints the
    `schema_update` arguments (the `Trade` type with every field, one year of retention, embeddings suppressed, the server's
    default chrono types beside it, merge mode); send them with `schema_update` on `y-proj-ythril` and read the type back with
    `space_meta`. Both record types (`Test-Run` and `Trade`) are declared from `scripts/_shared/telemetry-record.mjs`, the one
    place a spec lives; a gate holds every spec it registers to what the server's validator accepts.
  - **`node scripts/trade.mjs --history`** reads the `Trade` records back and prints the totals over time: the failure rate as the
    sum of `afterFailures` over the sum of `afterCounted` across records (not a mean of per-record rates), and the mean saved,
    cost, net and calendar minutes per bundle, over the records with at least one counted run. It needs
    `YTHRIL_TEST_RUNS_URL` and `YTHRIL_TEST_RUNS_TOKEN` (exit 2 naming the one that is unset), is refused under `GITHUB_ACTIONS` or
    `CI` (the token is not there; the line says a read is refused), and refuses, printing no figure, when the instance holds more
    `Trade` records than the 500 it read: a total over part of the history would read as the whole. `--type-schema` prints
    indented JSON, as `test-times.mjs --type-schema` does.
  - **One writer per repository.** The lock around find-plus-write lives in the git common dir, so two worktrees share it (it was
    in `test-results/` and each checkout held its own); trade takes it only for the write, after the reading. Both recorders wait
    for it up to `YTHRIL_TEST_RUNS_LOCK_WAIT_MS`; test-times keeps its payload on disk when the lock cannot be placed or waited for.
  - **The children get a clean environment.** `gh` and `git` are started with `testChildEnv()`, so the recorder's token is not
    handed to them.
- **Locally**, Windows-only skips and the like stay skips; the refusal is CI's.

A test that needs a precondition (a session, a prior test's output) throws once in its `before` hook or in one assert
naming the cause, so one root cause is one red and not a cascade of "prior test failed".

## Waiting

A wait has four decisions in it that hand-written copies each got differently, and each has cost a red CI run: what is
said at the deadline, whether a thrown probe ends the wait, whether a probe that never answers can outlast the deadline,
and whether a timer is left armed. They are made once, in
`testing/_shared/wait-for.mjs`; read its header for the full contract.

| Need | Use |
|---|---|
| Wait until a condition holds; throw, naming what never held and the last value, if it does not | `waitFor(condition, timeout, interval, diagnose, { what, thinMargin, tolerate })` |
| The same wait, answering `true` or `false` at the deadline | `holdsWithin(…)` |
| The same wait, answering the value the condition held with | `waitForValue(…)` |
| Wait until a state was read that you accept, and get that reading back (the timeout names the last one read) | `waitForReading(read, accept, timeout, interval, options)` |
| Wait for one operation for at most a time, without abandoning it, and learn whether it finished | `settleWithin(promise, ms)` in `testing/standalone/_write-faults.mjs` |
| Wait for work the server started behind an answer (an audit row, a snapshot, a sweep, a conversion run) in the same process, instead of polling for what it leaves | `backgroundSettled({ space, kind }, { what, timeout })` from `testing/_shared/background-settled.mjs`; it names a space or a kind (never everything), is bounded, and on a timeout names each job still running by kind, space and age. A kind that is not in the server's list of background kinds throws, so a typo cannot pass without waiting |
| Race an answer against a deadline, the deadline answering (or throwing) when it passes first | `raceDeadline(work, ms, 'race timeout: <detail>', onLate)` from `testing/_shared/sleep.mjs`; it clears the deadline's timer the moment `work` settles, so a won race does not keep the process alive for the rest of `ms` |
| A fixed delay: time itself is the subject. Anything else is a guess that wants a condition | `elapse(ms, '<kind>: <detail>')` from `testing/_shared/sleep.mjs`, the kind one of the kinds below |
| A throwaway server on loopback, ended without waiting for a client that never leaves | `const local = await listenOnLoopback(http.createServer(app))` from `testing/_shared/local-server.mjs`; it gives `{ port, url, close }`, binds `127.0.0.1` only, and `close()` is safe twice |

Use `holdsWithin` in a `before` hook that lets the tests decide: a throw there cancels the whole file, where a verdict
reaches `requireEmbedding` and a skip. Use `tolerate` for a server that is restarting and refuses connections; a probe
that throws anything else propagates at once. `diagnose` may be a function that goes and looks at something, and it is
awaited. `waitFor` from `testing/sync/helpers.js` is this module with the thin-margin warning on, because a stack wait that
passes with little budget left is one slow runner from a timeout; a poll of something in-process leaves it off.

**A fixed delay names its kind.** A test that sleeps and then reads a result has guessed how long the thing takes, and a
free-text reason ("let the server settle") is that guess with a label. So `elapse` takes `'<kind>: <detail>'` and throws,
before arming any timer, unless the kind is one of these:

| Kind | When time itself is the subject |
|---|---|
| `absence window` | nothing may happen during it — and the positive control (the thing that DOES happen) was awaited first |
| `ttl elapses` | a time-to-live or a window has to run out before the next step |
| `timestamps differ` | two writes must carry different millisecond stamps |
| `simulated latency` | a fake does slow work on purpose |
| `pacing` | a rate the subject enforces, or one the test keeps to on purpose |
| `bind-mount propagation` | a file written on the host is not yet seen inside the container (a reload before then writes the stale file back) |
| `sampler interval` | a sampler takes readings at a fixed rate until it is told to stop |
| `race timeout` | the losing side of a race against a deadline: the one kind `raceDeadline` takes, and the one it requires |

The gate reads every call of `elapse` — awaited or not, in a `.then`, a wrapper, under any import name — and wants its
reason as a literal. Import it by name; a namespace or default import of `sleep.mjs`, or a re-export of it, is refused,
because the gate could not see the calls through it.

**A race against a deadline goes through `raceDeadline`, never through `elapse` or a timer inside a `Promise.race`.** The
timer that loses a race stays armed, so the process lives for its whole length after the last test has ended and the file's
time in CI is that much longer than its tests. A bare `setTimeout` in a race that is neither cleared nor `unref()`ed, and a
race against `elapse` or against `node:timers/promises`' `setTimeout` (neither gives a handle to clear), are findings of
`a-test-waits-and-listens-through-one-helper`. `raceDeadline` holds the timer in the one place that clears it.

**A site that asks a different question stays, with a marker** in the comment block directly above it. Which marker
depends on the site:

| The site | Marker | Gate |
|---|---|---|
| A hand-written poll loop: an awaited sleep and a condition, with either a deadline read from the clock, or a body that leaves the loop on the condition (`if (…) break`, a `try` that returns) however the loop is bounded — an attempt count is a poll too. A condition only in the loop's head (a work loop, a queue drain) is not | `// waits-differently: <reason>` above the loop | `a-poll-is-written-once` |
| A fixed delay that is not `elapse` (`await new Promise(r => setTimeout(r, ms))`, `timers/promises`' `setTimeout`, a local helper that is only that promise, a browser page's `waitForTimeout`, a helper from elsewhere named like a sleep) | `// waits-differently: <reason>` above the delay, or above the loop it sits in | `a-test-waits-and-listens-through-one-helper` |
| A hand-bound server (any `.listen(...)`: no host, a host variable, `localhost`, `0.0.0.0`, a LAN address, or `127.0.0.1` spelled by hand) | `// own-listener: <reason>` above the statement, or above the `new Promise` statement that holds it | `a-test-waits-and-listens-through-one-helper` |

The reason must say something: two words at least, and a bare marker or a one-word one is the site without one. A marker
above a function covers nothing inside it. A listener keeps its own when it reads `server.address()` beyond the port,
closes with timing that matters, tests connection lifetime, or has to bind a LAN address or every interface (the SSRF
guards block loopback); a server that is only there to answer a request goes through `listenOnLoopback`. Both gates read
the comment through one reader (`markerReason` in `testing/_shared/timer-sites.mjs`), and what counts as a sleep is
decided once, there, for the poll gate and the delay gate alike. The client cannot import the `.mjs`, so a client spec is
the usual case for a marker on a poll.

**What the gates do not read:** `benchmarks/` (product-facing, with no dependency on the test tree, so it imports nothing
from `testing/_shared`). The delay and listener gate reads every other tracked `.js` and `.mjs` under `testing/` and
`scripts/`, not the client's `*.spec.ts` (Vitest's own, run with fake timers); the poll gate reads `testing/` and the
client specs too. Neither sees a `for…of` loop (bounded by its list) or a recursive poll (`setTimeout(poll, …)`).

## Shared derivations

A gate that concludes about a whole set reads the set out of the code, through one helper, and never from a list of its own. For the
documents sync validates a push with, that helper is `testing/_shared/incoming-sync-schemas.mjs`: `incomingSchemas` derives every
`Incoming…Doc` schema from `server/dist/sync/incoming-schemas.js` (a module export of that name with a zod `.shape`), and
`embeddableIncomingSchemas` derives the ones whose records can carry text to embed. It carries the floor inside, so a broken import throws
instead of handing a loop an empty set. A gate that asserts something of the incoming schemas calls it; never count them in a test or in
prose, because a hand-written list is how a gate once reported clean about a document it never checked.

A test that holds the memory something takes to a charge or a bound reads the heap through `liveHeap` from `testing/_shared/live-heap.mjs`. It
collects first and leaves out the code V8 compiles, which a busy process does at a moment of its own. Where the room to the bound is small, make
a first pass that is not measured, and judge the middle one of three readings. A file that keeps the highest of many readings, held to a bound
far above, may read the heap by itself; it stands with its reason on the list of
`testing/standalone/a-test-reads-the-live-heap-through-one-helper.test.js`.

## The changelog rules

The changelog and the release notes cut from it are public, so they are held by gates, not by review alone. It stands in two files:
`changelog/UNRELEASED.md` holds the lines of the next release, `CHANGELOG.md` the releases of the current major. A shipped-code change
needs a line in `changelog/UNRELEASED.md`, under the heading of its kind (`scripts/check-changelog.mjs`, the `changelog` job). A line
under `[Unreleased]` in `CHANGELOG.md` is refused; a patch on a release line writes its own version section there, as before. The
unreleased file has no limit on its length: never shorten a line you did not write to make room for yours.

The `changelog` job also holds the unreleased file as a whole. It refuses a line no rule reads (text above `## [Unreleased]` other
than the file's opening, a further second-level heading, a heading that is none of the kinds), which the cut and the release gate refuse too.
It refuses a line that stands word for word in a released section, and it lists every line the branch dropped since it left the base
or last merged it, as a question that refuses nothing: look at it after resolving a conflict. Both are asked only when the unreleased
file stood at that point (the merge base).

The text of both files is held by two standalone files that run in the static preflight:

- `the-changelog-is-written-for-its-reader` holds the form: an entry is one or two lines and 300 characters, opens with a bold subject,
  carries no internal id and no narration of how it was found, and says what changed and not why. A released section and `CHANGELOG.md`
  itself stay under their size limits, which only go down.
- `a-changelog-entry-names-no-internal-mechanism` holds the content: an entry says what the reader can now do or what changed for them,
  and names how the server does it nowhere. Over the unreleased lines and every release after 6.5.7 (the released sections up to it stay as
  published), a line names none of: a source path (`server/src/...`, a `.ts` file), a collection the server keeps (`<space>_rdf_quads`),
  a term of the mechanism list in `scripts/_changelog-mechanisms.mjs` (a data structure or algorithm, each with its reason), or a
  camelCase, snake_case or PascalCase name in a code span that no tool, parameter, config key, code, metric or route parameter carries.
  Routes, tools and their parameters, config keys, environment variables, codes, metrics and headers are public and welcome: they are
  read from the code on every run (`scripts/_changelog-surfaces.mjs`), never listed, so a rename in the code is followed without an edit.
  Add a row to the mechanism list, with its reason, when an entry slips a word through.

The same rule runs where the text is published: `scripts/release-gate.mjs` fails the `changelog` gate on it before a tag, and
`scripts/release-notes.mjs` refuses to cut the notes of a section that breaks it (`a-release-cut-holds-the-mechanism-rule`). It cannot tell
an idea written in plain words from an outcome; the term list is the net for the words we know, and a reviewer reads each entry as an
outsider would.

**At a release**, after the version bump and before the tag, `node scripts/cut-changelog.mjs <version> <date>` moves the lines of
`changelog/UNRELEASED.md` word for word into a new section of `CHANGELOG.md` and empties the file to its headings. It says by how many
lines the section is over the limit of a released section, its opening sentence counted, and changes nothing when the version has a
section, the date is not a `YYYY-MM-DD` day, no line waits or a line stands where no rule reads it. The release gate fails on a
section over that limit. Then write the one sentence the section opens with, tighten the section when it is over the limit, and
at a new major move the previous major's sections into `changelog/`. `npm run release:gate -- --releasing` refuses the release while a
line still waits, in either file.

## How a new test file reaches CI

A test file that no job runs is not a test. Two derived checks hold that, one on what CI selects and one on what actually
ran:

- **Selected.** `node scripts/unrun-tests.mjs` reads the commands of `.github/workflows/ci.yml`, follows the `npm run`
  chains, and subtracts what they select (the globs, the standalone split, the suite table in `testing/_init/run-suite.mjs`,
  the Vitest `include`) from the tracked test files. It exits 1 naming the files no selection reaches, and 2 when its own
  derivation is broken (no workflow, no selection, too few files), never 0. Preflight runs it.
- **Executed.** `node scripts/executed-tests.mjs --results test-results` subtracts the files with at least one test event in
  the JSONL from the tracked ones, which catches a file a glob matches that loads and registers nothing. It refuses an
  incomplete or empty results folder rather than reading it. The gate job runs it.

What that means when you add a file:

- Put it directly in `testing/standalone`, `testing/integration`, `testing/sync` or `testing/red-team-tests`. Those folders
  select `*.test.js` directly inside them; a nested test file is refused by name (helpers and fixtures may live in
  subfolders as `.mjs`).
- **`git add` it.** The runners take their files from `git ls-files`, because an untracked file would run on your machine
  and never in CI. A stack suite warns about an untracked test file locally and does not run it.
- A new test **folder**, or a new kind of runner, needs a job that runs it and a row in the suite table, or `unrun-tests`
  names every file in it.
- A new CI **job** that runs tests uploads `test-results-<job>-<attempt>` with `if: always()` and `if-no-files-found: error`,
  and is added to the gate job's `needs`; the workflow gate derives the jobs from the YAML and fails when one is missing.

## The CI job graph

The authoritative description is the comment at the top of `.github/workflows/ci.yml`; the workflow gates
(`ci-workflow-is-sound` and its siblings) read the parsed YAML. The shape:

- **`reuse`** (named `Full run reuse`, pull requests only) decides, in a few seconds, whether this pull request's run reads
  the results of a green Full run of its own tree instead of running the suites. It reuses only when all of these hold:
  no `ci:full` label; the merge tree equals the tree of the pull request's head commit (so `main` has not moved under it);
  the newest Full run of that head commit is a push to a `full-run/` ref of this repository, completed and green on its
  latest attempt, with its `Full run / Build & Test` a success; and every results artifact of that attempt is listed and
  unexpired. Its one output, `full_run`, is `<run id>.<attempt>` or empty. It **fails open**: anything it cannot establish
  (an API error, a short page, a 120 s deadline) is "no reuse", the whole graph runs, and the reason is in its step summary.
  A push to `main` and a Full run never reuse (the job is skipped). A pull request from a fork never reuses: a Full
  run must belong to this repository. A pull request into a release branch reuses only when its head has a green Full run of
  the same tree, which a patch branch usually has not, so it usually runs every suite.
- **`changelog`** is the pull request's CHANGELOG check, a job of its own because a reused run skips every suite job and the
  check is not one of them. It waits for nothing and carries no condition.
- **Jobs that start at once** because they need nothing from the image: the client tests and build (`client-tests`), the
  standalone files that need only `server/dist` (`standalone-pure`), the standalone files that need only the test MongoDB
  (`standalone-db`, one job per shard of the plan), and `prepare`. Each waits for `reuse` and **stands down** (is skipped)
  when `reuse` named a Full run. `standalone-pure` is a matrix of three shard jobs, each running
  `npm run test:standalone:pure -- --shard=<k>/3`: the runner packs the pure files by the seconds recorded in
  `testing/_shared/pure-file-seconds.json`, each shard uploads `test-results-standalone-pure-<k>-<attempt>` and writes
  `standalone-pure-<k>of3-<batch>.jsonl`, and the text-only step runs in shard 1 only.
  `ci-runs-every-standalone-pure-shard-exactly-once` holds that every pure file runs in exactly one shard. Without `--shard`
  the script runs every pure file, as it does locally and in the preflight.
- **`prepare`** runs the docs lint and the one build of the test image, written as an archive other jobs load. It only
  reads the layer cache, and its buildx setup does not clean its builder up at the end of the job (the runner is discarded).
- **`layer-cache`** runs on a push to `main` only and is the one job that writes a cache: the layers of the test image and of
  each document sidecar, built `--output type=cacheonly`. It waits for `reuse` alone, so it starts with the run and the write
  never holds `prepare` or the jobs that wait for the image (on main it took 276 s and 160 s of `prepare` in two of five
  recorded runs). It stands down on a reused run, and a pull request or a full run skips it. `Build & Test` waits for it and
  lets it be skipped on those events, never on a push to `main` with no run reused, so a cache that silently stopped being
  written fails the run.
- **Stack jobs** wait for `prepare`, load the image and start only the services their suite drives, with
  `--no-build --pull never` so compose can neither rebuild nor pull a different image: the standalone instance third
  (`standalone-instance`), `integration`, `sync` and the red team (`redteam`). Each ends by uploading its results and, on failure, dumping the containers' logs. They
  stand down on a reused run too, and also require `prepare` to have succeeded. `integration` and `sync` are each a matrix of
  shard jobs, each with a stack of its own, running `npm run test:<suite> -- --shard=<k>/<n>`: the runner packs the suite's
  files by the seconds recorded in `testing/_shared/suite-file-seconds.json` (longest first into the emptier shard), so the
  halves take about the same time; each shard uploads `test-results-<suite>-<k>-<attempt>` and writes `<suite>-<k>of<n>.jsonl`,
  so the gate's merged download holds both. `ci-runs-every-integration-and-sync-shard-exactly-once` holds that the matrix is
  every shard of the runner's count and every tracked file of the suite runs in exactly one.
- **`Build & Test`** (`test`) is the only required check. It waits for every other job and fails unless each succeeded; a suite job
  may be skipped only beside a named, reused Full run, and `reuse` and `changelog` must then have succeeded. Where a run is
  reused it reads that Full run again first (its commit, trigger, branch, repository, latest attempt, its own gate and every
  results artifact) and **fails closed**, naming the remedy (re-run the whole PR run); then it downloads that run's results,
  or this run's when nothing was reused, and runs the same two evidence checks over them. Its name is exact: the repository
  ruleset requires the context by that name and the merge monitor waits for it, so renaming it, or putting a matrix on it,
  silently removes the gate. GitHub creates the check only when the jobs it needs have finished, so while others still run
  there is no `Build & Test` yet, which means in progress and never passing.
- **`ci-advisory`** (`CI advisory`) is not required and may fail: timings and trends. It reads this run's own results, so it
  stands down on a reused run.

**`ci:full` forces the whole graph.** A pull request that carries the label `ci:full` never reuses: add the label (adding it
starts a run, because `pull_request` includes the `labeled` type, and that run sees the label) and every suite runs. Removing
the label and pushing returns to the decision. A re-run of a run keeps the labels of its event, so to force the graph on a run
that already finished, add the label and let that new run go. A pull request from a fork never reuses, because no
Full run of its commit exists.

Every job of `ci.yml` has a `timeout-minutes` with its reason beside it. A concurrency group keeps one run per ref; a newer
push to a pull request supersedes the older run (a label added to it starts a run, and so also supersedes it), and a push to
`main` is never cancelled, because it is the run that fills the caches. The workflow's token is `contents: read` and nothing
wider; only `reuse`, `Build & Test` and `CI advisory` add `actions: read`.

### The full run of a bundle

A maintainer's bundle has its one full run on CI, before its pull request: after preflight, the bundle's commits are pushed
to `full-run/<bundle>` (`git push origin HEAD:full-run/<bundle>`). That push runs every job of the graph above, through
`.github/workflows/full-run.yml` (named `Full run`), which triggers on that ref pattern only and calls `ci.yml` as a reusable
workflow. GitHub names a called job's check `<calling job> / <called job>`, so the gate of a full run is
`Full run / Build & Test`. That is never the exact context the repository ruleset requires or the merge monitor waits for, so
a full run can never satisfy the merge gate: **the pull request's `Build & Test` stays the only merge gate**, and it still
covers what a full run does not, the pull request merged with `main` at its head. A commit made after the full run reruns
locally only the test files its diff reaches.

- **Why a ref of its own.** A push trigger on the pull request's branch would run the whole graph twice on every later push
  while the pull request is open, once for the push and once for the pull request. The same commits reach the pull
  request's branch afterwards.
- **A newer push supersedes the older.** The calling workflow's concurrency group is per ref, so a second push to the same
  `full-run/<bundle>` cancels the first run; a push to `main` is never cancelled. Overlapping runs of different refs queue for
  runners rather than fail.
- **A re-run is the whole run.** Use `gh run rerun <id>`, never `--failed`: the stack jobs read the test image archive,
  which is named by the run attempt and uploaded only by `prepare`, and the gate reads only its own attempt's results, so a
  partial rerun cannot go green. Pushing a SHA the ref already holds starts nothing; a rebased HEAD is pushed with `--force`.
- **The calling job has no `timeout-minutes` of its own,** because every job it calls has one.
- **Its timings are never recorded.** The recorder reads pushes to `main` from `ci.yml` only; read a full run's durations in
  its own step summary (see [Reading durations](#reading-durations)).
- **The cost is one full graph per bundle, and a pull request that reuses it pays minutes:** when the pull request's tree is
  the full run's (the normal case, with `main` already in the branch: rebase before the full run), its own `Build & Test`
  reads this run's results instead of running the suites again, so the pull request's run costs the `Full run reuse`, the
  `CHANGELOG entry` and the gate's few minutes and not a second graph. A full run's result artifacts are kept 30 days and
  the pull request reads them, so a full run older than that, or a pull request whose tree differs (`main` moved, a commit
  after the full run), runs the whole graph again, and so does one carrying `ci:full`. A full run also writes no image or sidecar cache (see
  [What is cached](#what-is-cached-and-what-is-not)), so one after a bundle that changed image layers builds them cold.
- **A pull request from a fork has none.** Only someone with push access to the repository can push a `full-run/` ref, and a
  pull request from a fork runs every suite through its own `Build & Test`. A fork may run the same workflow in its own
  Actions.

**Release lines keep their single-job workflow.** A patch is cut from a `release/X.Y.x` branch whose `ci.yml` is one job
named `Build & Test` running everything in order. Ports of tests to a release line are adapted to that shape, and a patch
keeps the full local run.

## What is cached, and what is not

Caches are writes to a shared store with a size limit, so the rule is about who may write:

- **Only a push to `main` writes the image and sidecar layer caches, and only `layer-cache` does it.** Every run reads. A pull
  request that wrote would evict the layers every other run needs, and could poison what `main` reads. The cost is stated: a
  pull request that pushes again rebuilds layers its previous run built, and so does a full run after a bundle that changed
  image layers, because its ref is not `main`. A gate derives this from the workflow: those cache writes carry the
  main-only condition.
- **The one cache a run under any ref may write is `setup-node`'s npm download cache.** On a lockfile miss it saves under the
  ref it ran for, a pull request's or a full run's, as it always did; it holds downloaded packages and no layer.
- **What is cached:** the layers of the test image, and the layers of each document sidecar in a scope of its own, in the
  GitHub Actions layer cache; and npm's download cache, keyed on the lockfile, through `setup-node`. Keys are exact, with no
  fallback key.
- **What is not, and why, each by measurement:** the database image (pulling it takes as long as restoring and loading a
  cache of it), `node_modules` (`npm ci` takes as long as unpacking the tree), and Dockerfile cache mounts (a runner is
  fresh, so a mount cache is always empty).
- **The cache credential is exposed to one step per building job** (`prepare` and `layer-cache`), pinned by commit,
  immediately before the build and after the job's last install (`layer-cache` has none), so no install script runs while it
  is exposed.
- **What may be uploaded as an artifact is a short allowlist:** the results folders and the test image archive (which
  carries the same notices as the published image), kept one day. No database image and no sidecar image is ever an
  artifact; a gate refuses it.
- `ONNXRUNTIME_NODE_INSTALL_CUDA=skip` is set for every `npm ci`, because that package's install script otherwise
  downloads GPU binaries from a GitHub release no runner here can use, and the build then depends on that download. A gate
  holds it for every install in every workflow.
- **A build refuses an install that is not the lock's, by name, before the compiler runs.** `scripts/tsc.mjs`, which every
  package's build goes through, compares each package installed under a `node_modules` folder with the version
  `package-lock.json` pins, and stops on the first difference: `installed mongodb 7.1.1, package-lock.json pins 7.8.0: run
  npm ci`. It also stops on a package the workspace being built depends on (directly or through another) that the lock
  requires and the install does not hold: `package-lock.json requires mongodb 7.8.0, which is not installed: run npm ci`.
  A checkout whose packages fell behind the lock used to fail the server build with type errors that named code and never
  the install. It leaves alone an optional entry that is not installed (a platform binary for another platform), a package
  only another workspace needs (the image installs the server and the schema only), and a build with no lock beside the
  scripts folder. The cure is always `npm ci`.

To see what a run's cache did, read the build step's log in `prepare`: the layers it restored are marked cached. To see
what a push to `main` wrote, read the `layer-cache` job's log.

## The stack's budget

The local stack is every service in `testing/docker-compose.test.yml`'s default set; a CI job starts a smaller one. Each
service has a CPU and memory ceiling, and the rule is that **the ceilings of every set one `compose up` starts must fit in
the machine**: the default set for a developer's machine, and each job's set for a runner.
`the-test-stack-leaves-the-machine-room` derives those sets, from the `up` lines of `ci.yml`, the services they name, their
`--profile` flags and the `depends_on` closure, so a job that starts more is caught without anyone editing the gate. When
it fails it prints the sum that did not fit. The same file holds the counterweight: a sidecar's test default is at least
half of production's, so a budget cut cannot leave a sidecar too small to work.

To list what a set holds: `docker compose -p ythril-test -f testing/docker-compose.test.yml config --services` (add
`--profile office` for the opt-in sidecar).

**The ceilings are for tests, not a sizing guide.** Raise one with its variable on a bigger machine, for a test that seeds
tens of thousands of records. The search process (mongot) is a JVM inside the database container; its heap is set
explicitly with `YTHRIL_TEST_MONGOT_A_HEAP` and must be raised together with the container's memory limit, because a heap
the container cannot hold stops the database cleanly mid-run and every later test is refused.

The test database frees a dropped collection within seconds only because the harness shortens MongoDB's snapshot window at
runtime (`tuneTestMongo`, called by `testing/sync/setup.js` and by every database-backed test file); a stack brought up
some other way gets it the first time a database-backed file opens the harness.

## Environment variables

Every variable the scripts and runners in `scripts/` and `testing/_init/` read is named here, and a derived gate
(`scripts-and-test-runners-document-their-env-vars`) fails when one is not. The product's own settings are in the
[integration guide](integration-guide.md); none of these is read by the server.

| Variable | Read by | Meaning |
|---|---|---|
| `YTHRIL_TEST_MONGO_HOST`, `YTHRIL_TEST_MONGO_PORT` | `testing/_shared/test-mongo-address.mjs` | Where the database-backed standalone tests find the test MongoDB (CI's Full run and `npm run test:up`; local preflight's database stage sets them for the files it reaches). Defaults are the test stack's loopback address and published port. |
| `YTHRIL_TEST_DB_SHARDS`, `YTHRIL_TEST_DB_SHARD_WIDTH` | `testing/_init/db-shard-stack.mjs` | How many fresh MongoDBs the database third is spread over (1 is the one at `YTHRIL_TEST_MONGO_PORT`; default from the Docker VM, at most 4; up to 8) and how many files run at once on each (default 4). |
| `YTHRIL_TEST_DB_SHARDS_STARTED` | `testing/_init/db-shard-stack.mjs` | `1`: the shard MongoDBs were started outside this run (`db-shard-stack.mjs up`), so the run checks each answers, uses them and does not remove them. Needs `YTHRIL_TEST_DB_SHARDS` of 2 or more; any other value is refused. |
| `YTHRIL_TEST_DB_SHARD_INDEX` | `testing/_shared/db-shard-plan.mjs` (`dbFilesThisProcessRuns`) | With `YTHRIL_TEST_DB_SHARDS`, run exactly one shard of the database third (the files of `planDbShards(files, count)[index]`) against the MongoDB at `YTHRIL_TEST_MONGO_PORT`, starting none; CI sets it from its matrix. An index with no count, or outside 0 to the count minus one, is refused (non-zero). Only with `--only=db`. |
| `YTHRIL_TEST_DB_SHARD_PORT` | `testing/docker-compose.db-shard.yml` | The loopback port of one MongoDB started by `db-shard-stack.mjs`: a shard's own port, or 0 for an own database (Docker picks it). Set by `db-shard-stack.mjs` on every compose call, take-down included; never by hand. |
| `YTHRIL_TEST_OWN_DB_DOCKER` | `testing/standalone/an-own-database-starts-and-goes-docker.test.js` | `1` registers the test that starts two own databases of one scratch label on real containers, connects to both ports, lists them and removes each (about 6 GB of Docker memory, several minutes). Absent, the test is not registered, so no run reports it skipped. |
| `YTHRIL_TEST_RUNS_URL`, `YTHRIL_TEST_RUNS_TOKEN` | `scripts/test-times.mjs`, `scripts/trade.mjs`, `scripts/test-failure-rates.mjs` | The recorder's instance and token (trade: `--record` and `--history`; the failure-rate reader only reads). See [recording](#recording-runs-to-a-ythril-instance-optional). Stripped from every test's environment. |
| `GH_TOKEN`, `GITHUB_API_URL` | `scripts/test-times.mjs` | Read access to this repository's Actions runs, and the API base. |
| `CLIENT_TEST_OUTCOME` | `scripts/mask-client-report.mjs` | The client test command's own result (`success`, `failure`, `cancelled` or `skipped`), which CI's mask step passes and which is written into the masked report as `runnerOutcome`; the recorder reads a failed runner with no failure counted as an incomplete run. Unset: nothing is stamped. |
| `YTHRIL_TEST_WAIT_TIMING_FILE` | `testing/_shared/wait-for.mjs` | A file every wait appends one timing line to. Unset: nothing is recorded. |
| `YTHRIL_TEST_STACK_HOLDS_DIR` | `testing/_init/stack-down.mjs` | The directory of hold files (`*.json`: `label`, `expiresAt`, `containers` and/or `project`) that keep a container of the test stack through `npm run test:down` and refuse `npm run test:up` while held. Unset or empty: no holds are read and the take-down removes the whole stack. A set value that names a missing or unreadable directory ends the run. See [the stack's take-down](#running-the-suites). |
| `YTHRIL_TEST_STACK_DOWN_DOCKER` | `testing/standalone/the-test-stack-take-down-keeps-a-held-container-docker.test.js` | `1` registers the test that runs the take-down on real containers of a scratch compose project (two idle services on the pinned Mongo image, a planted hold file; about a minute and 2 GB of Docker memory). Absent, the test is not registered, so no run reports it skipped. |
| `YTHRIL_TEST_APP_CPUS`, `YTHRIL_TEST_APP_MEM`, `YTHRIL_TEST_APP_A_MEM` | `testing/docker-compose.test.yml` | CPU and memory ceilings of the Ythril instances; instance A has its own memory variable because it carries the heaviest suites. |
| `YTHRIL_TEST_MONGO_CPUS`, `YTHRIL_TEST_MONGO_MEM`, `YTHRIL_TEST_MONGO_A_MEM`, `YTHRIL_TEST_MONGO_B_MEM` | `testing/docker-compose.test.yml` | The same for the databases; `YTHRIL_TEST_MONGO_MEM` is the ceiling of the third and fourth, and the second has its own because its peak is the highest of the three. |
| `YTHRIL_TEST_MONGOT_A_HEAP` | `testing/docker-compose.test.yml` | The search process's JVM heap in the first database. Raise it with `YTHRIL_TEST_MONGO_A_MEM`. |
| `YTHRIL_TEST_MONGOT_HEAP` | `testing/docker-compose.test.yml` | The search process's JVM heap in the second, third and fourth databases. |
| `YTHRIL_TEST_DOCRENDER_CPUS`, `YTHRIL_TEST_DOCRENDER_MEM`, `YTHRIL_TEST_DOCRENDER_PIDS` | `testing/docker-compose.test.yml` | The PDF renderer sidecar's ceilings. |
| `YTHRIL_TEST_DOCOFFICE_CPUS`, `YTHRIL_TEST_DOCOFFICE_MEM`, `YTHRIL_TEST_DOCOFFICE_PIDS` | `testing/docker-compose.test.yml` | The LibreOffice sidecar's ceilings. |
| `BENCH_REPEATS` | `scripts/bench-link-readers.mjs` | How many times the link-reader benchmark repeats. |
| `TODO_CHECK_DIR` | `scripts/todo-consistency.mjs` | Points the tracker consistency check at another folder. Its own tests use it. |

`CI`, `GITHUB_ACTIONS` and `GITHUB_STEP_SUMMARY` are the runner's, not settings: either of the first two (unless set to
`''`, `false` or `0`) makes absent inputs failures and stops the recorder, and the step summary is where the advisory job writes. The
`YTHRIL_TIMING_` variables are set by the flag helper for the reporter it attaches and are not for you to set.
