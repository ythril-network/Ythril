# Ythril Sync Integration Tests

These tests drive several Ythril instances against each other: network types, governance and voting, conflict handling,
file and record sync, forgery rejection. Every `*.test.js` directly in this folder is part of the suite; each file's
header comment says what it proves. This README does not list them, because a list written by hand is wrong the day a
file is added: `git ls-files 'testing/sync/*.test.js'` is the list, and `docs/testing-guide.md` says how a test file reaches
CI.

## Prerequisites

1. Build and start the test stack:
   ```
   docker compose -p ythril-test -f testing/docker-compose.test.yml up --build -d
   ```
   Wait until the containers are healthy (`docker compose -p ythril-test -f testing/docker-compose.test.yml ps` lists
   them; the first run takes longer). `npm run test:up` does this, then step 3.

2. For repeated local runs, start without rebuild to avoid unnecessary disk growth:
   ```
   docker compose -p ythril-test -f testing/docker-compose.test.yml up -d
   ```

3. Run setup on each instance (one-time, creates configs in `testing/sync/configs/`):
   ```
   node testing/sync/setup.js
   ```
   This will:
   - Complete the first-run setup on each instance
   - Create a PAT on each instance
   - Create a `general` space on each
   - Write the peerTokens into each instance's secrets.json

   Name instances to set up only those (`node testing/sync/setup.js a b`); CI does that for the instances a job starts.

4. Run the sync integration tests:
   ```
   npm run test:sync
   ```
   or one file:
   ```
   node --test testing/sync/<file>.test.js
   ```
   `npm run test:sync` selects the tracked test files in this folder, one at a time (they share one live stack, and run
   together they report false failures), and records their timings in `test-results/`.

5. Mandatory cleanup after heavy or repeated runs:
   ```
   npm run test:down
   docker builder prune --reserved-space 3g --force
   docker image prune -f
   docker volume prune -f
   ```
   Run `npm run test:down`, not `docker compose ... down -v` on the test file: the script leaves a container another session holds,
   and the raw command removes it with its data (`docs/testing-guide.md`, "Running the suites"). `npm run test:down:clean` is the script
   followed by the three prunes.

## The previous-release stack

A file named `a-previous-release-*.test.js` runs this build against the release before it, and only on that stack: B runs
the previous release's published image and a relay stands in front of each instance. The `sync` suite leaves these files
out (`testing/_init/run-suite.mjs`, suite `previous`); on any other stack they find their input absent, a skip locally and a
failure on CI.

```bash
npm run test:sync:previous
```

This takes the shared stack down, picks the image (`testing/sync/_previous-release-image.mjs`: the newest stable tag below the
next minor of the line HEAD is on, `ghcr.io/ythril-network/ythril:<version>`; `YTHRIL_PREVIOUS_IMAGE` overrides it), pulls it
when it is not here and tags it `ythril-previous:latest`, starts A, B and the two relays with `testing/docker-compose.previous.yml` over the test file, sets up A
and B, and runs the suite. Every member's address for the other is the other's relay (`ythril-wire-a`, `ythril-wire-b`), so every
push and pull crosses one, and each relay keeps every body under `/api/sync/` for the test to read (`_wire-relay.mjs`).

Memory: the base file's ceilings for A, B and their Mongos (2.5, 3, 2 and 1.6 GB) plus 128 MB per relay, about 9.4 GB. On a
machine that books Docker memory, book it as two holds over the `ythril-test` project (8 GB and 2 GB), and 3 GB for a runner
that runs the test file. `npm run test:down` takes it down; `npm run test:up` starts the plain stack again.

## QA policy for high-volume tests

- High-volume tests are intentionally retained for regression and scalability coverage.
- Every high-volume test must either:
  - run in a disposable test space that is deleted in `after()`; or
  - wipe created data in teardown with explicit API cleanup.
- Shared long-lived spaces (such as `general`) should not be used for bulk seeding tests unless teardown is guaranteed in the same file.

## Full suite runner behavior

- `npm run test:all` now performs mandatory post-run cleanup (`test:down:clean`) even when tests fail.
- Use `npm run test:all:keep` only when you explicitly need the environment left running for debugging.

## Instances

The instances are the `ythril-<letter>` services of `testing/docker-compose.test.yml`; each publishes its own port there
(`ports:` of the service), and `testing/sync/configs/<letter>/` holds what `setup.js` wrote for it. The topology a test
needs (closed network, braintree, democratic) is built by the test itself through the API.

## Directory layout

- `setup.js` — first-run setup helper; creates `configs/`
- `helpers.js` — shared fetch and wait helpers
- `*.test.js` — the suite, one scenario family per file
- `configs/<letter>/` — populated by `setup.js`, not tracked
