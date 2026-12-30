/**
 * Every door answers a store failure alike: `503`, `Retry-After`, `retryable: true`, one message of ours in one
 * spelling, and none of the driver's text — REST reads and writes, the REST tool door, and MCP (bundle-30 I12, from
 * verify-drive-2 findings 2, 3 and 5).
 *
 * ## The findings this gate is written from
 *
 * With the store paused, the doors disagreed: `/api/brain/recall`, `/api/brain/similar` and every `/api/<tool>` answered
 * 503 without `Retry-After`; `POST /api/brain/spaces/:s/entities` answered `500 Internal server error` (which is what
 * the UI's create form showed an operator for a retryable condition); `GET /api/conflicts` answered `500 Internal
 * error`; and the same failure read "Error: A store-side…" on one door and "A store-side…" on the next. Each door was
 * written by hand, and a gate built on the one shared helper's CALL SITES could only see the doors that already
 * called it.
 *
 * "One spelling" is the SENTENCE. A tool's text (MCP, and the `error` of `POST /api/<tool>`) is `Error: ` before it, as every
 * error of a tool is (`mcp/tool-error-text.ts`, Q-339: the store failure was the one kind that lacked it); every other door
 * answers the sentence alone. Each door is held to its own grammar, and the sentences are compared with the prefix taken off.
 *
 * ## The doors are read from the mounts, never from the sender
 *
 * Every route the server mounts (`_routes.mjs`, the mount graph), with `/api/:tool` expanded over every tool, plus every
 * tool through `callTool` as MCP reaches it — and each boolean query flag a route reads, as a door of its own
 * (`flagsOf`): a sync trigger answers `triggered` before its cycle touches the store unless asked to `wait`. Each is called with the store failing BELOW the server — the driver's
 * own `Server.command`, the one function every operation the driver sends goes through, throws the error the drive
 * saw (a real `PoolClearedError`, built by the driver's own constructor). Nothing here names a server module's
 * catch, so a door added next month is asked the day it is mounted.
 *
 * ## Which doors are held to it
 *
 * A door is asked about the store only if its request REACHED the store: the fault counts the operations it fails
 * per request id, and a door that refused the request before that (a validation `400`, a rights `403`) said nothing
 * about a store failure either way. The set that reached it is floored, so a fault that stopped firing — or a body
 * that stopped getting past validation — cannot leave a short list that passes. Every door, reached or not, is held
 * to carrying none of the driver's text.
 *
 * ## An event stream is judged on a bounded look
 *
 * A door that answers `text/event-stream` never ends its answer, so the gate reads what it sent for a short look and closes it
 * (`lookAtStream`): status, content type and first bytes are then judged like any door's body (the driver's text, and the shared
 * 503 rule when the stream's request reached the failing store). Waiting for the abort instead cost a whole per-door deadline per
 * stream per fault and judged the stream on nothing.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-store-failure-answers-alike-on-every-door-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { driverTextIn } from './_driver-text.mjs';
import { openPushDoor } from './_push-door.mjs';
import { mountedRoutesWithSource } from './_routes.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
import { settleWithin } from './_write-faults.mjs';
import { answerOfFailedFetch } from './_failed-fetch-answer.mjs';

const skip = await mongoSkipReason();
// Five faults run over every door in ONE process: ~376 requests each, from one credential. The instance's limiter
// answers 429 to a door past its quota, before the store is reached, and the later faults were judged on the doors the
// earlier ones had left quota for (bundle-53 G1: 58, then 6 of ~100 reached). A limiter is not what this gate asks about.
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT', 'SKIP_SYNC_RATE_LIMIT']) process.env[k] = 'true';
process.env['YTHRIL_RATE_LIMIT_PER_MINUTE'] ??= '1000000';

const S = 'storedown';
const UUID = 'cccccccc-0000-4000-8000-0000000000d1';
const UUID2 = 'cccccccc-0000-4000-8000-0000000000d2';
const HOST = 'mongo-a.internal:27017';
const ADDRESS = '172.16.0.9';
/** How many doors must reach the failing store for the run to conclude anything. Raise it; never lower it. */
const REACHED_FLOOR = 60;
const PER_DOOR_MS = 20_000;
/**
 * How long an event stream is read before the look ends. A stream door writes its open comment in the tick it answers, so its first
 * bytes are on the wire when the headers are; the look is only the time a loaded runner needs to deliver them.
 */
const STREAM_LOOK_MS = 1000;
/**
 * How many event-stream doors the mounts must hold and the look must have read, per fault. A stream judged on nothing was the slip this
 * floor closes: a door that stopped answering as a stream (or a content-type check that stopped matching) would leave no stream to judge.
 * Raise it; never lower it.
 */
const STREAM_DOORS_FLOOR = 2;

// The driver the SERVER loads, so the patched class is the one its operations go through.
const requireFromServer = createRequire(path.resolve('server/package.json'));
const driverLib = path.dirname(requireFromServer.resolve('mongodb'));
const { Server } = requireFromServer(path.join(driverLib, 'sdam', 'server.js'));
const { Topology } = requireFromServer(path.join(driverLib, 'sdam', 'topology.js'));
const { BulkOperationBase } = requireFromServer(path.join(driverLib, 'bulk', 'common.js'));
const { PoolClearedError, PoolClosedError, WaitQueueTimeoutError } = requireFromServer(path.join(driverLib, 'cmap', 'errors.js'));
const { MongoNetworkTimeoutError, MongoServerSelectionError, MongoWriteConcernError } = requireFromServer('mongodb');

/**
 * The two ways the store is gone, each raised where the driver raises it, and each run over every door.
 *
 * **One fault was not enough (bundle-30 I14, verify-drive-4 D1).** A pool cleared under a command is a
 * `MongoNetworkError` carrying the driver's `PoolRequestedRetry` label. When a BULK write (`insertMany`, `bulkWrite`)
 * meets it, the driver wraps it in a `MongoBulkWriteError` that keeps the label — so the wrapper was recognised, and
 * the gate passed. With the store paused, the driver instead fails to SELECT a server: a `MongoServerSelectionError`
 * with no label, wrapped the same way into an error carrying neither class nor label, which every door answered `400`
 * with the store's address. So both faults run, and the second must reach a bulk write on enough doors (floored
 * below) for its run to say anything about one.
 */
const FAULTS = [
  { id: 'pool-cleared', what: 'a pooled connection cleared under a command', answers: 'retry' },
  { id: 'no-server', what: 'no server can be selected — the paused store, which a bulk write wraps without a label', answers: 'retry' },
  // bundle-53 G1 (Q-330): the pool's own two errors are `MongoDriverError`s, not network errors — answered 500, "an
  // internal fault", for an exhausted or a closed pool, which is the store not answering.
  { id: 'wait-queue-timeout', what: 'a connection could not be checked out of the pool in time', answers: 'retry' },
  { id: 'pool-closed', what: 'a connection was asked of a closed pool', answers: 'retry' },
  // bundle-53 G1 (Q-343): a write concern that can never be met is a misconfiguration, so it is a 500 that says so and
  // says not to retry — answered 503 it was retried for ever. Raised on WRITES only (a read cannot raise one), so
  // fewer doors reach it; the floor is its own.
  { id: 'unsatisfiable-write-concern', what: 'a write whose write concern the deployment can never meet', answers: 'misconfigured', floor: 15 },
];
/** The commands a write sends: the unsatisfiable-write-concern fault is raised on these and on no read. */
const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'findAndModify']);
/** The driver's text, as each fault's error carries it: the one string the log must hold once and no answer may. */
const MARKER = `${ADDRESS}:27017 timed out`;
/** What each command fault throws, built by the driver's own constructors; the marker is in the message the way an address is. */
const COMMAND_FAULTS = {
  'pool-cleared': () => new PoolClearedError({
    address: HOST,
    serverError: new MongoNetworkTimeoutError(`connection <monitor> to ${MARKER}`),
  }),
  'wait-queue-timeout': () => new WaitQueueTimeoutError(`Timed out while checking out a connection from connection pool (${MARKER}; ${HOST})`, HOST),
  'pool-closed': () => {
    const e = new PoolClosedError({ address: HOST });
    e.message = `Attempted to check out a connection from closed connection pool (${MARKER}; ${HOST})`;
    return e;
  },
  'unsatisfiable-write-concern': () => new MongoWriteConcernError({
    writeConcernError: { code: 100, codeName: 'UnsatisfiableWriteConcern', errmsg: `Not enough data-bearing nodes (${MARKER}; ${HOST})` },
  }),
};
/**
 * How many doors must meet a failed BULK write under the selection fault, or that run proves nothing about one. Most
 * doors read before they write, and a failed read is not wrapped; the file deletes reach the tombstone `insertMany`
 * first once a probe has left a file at their path. Raise it; never lower it.
 */
const BULK_REACHED_FLOOR = 2;

/** A body that gets past the commonest validation, so a write door reaches the store rather than a 400. */
const BODY = {
  space: S, spaceId: S, name: 'Store Down Probe', type: 'concept', fact: 'a fact written while the store is down',
  title: 'Store down', label: 'relates', from: UUID, to: UUID2, query: 'lighthouse', id: UUID, ids: [UUID],
  entryId: UUID, path: 'probe.txt', content: 'probe', tags: [], properties: {}, description: 'probe',
  startsAt: '2026-01-01T00:00:00.000Z', status: 'upcoming', filter: {}, collection: 'entities', topK: 5,
};

/** A path's parameters filled: the space, a record id, or a placeholder. */
function fill(routePath) {
  return routePath.replace(/:(\w+)/g, (_, p) => {
    if (/^space(Id)?$/i.test(p)) return S;
    if (/id$/i.test(p)) return UUID;
    return 'probe';
  });
}

/**
 * The boolean query flags a route reads (`req.query['wait'] === 'true'`), from the route's own source. A door whose
 * store work sits behind a flag answers before it reaches the store unless the probe sets the flag — `POST
 * /api/networks/:id/sync` answers `triggered` and runs the cycle after the answer, so only `?wait=true` reaches the
 * catch that answers the cycle's failure (bundle-30 I13: that catch answered the driver's text, and no probe sent
 * `wait`). Derived, so a flag added to a route next month is probed the day it is read.
 */
function flagsOf(source) {
  // Two spellings: compared inline, or handed to `resolveSyncWait`, which parses the sync triggers' `wait` for both doors
  // since Q-468 (the inline comparison moved there, and with it the only thing this read).
  const inline = /req\.query(?:\['(\w+)'\]|\.(\w+))\s*===\s*'(?:true|1)'/g;
  const resolved = /resolveSyncWait\(\s*req\.query(?:\['(\w+)'\]|\.(\w+))/g;
  return [...new Set([...source.matchAll(inline), ...source.matchAll(resolved)].map(m => m[1] ?? m[2]))];
}

/**
 * The network the flag variants find. Its id is the probe's `:id` (`fill`), so a network door whose work is behind a
 * flag reaches it instead of a `404 Network not found`; one member, so a sync cycle has a member to run. Present only
 * while the variants are asked, so it changes the reach of no other door.
 */
const NETWORK = {
  id: UUID, label: 'Store down network', type: 'pubsub', spaces: [S], pendingRounds: [], votingDeadlineHours: 24,
  createdAt: '2026-01-01T00:00:00.000Z',
  members: [{ instanceId: UUID, label: 'Store down peer', url: 'http://127.0.0.1:9', tokenHash: 'x', direction: 'both' }],
};

/** Arguments a tool's own schema admits: every required property, given a value of its type. */
function argsFor(schema) {
  const valueOf = (key, s = {}) => {
    const branch = s.anyOf?.[0] ?? s.oneOf?.[0];
    if (branch) return valueOf(key, branch);
    if (key === 'space') return S;
    if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
    const type = Array.isArray(s.type) ? s.type[0] : s.type;
    if (type === 'string') {
      if (s.format === 'date-time' || /At$/.test(key)) return '2026-01-01T00:00:00.000Z';
      if (s.format === 'uuid' || /(^id$|Id$|^from$|^to$)/.test(key)) return key === 'to' ? UUID2 : UUID;
      return BODY[key] && typeof BODY[key] === 'string' ? BODY[key] : 'probe';
    }
    if (type === 'number' || type === 'integer') return s.minimum ?? 1;
    if (type === 'boolean') return false;
    if (type === 'array') return s.minItems ? [valueOf(key, s.items ?? {})] : [];
    if (type === 'object') return Object.fromEntries((s.required ?? []).map(k => [k, valueOf(k, s.properties?.[k])]));
    return 'probe';
  };
  const out = { space: S };
  for (const k of schema.required ?? []) out[k] = valueOf(k, schema.properties?.[k]);
  return out;
}

let door, base, adminKey, callTool, ADMIN, server, TOOLS, schemaOf, log, getConfig, mutateConfig, getSecrets, saveSecrets, readFileDeletionClock;

/**
 * Undo what a door left that would close the doors after it, so each is asked about the store and not about its neighbour:
 *
 * - a space act a door started and the failing store stopped is OWED, and an owed act closes its space to every writer until it is
 *   retried (bundle-106);
 * - `POST /api/mfa/setup` switches MFA on (no code is asked while it is off), and every admin door after it answered `403 MFA_REQUIRED`
 *   to the probe's code-less token without reaching the store. That hid the space export's no-answer from this gate on 6c64a7112, where
 *   the export was probed after the setup door in every case (bundle-40, Q-267).
 */
function undoNeighbours() {
  if (getConfig().pendingSpaceActs || getConfig().pendingSpaceOp) mutateConfig(cfg => { delete cfg.pendingSpaceActs; delete cfg.pendingSpaceOp; });
  const secrets = getSecrets();
  if (secrets.totpSecret || secrets.totpLastStep !== undefined) {
    const { totpSecret: _s, totpLastStep: _l, ...rest } = secrets;
    saveSecrets(rest);
  }
}

/**
 * Operations the fault failed BEFORE the request was answered, per request id — so a door is judged only on what it
 * reached. A failure after the answer (the audit row a finished request writes) cannot change what the caller read.
 */
const failedByRequest = new Map();
/** Request ids whose status line has been written: the answer is decided from that moment. */
const answered = new Set();
/** Every log line while the doors run, and how many there were when each request was answered. */
const lines = [];
const linesAtAnswer = new Map();
const markAnswered = (id) => {
  if (answered.has(id)) return;
  answered.add(id);
  linesAtAnswer.set(id, lines.length);
};
let failing = false;
/** Which of {@link FAULTS} is failing the store while `failing` is set. */
let fault = FAULTS[0].id;
/** Request ids whose answer came after a bulk write the driver wrapped a failure of — the D1 shape. */
const bulkWrapped = new Set();
const realCommand = Server.prototype.command;
const realSelectServer = Topology.prototype.selectServer;
const realBulkExecute = BulkOperationBase.prototype.execute;
const realWriteHead = http.ServerResponse.prototype.writeHead;
const countFailure = () => {
  const id = log.currentRequestId() ?? '(none)';
  if (!answered.has(id)) failedByRequest.set(id, (failedByRequest.get(id) ?? 0) + 1);
};

/**
 * Doors excused from the leak check, each for a reason that is the door's own: the log viewer serves the operator's
 * log, which is where the driver's text is SUPPOSED to go.
 */
const SERVES_THE_LOG = new Set(['GET /api/about/logs', 'GET /api/about/logs/stream']);

/**
 * Doors the WRITE-ONLY fault (`unsatisfiable-write-concern`) is not judged on, each for a reason that is the door's own.
 * The retry faults fail reads too, so every door's first store call fails and the door answers it; a write-only fault
 * reaches the writes that sit behind a door's reads, and a door may answer AROUND one. That is not a classification
 * question, which is all this fault asks.
 */
const ANSWERS_AROUND_A_FAILED_WRITE = new Map([
  ['POST /api/update_file_meta', 'the one write that failed is the embed job queued behind the update, which is best-effort by design; the metadata update itself changed nothing'],
  // The same call on the MCP door: the probe names no field to change, so the update writes nothing and the one failed write is the queued embed job.
  // The excuse holds only while a call that changes a field still refuses: each of the two is asked that once below (`CHANGING_DOORS`).
  ['MCP update_file_meta', 'the one write that failed is the embed job queued behind the update, which is best-effort by design; the metadata update itself changed nothing'],
  // Asked since MFA is switched off before every door (bundle-40): the setup door before it had closed it with `403 MFA_REQUIRED`.
  ['POST /api/admin/reload-config', 'the writes that failed are the stale-spaceId self-heal of the built-in space\'s init (`repairStaleSpaceIds`), best-effort and idempotent by design: it is logged and runs again on the next boot, reload or rename'],
]);

/**
 * Of the doors above, the two excused because the probe's call changes nothing (`update_file_meta`, which the probe asks with a path alone). The excuse
 * holds only while the same door, asked to change a field, refuses with the shared sentence: each is asked that once, with a description to write.
 */
const CHANGING_DOORS = new Set(['POST /api/update_file_meta', 'MCP update_file_meta']);

/**
 * Doors whose answer REPORTS the store's state rather than failing on it — held to the leak check, not to the 503.
 * Each reason is the door's own contract; a door added here without one is the defect this gate exists to find.
 */
const REPORTS_THE_STORE = new Map([
  ['GET /metrics', 'a scrape answers what its collectors could gather — partial beats nothing (the budget in metrics/registry.ts)'],
  ['GET /api/admin/pipeline-status', 'a status report: a failing store is one of the conditions it reports, in its body'],
  ['GET /ready', 'a readiness probe: its 503 and `{ready: false, checks}` ARE its contract with the orchestrator'],
  // A waited sync cycle answers what each member's run came to: a member whose run failed on the store is counted in
  // `errors` (the per-member catch in `sync/engine.ts`), and the cycle itself completed. Its own failure path —
  // `sync/trigger.ts`'s catch — answers through `sendCaughtFailure` like every route catch.
  ['POST /api/networks/:id/sync?wait=true', 'a waited sync trigger reports the cycle: a member that failed on the store is counted in `errors`'],
  ['POST /api/networks/peers/:peerId/sync?wait=true', 'a waited peer sync reports the cycle: a member that failed on the store is counted in `errors`'],
  // The listing is the Brain overview's load; `counts` is an optional extra per space, so a space whose count failed is listed without one
  // and named in `countsIncomplete` (bundle-38, Q-332) rather than failing the whole listing. `REPORTS_ITS_FAILURE` below holds it to saying so.
  ['GET /api/spaces?counts=true', 'the space listing with optional counts: a space whose count failed is listed without them and named in `countsIncomplete`'],
  // Asked since the probes find a stored file (bundle-30 I14): an empty directory never reached the store.
  // The listing REPORTS the failure: it answers 200 with the entries and names the metadata read that failed in `metadataIncomplete`
  // (a closed vocabulary of reasons, never the driver's text), as `usageIncomplete` does for a space's usage (bundle-70, Q-341).
  // `REPORTS_ITS_FAILURE` below holds it to saying so; before, it swallowed the failure and listed the files bare.
  ['GET /api/files/:spaceId', 'the Files listing is read from disk and reports the metadata read that failed: `metadataIncomplete` names it (a closed vocabulary of reasons) beside the entries, which are listed without that metadata (`enrichEntries`)'],
]);

/**
 * What a door in {@link REPORTS_THE_STORE} must say when the store failed under it, judged on its answer: a door excused from the 503
 * because it reports is held to the report. Each check returns what is wrong with the answer, or `null`. A door whose reason says it
 * reports and whose check is missing here is the same slip as a door that answers around the store with no reason.
 */
const REPORTS_ITS_FAILURE = new Map([
  ['GET /api/spaces?counts=true', (a) => {
    let body; try { body = JSON.parse(a.raw); } catch { return `not JSON: ${a.raw.slice(0, 80)}`; }
    if (a.status !== 200) return `status ${a.status}, not the listing`;
    const failed = body?.countsIncomplete;
    if (!Array.isArray(failed) || failed.length === 0) return `the listing answered 200 and does not say its counts failed (countsIncomplete ${JSON.stringify(failed)})`;
    const listed = new Set((body.spaces ?? []).map(s => s.id));
    const notListed = failed.filter(id => !listed.has(id));
    if (notListed.length) return `countsIncomplete names spaces the listing does not hold: ${JSON.stringify(notListed)}`;
    const counted = (body.spaces ?? []).filter(s => failed.includes(s.id) && Object.hasOwn(s, 'counts')).map(s => s.id);
    return counted.length ? `spaces named in countsIncomplete carry counts: ${JSON.stringify(counted)}` : null;
  }],
  ['GET /api/files/:spaceId', (a) => {
    let body; try { body = JSON.parse(a.raw); } catch { return `not JSON: ${a.raw.slice(0, 80)}`; }
    if (a.status !== 200) return `status ${a.status}, not the listing`;
    const reasons = body?.metadataIncomplete;
    if (!Array.isArray(reasons) || reasons.length === 0) return `the listing answered 200 and does not say its metadata read failed (metadataIncomplete ${JSON.stringify(reasons)})`;
    const outside = reasons.filter(r => typeof r !== 'string' || !/^[a-z]+(?:[-_][a-z]+)*$/.test(r));
    return outside.length ? `reasons outside the closed vocabulary: ${JSON.stringify(outside)}` : null;
  }],
]);

describe('a store failure answers alike on every door', { skip }, () => {
  before(async () => {
    door = await openPushDoor({ suite: 'storedown', spaces: [{ id: S, label: S, folders: [], meta: { suppressEmbeddings: true } }] });
    ({ callTool } = await import('../../server/dist/mcp/call-tool.js'));
    ({ getConfig, mutateConfig, getSecrets, saveSecrets } = await import('../../server/dist/config/loader.js'));
    log = await import('../../server/dist/util/log.js');
    const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
    ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
    const tokens = await import('../../server/dist/auth/tokens.js');
    adminKey = (await tokens.createToken({ name: 'admin', admin: true })).plaintext;
    const tools = await import('../../server/dist/mcp/tools/index.js');
    TOOLS = [...tools.TOOLS_BY_NAME.keys()];
    const { toolSchemasFor, materialisedSchema } = await import('../../server/dist/mcp/tool-schema.js');
    const schemas = toolSchemasFor([S]);
    schemaOf = name => materialisedSchema(tools.TOOLS_BY_NAME.get(name), schemas, [S, 'other']);
    ({ readFileDeletionClock } = await import('../../server/dist/files/tombstones.js'));
    server = await listenApp();
    base = server.url;

    http.ServerResponse.prototype.writeHead = function answeredHere(...args) {
      const id = log.currentRequestId();
      if (id) markAnswered(id);
      return realWriteHead.apply(this, args);
    };
    Server.prototype.command = async function storeDown(...args) {
      const make = COMMAND_FAULTS[fault];
      if (!failing || !make) return realCommand.apply(this, args);
      // A write concern can only fail a write: a read is never answered with one, so it goes through.
      if (fault === 'unsatisfiable-write-concern' && !WRITE_COMMANDS.has(args[0]?.commandName)) return realCommand.apply(this, args);
      countFailure();
      throw make();
    };
    // Raised where the driver raises it, with the topology's own description as its reason, as `selectServer` does.
    Topology.prototype.selectServer = async function noServer(...args) {
      if (!failing || fault !== 'no-server') return realSelectServer.apply(this, args);
      // A real selection fails when its timeout runs out, never in the same tick it was asked: thrown synchronously,
      // the audit row a finished tool call starts (and does not wait for) was counted against a request already
      // answered, as if its failure had been that request's.
      await new Promise(r => setImmediate(r));
      countFailure();
      throw new MongoServerSelectionError(`connection <monitor> to ${ADDRESS}:27017 timed out`, this.description);
    };
    // Observes, changes nothing: which requests met a bulk write the driver wrapped a failure of.
    BulkOperationBase.prototype.execute = async function observed(...args) {
      try { return await realBulkExecute.apply(this, args); } catch (err) {
        if (failing && err?.name === 'MongoBulkWriteError' && err.errorResponse instanceof Error) {
          bulkWrapped.add(log.currentRequestId() ?? '(none)');
        }
        throw err;
      }
    };
  });
  after(async () => {
    Server.prototype.command = realCommand;
    Topology.prototype.selectServer = realSelectServer;
    BulkOperationBase.prototype.execute = realBulkExecute;
    http.ServerResponse.prototype.writeHead = realWriteHead;
    failing = false;
    await server?.close();
    await door?.close();
  });

  /**
   * The space as the first fault found it, for each fault: no files, no records. A door's reach depends on what the
   * doors before it left behind (a probe file written while the store was down is still on disk), so a second run
   * over the first one's leftovers would be asked different questions and conclude about neither.
   */
  async function freshSpace() {
    // What the last case's doors left (an owed act, MFA switched on) is not this case's subject.
    undoNeighbours();
    const files = path.join(process.env['DATA_ROOT'], 'files', S);
    fs.rmSync(files, { recursive: true, force: true });
    fs.mkdirSync(files, { recursive: true });
    for (const { name } of await door.mongo.getDb().listCollections({}, { nameOnly: true }).toArray()) {
      if (name.startsWith(`${S}_`)) await door.mongo.getDb().collection(name).deleteMany({});
    }
    await plantProbe();
  }

  /**
   * A stored file at the probes' path, so a file delete's first store write is its tombstone — a BULK write — and
   * every file door is asked about a file that exists rather than refused for one that does not.
   */
  async function plantProbe() {
    const files = path.join(process.env['DATA_ROOT'], 'files', S);
    fs.mkdirSync(files, { recursive: true });
    fs.writeFileSync(path.join(files, BODY.path), 'probe');
    await door.mongo.col(`${S}_files`).replaceOne({ _id: BODY.path }, { _id: BODY.path, spaceId: S, path: BODY.path, sizeBytes: 5, tags: [],
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }, { upsert: true });
  }

  /**
   * What a door that came before took from the probes' path, put back — so every door is asked about the same file whatever an earlier
   * door left (Q-978). The rename door moved the space's collections and files directory to another name before it was made to move
   * them back, and every file door after it then met a space with no file: the run's doors differed by how far a refused rename got.
   * Asked of the store with the fault lifted (this is the setup, not a door), and only when something is missing.
   *
   * The clock of the space's file deletions is asked for as well: a process reads it before its first deletion, and again after a reload of
   * `config.json`, which is one of the doors. Unread, that READ is what a file delete would meet, and none would reach the bulk write of its
   * tombstone (`BULK_REACHED_FLOOR`).
   */
  async function restoreProbe() {
    const was = failing;
    failing = false;
    try {
      await readFileDeletionClock(S);
      const present = fs.existsSync(path.join(process.env['DATA_ROOT'], 'files', S, BODY.path))
        && await door.mongo.col(`${S}_files`).findOne({ _id: BODY.path });
      if (!present) await plantProbe();
    } finally { failing = was; }
  }

  /** Every door: REST from the mounts (the tool door per tool), then MCP per tool. */
  function doors() {
    const out = [];
    for (const r of mountedRoutesWithSource()) {
      if (r.path.includes(':tool')) {
        for (const t of TOOLS) out.push({ kind: 'rest', toolText: true, name: `${r.method} ${r.path.replace(':tool', t)}`, method: r.method, url: r.path.replace(':tool', t), body: argsFor(schemaOf(t)) });
        continue;
      }
      out.push({ kind: 'rest', name: `${r.method} ${r.path}`, method: r.method, url: fill(r.path), body: BODY });
      for (const flag of flagsOf(r.source)) {
        out.push({ kind: 'rest', name: `${r.method} ${r.path}?${flag}=true`, method: r.method, url: `${fill(r.path)}?${flag}=true`, body: BODY, variant: true });
      }
    }
    for (const t of TOOLS) out.push({ kind: 'mcp', toolText: true, name: `MCP ${t}`, tool: t, args: argsFor(schemaOf(t)) });
    return out;
  }

  const isEventStream = (r) => (r.headers.get('content-type') ?? '').startsWith('text/event-stream');

  /**
   * What a door that answered with an event stream sent, read for at most {@link STREAM_LOOK_MS} and then closed from our side.
   * A stream never ends, so waiting for it is waiting out the abort and judging the door on nothing: every stream door cost a whole
   * {@link PER_DOOR_MS} per fault and its answer was thrown away. The look keeps the status, the content type and the first bytes
   * (the open comment, and any event the door wrote at once), which is everything a stream can say about a store failure before
   * a change happens; the same checks as every other door then read them (`driverTextIn`, and the shared 503 rule when the
   * door reached the failing store). Closing the stream also ends the door's subscription, as the abort did.
   *
   * Whether the stream ended inside the look is NOT recorded: the rule this file states is the answer a door gives to the request that
   * reached the failing store, and a stream that reached it is already held to the 503 above (its 200 fails). A stream the failure
   * never touched ends or stays open for its own reasons, which are not a store failure's answer, and a close after the headers has
   * no shared answer to judge it by.
   */
  async function lookAtStream(r) {
    let raw = '';
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    const reading = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        raw += decoder.decode(value, { stream: true });
      }
    })();
    const look = await settleWithin(reading, STREAM_LOOK_MS);
    await reader.cancel().catch(() => {});
    await look.rest;
    return { requestId: r.headers.get('x-request-id'), status: r.status, retryAfter: r.headers.get('retry-after'),
      retryable: undefined, code: undefined, codeName: undefined, error: null, raw,
      streaming: true, contentType: r.headers.get('content-type') };
  }

  async function ask(d) {
    if (d.kind === 'mcp') {
      // An MCP request is one id for the whole call, as the HTTP middleware gives one; the fault reads it.
      const requestId = `mcp-${d.tool}-${Math.random().toString(36).slice(2)}`;
      const out = await log.runWithRequestId(requestId, () => callTool({ name: d.tool, args: d.args,
        caller: { rights: ADMIN, ip: '127.0.0.1', authMethod: 'pat', oidcSubject: null, transport: 'mcp', tokenId: 't', tokenLabel: 't' } }));
      markAnswered(requestId);
      const text = (out.result.content ?? []).map(c => c.text ?? '').join('\n');
      const sc = out.result.structuredContent ?? {};
      return { requestId, status: out.result.isError ? out.status : 200, retryAfter: null,
        retryable: sc.retryable, code: sc.code, codeName: sc.codeName, error: text, raw: `${text}\n${JSON.stringify(sc)}` };
    }
    const sep = d.url.includes('?') ? '&' : '?';
    const url = `${base}${d.url}${d.url.startsWith('/api/sync') ? `${sep}spaceId=${S}` : ''}`;
    const init = { method: d.method, headers: { Authorization: `Bearer ${adminKey}` }, signal: AbortSignal.timeout(PER_DOOR_MS) };
    if (!['GET', 'DELETE'].includes(d.method)) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(d.body);
    }
    let r, raw;
    try {
      r = await fetch(url, init);
      // An event stream has no end to wait for: it is judged on what it sent in a bounded look, never on its abort.
      if (isEventStream(r)) return await lookAtStream(r);
      raw = await r.text();
    } catch (err) {
      return answerOfFailedFetch(err, { status: r?.status ?? 0 });
    }
    let body; try { body = JSON.parse(raw); } catch { body = null; }
    const retryable = body?.retryable ?? body?.data?.retryable;
    return { requestId: r.headers.get('x-request-id'), status: r.status, retryAfter: r.headers.get('retry-after'),
      retryable, code: body?.code ?? body?.data?.code, codeName: body?.codeName ?? body?.data?.codeName,
      error: typeof body?.error === 'string' ? body.error : null, raw };
  }

  for (const { id: faultId, what, answers, floor = REACHED_FLOOR } of FAULTS) it(`every door that reached the failing store answers ${answers === 'retry' ? '503, Retry-After, retryable' : '500, not retryable, with the code'}, one message, no driver text — ${what}`, { timeout: 30 * 60_000 }, async (t) => {
    fault = faultId;
    const { UNSATISFIABLE_WRITE_CONCERN_MESSAGE } = await import('../../server/dist/brain/store-failure.js');
    await freshSpace();
    const all = doors();
    // The derivation's floor: the sync trigger's `wait` is the flag this case was written from.
    assert.ok(all.some(d => d.variant && d.name === 'POST /api/networks/:id/sync?wait=true'),
      `no flag variant of the network sync trigger was derived — flagsOf no longer reads the routes: ${all.filter(d => d.variant).map(d => d.name)}`);
    const stop = log.subscribeLogLines(l => lines.push(l));
    const saved = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = () => {};
    const results = [];
    const changing = [];
    try {
      const networks = getConfig().networks;
      failing = true;
      // The exemption of `CHANGING_DOORS` is right only while a call that CHANGES something refuses: the probe names no field, so its update writes nothing.
      if (answers === 'misconfigured') {
        for (const d of all.filter(x => CHANGING_DOORS.has(x.name))) {
          undoNeighbours();
          const change = d.kind === 'mcp' ? { ...d, args: { ...d.args, description: 'changed' } } : { ...d, body: { ...d.body, description: 'changed' } };
          changing.push({ d, a: await ask(change) });
        }
      }
      for (const d of all) {
        undoNeighbours();
        await restoreProbe();
        if (!d.variant) { results.push({ d, a: await ask(d) }); continue; }
        networks.push(structuredClone(NETWORK));
        try { results.push({ d, a: await ask(d) }); } finally {
          const at = networks.findIndex(n => n.id === NETWORK.id);
          if (at > -1) networks.splice(at, 1);
        }
      }
    } finally {
      failing = false;
      Object.assign(console, saved);
      stop();
    }

    const reached = results.filter(({ a }) => a.requestId && failedByRequest.has(a.requestId));
    const wrong = [];
    const messages = new Map();
    if (answers === 'misconfigured') {
      assert.equal(changing.length, CHANGING_DOORS.size, `the doors asked to change a field are ${changing.map(({ d }) => d.name)}, not ${[...CHANGING_DOORS]}`);
      for (const { d, a } of changing) {
        const said = typeof a.error === 'string' ? a.error.replace(/^Error: /, '') : a.error;
        const why = [];
        if (!failedByRequest.has(a.requestId)) why.push('no write reached the failing store, so the door was not asked');
        if (a.status !== 500) why.push(`status ${a.status}`);
        if (a.retryable !== false) why.push(`retryable ${a.retryable}`);
        if (a.code !== 100 || a.codeName !== 'UnsatisfiableWriteConcern') why.push(`code ${a.code} ${a.codeName}`);
        if (said !== UNSATISFIABLE_WRITE_CONCERN_MESSAGE) why.push(`error ${JSON.stringify(a.error)?.slice(0, 80)}`);
        if (why.length) wrong.push(`${d.name} asked to change the description: ${why.join(', ')} - ${a.raw.slice(0, 160)}`);
      }
    }
    for (const { d, a } of results) {
      if (SERVES_THE_LOG.has(d.name) || (answers === 'misconfigured' && ANSWERS_AROUND_A_FAILED_WRITE.has(d.name))) continue;
      const leak = driverTextIn(a.raw);
      // The LINE holding the match: a long body (a scrape) leaks somewhere past its first 200 characters.
      if (leak) {
        const start = a.raw.lastIndexOf('\n', leak.index) + 1;
        const end = a.raw.indexOf('\n', leak.index);
        wrong.push(`${d.name}: answered with the driver's text (${a.status}): ${a.raw.slice(start, end < 0 ? undefined : end)}`);
      }
      // A stream opened in the look is read, never waited for (`lookAtStream`); a door that gave no answer at all is the one that timed out.
      if (a.timedOut) wrong.push(`${d.name}: no answer within ${PER_DOOR_MS} ms of a store failure`);
      // Any other failed fetch is a request that got no answer for another reason: the door was not asked, which is a failure of this case too.
      if (a.connectionFailed) wrong.push(`${d.name}: the connection failed (${a.causeCode}) before the door answered, so it was never asked about the store: ${a.error}`);
      // MFA is off before every door (`undoNeighbours`): a door that asks the probe for a code was closed by its neighbour, not asked.
      if (a.status === 403 && /MFA_REQUIRED/.test(a.raw)) wrong.push(`${d.name}: answered MFA_REQUIRED, so it was never asked about the store`);
    }
    for (const { d, a } of reached) {
      if (REPORTS_THE_STORE.has(d.name) || (answers === 'misconfigured' && ANSWERS_AROUND_A_FAILED_WRITE.has(d.name))) continue;
      const why = [];
      // A TOOL's text (MCP, and `error` of `POST /api/<tool>`) is `Error: ` before the sentence, as every error of a tool is (`toolErrorText`,
      // Q-339); every other door answers the sentence alone. The spelling compared below is the sentence, so one failure stays one sentence.
      const tooled = d.toolText === true && typeof a.error === 'string' && a.error.startsWith('Error: ');
      if (d.toolText === true && !tooled) why.push(`a tool's text does not start \`Error: \`: ${JSON.stringify(a.error)?.slice(0, 80)}`);
      const sentence = tooled ? a.error.slice('Error: '.length) : a.error;
      if (answers === 'retry') {
        if (a.status !== 503) why.push(`status ${a.status}`);
        if (d.kind === 'rest' && !(Number(a.retryAfter) > 0)) why.push('no Retry-After');
        if (a.retryable !== true) why.push(`retryable ${a.retryable}`);
      } else {
        // A misconfiguration says so: 500, never retryable, no Retry-After, the code and its name, and the named message.
        if (a.status !== 500) why.push(`status ${a.status}`);
        if (d.kind === 'rest' && a.retryAfter) why.push(`Retry-After ${a.retryAfter} on an answer nobody should retry`);
        if (a.retryable !== false) why.push(`retryable ${a.retryable}`);
        if (a.code !== 100) why.push(`code ${a.code}`);
        if (a.codeName !== 'UnsatisfiableWriteConcern') why.push(`codeName ${a.codeName}`);
        if (sentence !== UNSATISFIABLE_WRITE_CONCERN_MESSAGE) why.push(`error ${JSON.stringify(a.error)?.slice(0, 80)}`);
      }
      if (typeof sentence !== 'string' || sentence.startsWith('Error:')) why.push(`error ${JSON.stringify(a.error)?.slice(0, 80)}`);
      else messages.set(sentence, [...(messages.get(sentence) ?? []), d.name]);
      // The operator's log: the driver's text once for this request's answer, not once per layer that saw it. Lines
      // after the answer belong to other operations (the audit row a finished request writes logs its own failure).
      // A misconfiguration is logged once per operation and code per window, so the same text is not repeated per door.
      const logged = lines.slice(0, linesAtAnswer.get(a.requestId) ?? lines.length)
        .filter(l => l.includes(a.requestId) && l.includes(MARKER));
      if (logged.length > 1) why.push(`driver text logged ${logged.length} times: ${logged.map(l => l.slice(0, 140)).join(' | ')}`);
      if (why.length) wrong.push(`${d.name}: ${why.join(', ')} — ${a.raw.slice(0, 160)}`);
    }
    // A door excused because it REPORTS the store reports it, for the faults that fail reads (the write-only one never reaches it).
    if (answers === 'retry') {
      for (const [name, says] of REPORTS_ITS_FAILURE) {
        const hit = reached.find(({ d }) => d.name === name);
        if (!hit) { wrong.push(`${name}: reports the store failure, and no request of it reached the failing store (the probe stopped finding a stored file)`); continue; }
        const problem = says(hit.a);
        if (problem) wrong.push(`${name}: ${problem}`);
      }
    }
    for (const name of REPORTS_ITS_FAILURE.keys()) {
      assert.ok(REPORTS_THE_STORE.has(name), `${name} is held to its report here and is not in REPORTS_THE_STORE`);
    }
    if (messages.size > 1) {
      wrong.push(`one failure, ${messages.size} spellings: ${[...messages].map(([m, ds]) => `${JSON.stringify(m)} (${ds.length} doors, e.g. ${ds[0]})`).join(' | ')}`);
    }

    // The event streams, judged on the look: each says what it answered, and whether the store was reached before it opened. A stream
    // that reached the failing store is held to the shared answer above like every door (it is in `reached`); one that did not is a
    // stream the store failure never touched, held to opening as a stream and to carrying none of the driver's text (the leak check above).
    const streams = results.filter(({ a }) => a.streaming);
    t.diagnostic(`event-stream doors read in a look of ${STREAM_LOOK_MS} ms under ${faultId}: ${streams.map(({ d, a }) => `${d.name} ${a.status} ${a.contentType} reached=${reached.some(x => x.d === d)} first bytes ${JSON.stringify(a.raw.slice(0, 60))}`).join(' | ')}`);
    assert.ok(streams.length >= STREAM_DOORS_FLOOR,
      `only ${streams.length} door(s) answered as an event stream under ${faultId}: ${streams.map(({ d }) => d.name)} - the look has nothing to judge`);
    for (const { d, a } of streams) assert.equal(a.status, 200, `${d.name} answered as an event stream with status ${a.status}`);
    const unreached = new Map();
    for (const { a } of results.filter(r => !reached.includes(r))) unreached.set(a.status, (unreached.get(a.status) ?? 0) + 1);
    t.diagnostic(`doors that did not reach the store, by status: ${JSON.stringify([...unreached])}`);
    const viaBulk = reached.filter(({ a }) => bulkWrapped.has(a.requestId));
    t.diagnostic(`${all.length} doors from the mounts and the tool registry; ${reached.length} reached the failing store before answering, ${viaBulk.length} through a failed bulk write (${viaBulk.map(({ d, a }) => `${d.name} ${a.status}`).join(', ')})`);
    assert.ok(reached.length >= floor,
      `only ${reached.length} of ${all.length} doors reached the failing store — the fault or the probe bodies stopped `
      + 'working, and a short list concludes nothing');
    if (faultId === 'no-server') {
      assert.ok(viaBulk.length >= BULK_REACHED_FLOOR,
        `only ${viaBulk.length} door(s) met a failed bulk write under ${faultId} — the run says nothing about the wrapper D1 was`);
    }
    assert.deepEqual(wrong, [], `${wrong.length} door(s) of the ${reached.length} that reached the store (of ${all.length}) answer it differently:\n  ${wrong.join('\n  ')}`);
  });
});
