/** Typed error classes for structured error handling across the codebase. */
import { peerText, NAME_QUOTED } from '@ythril-network/schema/internal';
import { StoreTimeout } from '../db/write-timeout.js';
import { SPACE_NOT_ASKED_CODE } from '../config/types-space-acts.js';

/**
 * What a door says when a record, a path or a space the caller NAMED is not there: `Fact 'abc' not found`, `File 'a.txt' not found in space
 * 's'`. The value is the caller's, so it goes through the bounded renderer INSIDE this function (`peerText` cut at `NAME_QUOTED`: escaped,
 * redacted, at most 256 characters and the count of what was cut), and no caller can leave the bound out.
 *
 * What it prevents: a not-found answer as large as the question. A 100 000-character id sent to `update_fact` came back whole in a 100 kB
 * refusal, in the answer, the audit row and every log line after it, because each site wrote the sentence with `'${id}'` itself
 * (`Q-367`). A gate (`a-not-found-answer-bounds-the-value-it-names`) refuses a not-found text that quotes a value any other way.
 *
 * An ordinary short value reads as it always did. `noun` is the kind of thing and must be a literal at the call site (the gate holds it);
 * `after` is more fixed words after `not found` (`'.'`, `' or not accessible'`), also a literal; `space` names the space the thing was looked
 * for in, bounded the same way; `colon: true` is the older `File not found: <value>` order.
 */
export function notFoundSentence(
  noun: string,
  value: unknown,
  { space, after = '', colon = false }: { space?: unknown; after?: string; colon?: boolean } = {},
): string {
  const named = peerText(value, { max: NAME_QUOTED });
  if (colon) return `${noun} not found: ${named}${after}`;
  const where = space === undefined ? '' : ` in space '${peerText(space, { max: NAME_QUOTED })}'`;
  return `${noun} '${named}' not found${where}${after}`;
}

/** Thrown when a requested resource does not exist. */
export class NotFoundError extends Error {
  override readonly name = 'NotFoundError';
  constructor(message: string) {
    super(message);
  }
}

/**
 * A record that EXISTS but cannot be compared yet because it has no vector: a `NotFoundError` that says where the record is. A search that
 * probes several spaces (a personal view's members) keeps this one over the "not found" of the members that do not hold the record.
 */
export class NotEmbeddedYetError extends NotFoundError {}

/**
 * Thrown by a tool handler that a shared module has refused with a status of its own: a `429` from the heavy-call rail, a
 * `409` from a single flight. `callTool` answers it with that status on the REST door; a refusal the handler merely
 * returns is a `422` ("well-formed and refused"), which tells a caller nothing about whether to wait or to change the call.
 * The message is the whole answer, the same sentence the dedicated REST route sends.
 *
 * `body` is the structure the REST door answers beside that sentence — a failed parse's `{ error, issues }` — carried as the tool
 * result's `structuredContent`, so a caller that reads the structure gets it on both doors and not on one.
 */
/**
 * The statuses a {@link ToolRefusal} carries. 406 and 503 joined with the RDF export (Q-750): a format the scope cannot take, and a page the store
 * did not answer, answered alike on both doors. 412 joined with the schema-from-RDF door (Q-754): a schema changed while its file was read,
 * which REST answers with its code and the tool would otherwise have answered as a plain 400 with no structured body. 500 joined with the
 * review queues (Q-1042): a resolve that fails part-way on a write concern the store can never meet answers 500 with `written`, the
 * record of what it wrote, and a tool that could not carry the status dropped that body. 507 joined with the storage limits (Q-982): an RDF
 * import there is no room for answers its code and both figures here too.
 */
export const TOOL_REFUSAL_STATUSES = Object.freeze([400, 403, 404, 406, 409, 410, 412, 413, 415, 422, 429, 500, 503, 507] as const);
export type ToolRefusalStatus = (typeof TOOL_REFUSAL_STATUSES)[number];

export class ToolRefusal extends Error {
  override readonly name = 'ToolRefusal';
  constructor(readonly status: ToolRefusalStatus, message: string, readonly body?: Readonly<Record<string, unknown>>) {
    super(message);
  }
}

/**
 * An act's refusal as a {@link ToolRefusal}: the `code` the body carries is named in the text too (`<error> (<code>)`), so a client that reads
 * only the text sees the code the REST door answers in its body. One function, so no tool states it in its own words or drops the code.
 */
export function toolRefusalOfAct(status: ToolRefusal['status'], error: string, body?: Readonly<Record<string, unknown>>): ToolRefusal {
  const code = typeof body?.['code'] === 'string' ? body['code'] : undefined;
  return new ToolRefusal(status, code ? `${error} (${code})` : error, body);
}

/** Thrown when a request is invalid (bad params, missing fields, etc.). */
export class ValidationError extends Error {
  override readonly name = 'ValidationError';
  constructor(message: string) {
    super(message);
  }
}

/**
 * A refusal of what the CALLER sent, made by our own code: a path that leaves the space, a flag that is no boolean, an
 * encoding that is not one of the two. The REST doors answer it `400` in its own sentence.
 *
 * ## Why it is not a bare `RangeError`
 *
 * Our refusals used to be `RangeError`s, and a door chose its `400` by `instanceof RangeError`. The runtime throws `RangeError` too (an
 * invalid `Buffer` length, an out-of-range offset, a stack overflow), so a fault of the server was answered `400` in the runtime's
 * words, and a sync sender reads `400` as "refused about the bytes" and never offers them again. A door that means "our refusal" asks for
 * this class, and any other `RangeError` is the fault it is. It extends `RangeError` so a caller that still asks the older question keeps
 * its answer; the tool doors, which answer every `Error` as a refusal, are unchanged.
 */
export class RequestRefusal extends RangeError {
  override name = 'RequestRefusal';
}

/**
 * The links of a space were not read, because it is not marked as converted: an answer could leave out links from before 5.0 (`assertLinkRecords`). In a
 * running server that is a space which was added to the settings file by hand and which no reload has found free of such links. So a door answers it with
 * the status and the code that a client's write gets there while no act stands on the space (`spaceActAnswer`).
 */
export class SpaceLinksNotReadable extends Error {
  override readonly name = 'SpaceLinksNotReadable';
  readonly code = SPACE_NOT_ASKED_CODE;
}

/** The code a door puts on the 503 for {@link PositionClockUnusable}. A constant, never a literal at a site. */
export const POSITIONS_CLOCK_UNUSABLE = 'positions_clock_unusable';
/** The code a door puts on the 503 for {@link PositionsSeedUnavailable}. */
export const POSITIONS_SEED_UNAVAILABLE = 'positions_seed_unavailable';

/**
 * A local write was refused because the wall clock reads before the first instant a record position can be taken at
 * (2005-09-05T05:58:26.843Z: the first millisecond whose microsecond count is above the legacy band, `MAX_SYNC_SEQ`). Every local write
 * answers it `503` until the clock is right; reads and sync are not affected (`util/position-clock.ts`).
 */
export class PositionClockUnusable extends Error {
  override readonly name = 'PositionClockUnusable';
  readonly code = POSITIONS_CLOCK_UNUSABLE;
  constructor(stream: string, readonly firstUsable: string) {
    super(`The system clock reads before ${firstUsable}, the earliest time a ${stream} can be taken at, so this instance cannot write until the clock is corrected.`);
  }
}

/**
 * A local write was refused because the stream's position seed could not be read from the store. The stored maximum can be above the
 * wall clock after a restore, and a stamp below a position already handed out is the one thing the clock promises never to do, so the
 * write is refused instead of stamped from the wall clock alone. `cause` is what failed to read: a store that is down is the store's
 * answer on every door (`503`, retryable), classified through the error chain.
 */
export class PositionsSeedUnavailable extends Error {
  override readonly name = 'PositionsSeedUnavailable';
  readonly code = POSITIONS_SEED_UNAVAILABLE;
  constructor(stream: string, readonly spaceId: string, cause: unknown) {
    super(`The ${stream} of this space could not be read from the store, so the write was not made. Retry it.`, { cause });
  }
}

/**
 * The first read of a space's position clock did not end in time, for a writer and for a reader alike: the read ran into the housekeeping
 * limit, or this caller's own share of time was over while the read goes on. `limit` is which of the two it was: `env` names the setting
 * that moves it, and is absent for a caller that stopped waiting. A store timeout like any other to a door; a housekeeping walk tells it
 * apart (`walkVerdict`: `clock-timeout`), because the space's other work does not need the clock.
 *
 * `waited: false` is a walk that was refused at once, because an earlier wait for this clock had run out; `limit` is then the earlier one's.
 */
export class PositionClockTimeout extends StoreTimeout {
  readonly waited: boolean;
  constructor(
    stream: string, spaceId: string, readonly limit: { readonly ms: number; readonly env?: string },
    { waited = true, ...options }: { cause?: unknown; waited?: boolean } = {},
  ) {
    super(`the first read of the ${stream}s of space '${peerText(spaceId)}'`, options);
    this.name = 'PositionClockTimeout';
    this.waited = waited;
  }
}

/**
 * A page that sets versions of chrono entries aside did not get its turn in the time it may wait for it: another page of its space has it
 * (`sync/repeated-versions.ts`). A store timeout like any other to a door, so its sender sends the page again. A cycle of this instance tells it
 * apart (`landingStop`): the database answers, so the other spaces and members go on.
 */
export class VersionsTurnTimeout extends StoreTimeout {
  constructor() {
    super('the turn of a page that sets versions of chrono entries aside');
    this.name = 'VersionsTurnTimeout';
  }
}

/** The code a sync door puts on the 503 for a space that owes its positions, which a sender reads as HELD. A constant, never a literal at a site. */
export const POSITIONS_BUILDING = 'positions_building';

/**
 * A sync read or write met a space whose positions are not built yet (its first carry, or a repair, is owed: `sync/positions-owed.ts`), or a transfer of
 * file deletions began in one that holds a deletion without a position (`files/tombstones.ts`). The doors
 * answer it `503` with `code: 'positions_building'`; the sender reads that code as HELD, not as a failed member, and tries again next cycle. A
 * housekeeping walk reads it as "not ready: skipped this tick" (`walkVerdict`), never as the space's failure.
 */
export class PositionsBuilding extends Error {
  override readonly name = 'PositionsBuilding';
  readonly code = POSITIONS_BUILDING;
  constructor(readonly spaceId: string) {
    super('This space is building its positions, so it cannot be exchanged yet. Try again shortly.');
  }
}

/** The code a sync door puts on the 503 for a space whose edge identity index is being rebuilt, which a sender reads as ONE FAMILY held. A constant, never a literal at a site. */
export const EDGE_IDENTITY_BUILDING = 'edge_identity_building';

/**
 * A page of the edges family carried, or would have planned, a fork edge in a space whose edge identity index still counts fork rows (the full five-field unique
 * index stands, or the partial one is not confirmed: `spaces/edge-identity-index.ts`). A fork edge shares its subject's five identity fields, so storing it would be
 * a duplicate-key error nobody can explain; it waits until the swap lands. So does an edge that carries a start of its period (Q-879), written or
 * arriving, while the space still holds an identity index without the start (`edgeIdentityAdmitsPeriods`): a second period of one triplet would be
 * refused by it as a duplicate. The doors answer `503` with `code: 'edge_identity_building'`; a sender reads that code as
 * the EDGES FAMILY held (never the space, never a failed member) and offers the page again from the held position.
 */
export class EdgeIdentityBuilding extends Error {
  override readonly name = 'EdgeIdentityBuilding';
  readonly code = EDGE_IDENTITY_BUILDING;
  constructor(readonly spaceId: string) {
    super('This space is rebuilding its edge identity index, so its relationship versions cannot be stored yet. The sender keeps them and offers them again.');
  }
}

/** The body every door answers {@link EdgeIdentityBuilding} with, beside its `503`: the REST senders and the tool door say it alike. */
export const edgeIdentityBuildingBody = (err: EdgeIdentityBuilding): { error: string; code: string; retryable: true } => ({ error: err.message, code: err.code, retryable: true });

/** The code a door answers a read of schema versions with while the collection it reads has no schema version index. A constant, never a literal at a site. */
export const SCHEMA_INDEX_BUILDING = 'schema_index_building';

/**
 * A read of the schema stamps of a collection that lists neither stamp index (bundle-267, design r3 final change 6): it fails closed rather than
 * scanning every record. The index step builds it on the next housekeeping cycle; every door answers `503` with `code: 'schema_index_building'`
 * and `retryable: true`.
 */
export class SchemaIndexBuilding extends Error {
  override readonly name = 'SchemaIndexBuilding';
  readonly code = SCHEMA_INDEX_BUILDING;
  readonly status = 503;
  constructor(readonly spaceId: string) {
    super(`The schema version index of space '${spaceId}' is being built; retry after the housekeeping cycle.`);
  }
}

/** The code a door answers a schema-version pass with when it ran out of its request's time. A constant, never a literal at a site. */
export const SCHEMA_VERSIONS_BUSY = 'schema_versions_busy';

/**
 * A pass that places a space's records against its schema versions (the type history, its older mark, the filter's `older` and `sameAs`) spent
 * its request's deadline (bundle-268, Q-744 design r3 §5.1). The versions already compared stay in the memo, so trying again has less left to do; a read of the records that ran out starts again. The sentence
 * is fixed: the store's own `MaxTimeMSExpired` text never reaches a caller. Every door answers `503` with `code: 'schema_versions_busy'` and
 * `retryable: true`.
 */
export class SchemaVersionsBusy extends Error {
  override readonly name = 'SchemaVersionsBusy';
  readonly code = SCHEMA_VERSIONS_BUSY;
  readonly status = 503;
  constructor(readonly spaceId: string) {
    super('Placing this space\'s records against its schema versions took longer than this request may; the versions already compared are kept, so trying again has less left to do.');
  }
}

/** The code a read tool refuses a `lang` it cannot read with (a list, `*`, a malformed tag). A constant, never a literal at a site. */
export const BAD_LANG = 'bad_lang';

/** The code a write that carries a top-level `languages` (a field a `lang` read reports and no write stores) is refused with. A constant, never a literal at a site. */
export const LANGUAGES_NOT_STORED = 'languages_not_stored';

/** The code a door answers a quantity filter or sort with while the space's converted values are being rebuilt. A constant, never a literal at a site. */
export const CONVERTED_VALUES_BUILDING = 'converted_values_building';

/**
 * A read that compares quantities in their usual unit (a quantity filter or sort, bundle-390) on a space whose converted values are stale after a
 * schema change, and whose sweep did not finish within the bounded wait (`CONVERTED_WAIT_MS`, `brain/quantity-filter.ts`). It fails closed rather
 * than answering from stale values: every door answers `503` with `code: 'converted_values_building'` and `retryable: true`.
 */
export class ConvertedValuesBuilding extends Error {
  override readonly name = 'ConvertedValuesBuilding';
  readonly code = CONVERTED_VALUES_BUILDING;
  readonly status = 503;
  /** Seconds a caller waits before asking again: the REST door's `Retry-After` (`readNotReadyAnswer`), a little over the bounded wait of a read. */
  readonly retryAfterSeconds = 3;
  constructor(readonly spaceId: string) {
    super(`The values of space '${spaceId}' are being converted to their usual units after a schema change; retry in a few seconds.`);
  }
}

/**
 * The answer every door gives a read that cannot be answered now, {@link SchemaIndexBuilding}, {@link SchemaVersionsBusy} or
 * {@link ConvertedValuesBuilding}: its status and `{ error, code, retryable: true }`, or `undefined` for any other error. The REST door
 * (`sendCaughtFailure`) and the tool door (`callTool`) both read it, so the two bodies cannot drift.
 */
export function readNotReadyAnswer(err: unknown):
  { status: 503; body: { error: string; code: typeof SCHEMA_INDEX_BUILDING | typeof SCHEMA_VERSIONS_BUSY | typeof CONVERTED_VALUES_BUILDING; retryable: true };
    /** The wait the answer names, for the door to put in `Retry-After` (`sendRetryAfter`); absent where the answer names none. */
    retryAfterSeconds?: number } | undefined {
  if (!(err instanceof SchemaIndexBuilding) && !(err instanceof SchemaVersionsBusy) && !(err instanceof ConvertedValuesBuilding)) return undefined;
  return { status: err.status, body: { error: err.message, code: err.code, retryable: true },
    ...(err instanceof ConvertedValuesBuilding ? { retryAfterSeconds: err.retryAfterSeconds } : {}) };
}

/**
 * The codes and sentence a schema fingerprint is refused with, on the sync door (`GET /api/sync/schema-snapshot`), by its receiver
 * (`sync/schema-snapshot-fetch.ts`) and on the version doors (`spaces/schema-versions-acts.ts`). Constants, never literals at a site.
 */
export const BAD_FINGERPRINT = 'bad_fingerprint';
/** A fingerprint the answering server holds no version of, or none this caller may have: see {@link BAD_FINGERPRINT}. */
export const UNKNOWN_FINGERPRINT = 'unknown_fingerprint';
/** Why `where` (a parameter's name) is refused as {@link BAD_FINGERPRINT}. */
export const badFingerprintSentence = (where: string): string => `${where} must be a schema fingerprint: 64 lowercase hex characters`;

/** The codes the two fork refusals below answer with, in this order: the one list a door, a tool text and its gate read them from. */
export const FORK_REFUSAL_CODES = Object.freeze(['fork_row_read_only', 'fork_cap'] as const);

/**
 * An ordinary edit (an update, a relabel, a save by id, a merge) named a FORK row: an unchosen version of another record (Q-624, design rev 4 §8). A fork
 * changes only by resolve, delete, arrival or re-mint, so every other write is refused BEFORE it writes, with `409 fork_row_read_only`. Thrown by the one
 * refusal, `refuseForkEdit` (`brain/forks.ts`, which re-exports this class); declared here so the doors' shared mappers can name it without importing the
 * fork module. What it prevents: a relabelled fork edge re-keyed onto its subject's derived id, colliding in the identity slot for ever.
 */
export class ForkRowReadOnly extends Error {
  override readonly name = 'ForkRowReadOnly';
  readonly code = FORK_REFUSAL_CODES[0];
  readonly status = 409 as const;
  constructor(readonly kindWord: string, readonly id: string, readonly forkOf: string) {
    super(`${kindWord} '${id}' is an unresolved version of '${forkOf}'. Resolve it in Review (resolve_fork) or delete it; it cannot be edited (fork_row_read_only).`);
  }
}

/**
 * A re-key or merge would leave one record holding more unresolved versions than `MAX_FORKS_PER_RECORD` (Q-624, design rev 4 §7). A peer would refuse the
 * forks past the cap and that would lose them there, so the act is refused before anything is written (`409 fork_cap`), and the caller resolves some first.
 */
export class ForkCapRefusal extends Error {
  override readonly name = 'ForkCapRefusal';
  readonly code = FORK_REFUSAL_CODES[1];
  readonly status = 409 as const;
  constructor(readonly count: number, readonly cap: number) {
    super(`the two records hold ${count} unresolved versions together, more than ${cap}; resolve some in Review first`);
  }
}

/** The code of the refusal below. A constant, never a literal at a site: the clients' words are keyed by it (`networks.refusal.endpoint_removed`). */
export const ENDPOINT_REMOVED = 'endpoint_removed';

/** The code of the refusal below. A constant, never a literal at a site. */
export const WRITE_RACE_LOST = 'write_race_lost';

/**
 * A local edit without `If-Match` missed the record's version on every attempt (`brain/write-at-read-version.ts`): another write kept
 * changing the record while this one read it again and wrote again (bundle-378, Q-976 S2). Nothing was written, a file write's bytes included:
 * they wait outside the tree until the row write commits, and a refused row write discards them (`files/store-file.ts`, bundle-380, Q-979). The
 * record is there, so it is no 404. `409`, `{ error, code, id }` on every door that edits a record (`connectionRefusalAnswer`; MCP carries the same
 * body and sentence). What it prevents: a record that exists answered `not found` because a writer lost a race.
 *
 * `why` is said in place of the attempts where the write never got its turn: a range of an upload that another request works on (`files/upload-room.ts`).
 */
export class RecordWriteRaceLost extends Error {
  override readonly name = 'RecordWriteRaceLost';
  readonly code = WRITE_RACE_LOST;
  readonly status = 409 as const;
  constructor(readonly id: string, readonly attempts: number, why = `was changed by other writes on each of this write's ${attempts} attempts`) {
    super(`'${id}' ${why}; nothing was written. Retry it (write_race_lost).`);
  }
}

/**
 * An edge was written while the entity at one of its ends was deleted or merged away, in a `strictLinkage` space (Q-305). The write read that the end existed and
 * landed after the delete, which touches another document, so the store reports no conflict; the writer's own check after its write found the entity gone and
 * took the edge back. `409`, `{ error, code, id }` on every door that answers a write (`connectionRefusalAnswer`; MCP carries the same body and sentence).
 */
export class EndpointRemoved extends Error {
  override readonly name = 'EndpointRemoved';
  readonly code = ENDPOINT_REMOVED;
  readonly status = 409 as const;
  constructor(readonly id: string, readonly side: 'from' | 'to') {
    super(`The entity '${id}' at this edge's ${side} end was deleted or merged while the edge was written; the edge was taken back. `
      + 'Read the graph again before retrying.');
  }
}

/** The code of the refusal below, and of the write warning that reports the same event when the link was only part of a larger write. A constant, never a literal at a site. */
export const LINK_TARGET_REMOVED = 'link_target_removed';

/**
 * A link was created while the entity it points at was deleted or merged away, in a `strictLinkage` space (Q-305): the same race as {@link EndpointRemoved}, for the
 * one write whose whole job is the link (`POST /links`, `save_link`). The row was taken back (or moved with a merge), so nothing is stored under the link's id and the
 * write is refused rather than answered with a record that is not there. `409`, `{ error, code, id }` on every door that answers a write
 * (`connectionRefusalAnswer`; MCP carries the same body and sentence). A link written as PART of a record (a fact's `linkEntities`, a file's, inline connections)
 * is not refused: the record stays written and the same code arrives as a warning row.
 */
export class LinkTargetRemoved extends Error {
  override readonly name = 'LinkTargetRemoved';
  readonly code = LINK_TARGET_REMOVED;
  readonly status = 409 as const;
  constructor(readonly id: string) {
    super(`The entity '${id}' this link points at was deleted or merged while the link was written; nothing is stored under this link. Read the graph again before retrying.`);
  }
}

/**
 * A peer answered a sync request in the 5.x shape: a page with no `through`, `head` or `positions`, or a push answer without `positions: 1`. 6.0 pages
 * by position and a 5.x peer cannot be synced with by these rules, so the client THROWS this from both parsers (`sync/wire-answer.ts`); the engine ends
 * that member's turn on it, counts no failure and shows the member as too old.
 */
export class PeerPagesBySeq extends Error {
  override readonly name = 'PeerPagesBySeq';
  constructor() {
    super('peer does not page by position (pre-6.0)');
  }
}
