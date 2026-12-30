/**
 * Register an act on a space (a deletion, wipe, rename, restore or migration) durably, let its space's admitted transfers end, run it
 * once in its lane, and say whether one stands for a space (bundle-106, design v5 §2.5, §2.5a, §2.6; X1, X3, X4, X5, X6, X9).
 *
 * ## What went wrong before it
 *
 * A removal and a rename counted themselves in an instance-wide depth counter and a wipe did not, so a wipe ran beside anything; two
 * deletions of one space ran at once and the second threw; a queued act lived only in memory, closed nothing until its body began and
 * was lost by a restart; and a ten-minute wipe of one space made every rename and delete that met a `pendingSpaceOp` refuse with
 * "being performed right now". One module now owns every act, and nothing reaches a body but through it.
 *
 * ## Four phases per act
 *
 * 1. **Register** (`registerSpaceAct`) — synchronous, on the config the caller saves in ONE write. From that write on the standing
 *    predicate (`spaceActStands`) is true for the space: every writer refuses, the exchange is held, and the transfers in flight are told
 *    to stop at their next unit. A restart finds the entry and resumes it after listen (`resumeSpaceActs`). A request whose key matches a
 *    standing entry JOINS it, its round appended in the same write.
 * 2. **Drain** — per space, OUTSIDE any lane: wait for the units of the space admitted before the registration
 *    (`sync/space-transfer-fence.ts`). Past `EXCHANGE_DRAIN_MS` the entry reads `draining` and waits again — waiting is not failing.
 * 3. **Lane** — one body at a time per lane (see below).
 * 4. **Body, then the completion** — the body's store operations are bounded one by one, a large wipe goes in batches, file-system and
 *    claim waits are raced against their own bounds; the completion is ONE config write that removes the entry, runs its post-steps and
 *    settles every round it covers. A body that fails leaves the entry `owed` with its one retry clock (`attempts`, `retryAt`), and the
 *    space stays closed and held until a retry completes it.
 *
 * ## Lanes, and why not one (ruling R-P6)
 *
 * The delete and rename bodies write the instance-wide `pendingSpaceOp` write-ahead, of which there is ONE: two of them at once would
 * overwrite each other's crash marker. That is the whole reason bodies were ever serialised, so those two kinds share the lane
 * `space-op`. A wipe writes no such marker (its entry is its write-ahead), so wipes have the lane `wipe` of their own, serial among
 * themselves so one batched wipe at a time loads the store. A long wipe therefore never holds up a rename or a delete of ANOTHER space.
 * Acts on ONE space keep their registration order across every lane: each act first waits its turn in a per-space queue, and only then
 * enters its lane, so a job holding a lane never waits for another job.
 *
 * A restore and a migration have the third lane, `restore`, of their own (bundle-157): they stand on every space at once, one body at a
 * time, apart from both. Which lane a kind runs in, its key and the marks it forgets are declared by `SPACE_ACT_KINDS`
 * (`config/types-space-acts.ts`) and read here, never switched on by kind. A kind whose module has not handed over a body fails each
 * attempt and stays owed, holding its space, until one does.
 *
 * ## Shutdown (W8, X9)
 *
 * `closeSpaceActs()` refuses new acts and lists what was left; nothing waits for an act. A body that fails after it records nothing — no
 * attempt, no `retryAt`, no failure counted — because the store is closing under it; its entry stays as it was on disk and the next start
 * resumes it at once.
 *
 * The runner imports nothing from `lifecycle.ts` or `rename.ts` (no import cycle): those modules hand it their bodies
 * (`defineSpaceActBody`) when they load.
 */
import { randomUUID } from 'node:crypto';
import { getConfig, mutateConfig, isConfigLoaded } from '../config/loader.js';
import type { Config, SpaceActEntry, SpaceActKind, SpaceActRound, SpaceActSet, SpaceActState } from '../config/types.js';
import { BRAIN_COLLECTIONS, type BrainCollection } from '../config/types-knowledge.js';
import { canonicalRoundWipeTypes } from '../networks/round-shape.js';
import { getDb } from '../db/mongo.js';
import { withinHousekeepingBound } from '../db/write-bound.js';
import { isWriteTimeout } from '../db/write-timeout.js';
import { isStoreSide } from '../brain/store-failure.js';
import { abortTransfersOf, awaitSpaceTransfersDrained, resetSpaceTransfersForTest } from '../sync/space-transfer-fence.js';
import { forgetEveryMark, forgetWhatWasReceived } from '../sync/receive-marks.js';
import { SPACE_ACT_KINDS, isInstanceWide, perSpaceActKind, type SpaceActKeyField, type SpaceActLane } from '../config/types-space-acts.js';
import type * as SpaceRounds from './apply-wipe-round.js';
import { keyedLimiter, type KeyedLimiter } from '../util/keyed-limiter.js';
import { SAY_ONCE_WINDOW_MS, warnOnce } from '../util/warn-once.js';
import { backoffDelayMs } from '../util/backoff.js';
import { withinTimeBound, withinFsBound, isTimeBoundEnded } from '../util/time-bound.js';
import { eachSpace } from '../util/housekeeping-walk.js';
import { startInBackground, trackInBackground } from '../util/background-work.js';
import { holdBootResume } from './boot-resume-holds.js';
import { log, peerText } from '../util/log.js';
import { logInternalAudit, logAuditEntryInBackground, internalAuditInput } from '../audit/audit.js';
import { withinSpaceActScope } from './space-act-scope.js';
import { markerStanding, renameActEnded, SpaceHeldByRenameError, standingSpaceOps } from './space-op-marker.js';
import { auditRoundEffect, ROUND_SPACE_ACT_OPERATION, SPACE_ACT_COMPLETED_OPERATION } from '../networks/round-audit.js';
import type * as Registry from '../metrics/registry.js';
import {
  spaceActKnob, setSpaceActKnobs, SpaceActInputFailure, SpaceActsClosedError, spaceActCompletionRow as completionRow,
  type SpaceActRequest, type SpaceRoundSettled, type SpaceActStanding, type SpaceActKnobs, type SpaceActBodyContext,
  type SpaceActBodyOutcome, type SpaceActSetHooks, type SpaceActBody,
} from './space-act-contract.js';

/*
 * The counters, loaded when the first act runs and never at import: the registry imports half the server, and the write gate — which
 * every writer imports — imports this module, so a static import closed a cycle through the writers and left a writer's constants
 * uninitialised at load. Every path that counts runs after `countersLoaded()`.
 */
let counters: typeof Registry | null = null;
async function countersLoaded(): Promise<typeof Registry> {
  counters ??= await import('../metrics/registry.js');
  // The settle of the rounds an act carries, loaded the same way and for a reason of its own: the settle registers acts here, so a
  // static import both ways is a module cycle. Loaded before any body runs, so the completion's one synchronous write has it.
  spaceRounds ??= await import('./apply-wipe-round.js');
  return counters;
}

let spaceRounds: typeof SpaceRounds | null = null;

export type { SpaceActKind } from '../config/types.js';
// What bodies, doors and tests are handed lives in the contract; every importer still reaches it through here.
export type {
  SpaceActRequest, SpaceRoundSettled, SpaceActStanding, SpaceActKnobs, SpaceActBodyContext, SpaceActBodyOutcome, SpaceActSetHooks, SpaceActBody,
} from './space-act-contract.js';
export { SpaceActInputFailure, SpaceActsClosedError, spaceActClosedAnswer, spaceActKnob } from './space-act-contract.js';

/** How long a door waits for its act before answering `queued`. */
export function spaceActAnswerMs(): number {
  return spaceActKnob('SPACE_ACT_ANSWER_MS');
}

/** Hooks a test installs INSIDE the real bodies; none of them replaces a body. A hook may return a promise the test releases. */
export interface SpaceActHooks {
  afterRegister(entry: SpaceActEntry): void;
  afterDrain(entry: SpaceActEntry): unknown;
  beforeBatch(collection: string, n: number): unknown;
  afterBatch(collection: string, n: number): unknown;
  atFileTree(localId: string): unknown;
  beforeComplete(entry: SpaceActEntry): unknown;
  afterBodyFailed(entry: SpaceActEntry, err: unknown): void;
}

let hooks: Partial<SpaceActHooks> = {};

const setHooks = new Map<SpaceActKind, SpaceActSetHooks>();

/** A kind's module hands over what its set does when it ends, as it hands over its body. */
export function defineSpaceActSetHooks(kind: SpaceActKind, h: SpaceActSetHooks): void {
  setHooks.set(kind, h);
}

const bodies = new Map<SpaceActKind, SpaceActBody>();

const bootSweeps = new Map<SpaceActKind, (standing: readonly SpaceActEntry[]) => void>();

/**
 * A kind's module hands over what the start sweeps for it (an import removes the spools no standing import names), as it hands over its body:
 * run by {@link resumeSpaceActs} with the kind's standing entries, before anything is resumed.
 */
export function defineSpaceActBootSweep(kind: SpaceActKind, sweep: (standing: readonly SpaceActEntry[]) => void): void {
  bootSweeps.set(kind, sweep);
}

/** `lifecycle.ts` and `rename.ts` hand their bodies over when they load: the runner runs them and never imports them. */
export function defineSpaceActBody(kind: SpaceActKind, body: SpaceActBody): void {
  bodies.set(kind, body);
}

// ── keys and the standing predicate ─────────────────────────────────────────────────────────────────────────────

/**
 * The collections a wipe covers, canonical: deduplicated, in `BRAIN_COLLECTIONS` order, `undefined` when they are all of them. THROWS
 * for a name outside them, so a key, an entry and a round can never disagree about what a wipe covers. The dedupe-and-order filter is the
 * round's own (`canonicalRoundWipeTypes`); what this adds is the refusal and the collapse of "all of them" to no list.
 */
export function canonicalWipeTypes(types: readonly string[] | undefined): BrainCollection[] | undefined {
  if (!types || types.length === 0) return undefined;
  for (const t of types) {
    if (!(BRAIN_COLLECTIONS as readonly string[]).includes(t)) throw new Error(`'${t}' is not a collection a wipe covers`);
  }
  const covered = canonicalRoundWipeTypes(types);
  return covered.length === BRAIN_COLLECTIONS.length ? undefined : covered;
}

/** What identifies an act: its kind, its space, and the request fields its kind is keyed by. */
type SpaceActShape = Pick<SpaceActEntry, 'kind' | 'localId' | 'types' | 'networkId' | 'newId' | 'spoolId'>;

/** How each key field is written into a key; an absent field has a spelling of its own, so "all" and "solo" are keys too. */
const KEY_PART: { readonly [F in SpaceActKeyField]: (e: SpaceActShape) => string } = {
  types: (e) => (e.types ? e.types.join(',') : 'all'),
  networkId: (e) => e.networkId ?? 'solo',
  newId: (e) => e.newId ?? '',
  spoolId: (e) => e.spoolId ?? '',
};

/**
 * The key two requests are the same act by: the kind, the space and the fields its kind declares (`SPACE_ACT_KINDS[kind].keyFields`) - a
 * deletion's network is part of it (X4), a wipe's covered set is, a rename's new id is; a restore or a migration has none, so one stands
 * per space.
 */
function keyOf(e: SpaceActShape): string {
  return [e.kind, e.localId, ...SPACE_ACT_KINDS[e.kind].keyFields.map(f => KEY_PART[f](e))].join('|');
}

/** The shape `req` registers as: only the fields its kind is keyed by, a wipe's types canonical. THROWS for a type a wipe cannot cover. */
function shapeOf(req: SpaceActRequest): SpaceActShape {
  const keyed: readonly SpaceActKeyField[] = SPACE_ACT_KINDS[req.kind].keyFields;
  return {
    kind: req.kind, localId: req.localId,
    types: keyed.includes('types') ? canonicalWipeTypes(req.types) : undefined,
    networkId: keyed.includes('networkId') ? req.networkId : undefined,
    newId: keyed.includes('newId') ? req.newId : undefined,
    spoolId: keyed.includes('spoolId') ? req.spoolId : undefined,
  };
}

/** The act whose completion is moving this process off its database (a migrate), once its completion write ran; null otherwise. */
let leavingFor: SpaceActKind | null = null;

/**
 * Close every write of every space, on every door and for every caller (an instance admin, an exchange already in flight, an embed job, a
 * housekeeping pass), from now until this process ends - asked by the end hook of a set that moves the instance to another database
 * (`onMigrateEnd`, Q-564 F4), as its first statement. The completion write removes the act's entries, which alone would lift the gate;
 * this process is still connected to the OLD database until it exits, so a write admitted in between would land where the instance is
 * leaving and be missing from the new one. The hook runs in the same synchronous step as that write, so no turn of the event loop sees
 * the entries gone and the gate open. It is NOT asked inside the write (Q-569): a write that failed would leave the process closed for a
 * migrate that did not complete. The refusal is the act's own kind (`space_being_migrated`); there is no reopening it short of a restart.
 */
export function closeEveryWriteUntilExit(kind: SpaceActKind): void {
  leavingFor = kind;
}

/**
 * Does a deletion, wipe or rename stand for `localId` — THE answer, asked by the write gate, the hold, the fence, rename and the runner,
 * and spelled nowhere else. Two predicates over two sets is what let a write land that the act then deleted.
 *
 * `types`: the families a write touches — a wipe that covers none of them does not close it; a deletion or a rename closes every
 * family. `except`: an entry that does not count (an act asking about its own space).
 *
 * It reads only what THIS instance wrote — its act entries and the body's own `pendingSpaceOp` write-ahead, which closes the space
 * between a boot's resume of the marker and the entry's own resume — so it cannot throw on anything a peer sent — and the process-level
 * closure {@link closeEveryWriteUntilExit}, which stands for EVERY space, before any entry, until the process ends.
 */
export function spaceActStands(
  cfg: Config, localId: string, opts: { types?: readonly BrainCollection[]; except?: string; overWipes?: boolean } = {},
): SpaceActStanding | null {
  if (leavingFor) return { entryId: '', kind: leavingFor, types: 'all', state: 'running' };
  const list = cfg.pendingSpaceActs ?? [];
  // An act asking about its own space (`except`) is not closed by the acts of that space registered AFTER it: they wait for it in
  // the space's queue and cannot run before it ends, so the act ahead of them still does its own writes.
  const asker = opts.except === undefined ? -1 : list.findIndex(e => e.id === opts.except);
  for (const [i, e] of list.entries()) {
    if (e.localId !== localId || e.id === opts.except) continue;
    if (asker >= 0 && i > asker) continue;
    // `overWipes`: asked by a repeated rename whose own marker stands. A wipe of the space waits for that rename, and would block the one thing it waits for.
    if (opts.overWipes && e.kind === 'wipe') continue;
    // Only a kind keyed by its types stores them (a wipe): an act that names no types closes every family.
    if (opts.types && e.types && !opts.types.some(t => e.types!.includes(t))) continue;
    return {
      entryId: e.id, kind: e.kind, types: e.types ?? 'all', state: e.state,
      ...(e.newId ? { newId: e.newId } : {}),
    };
  }
  const op = standingSpaceOps(cfg).find(o => o.spaceId === localId);
  return op ? markerStanding(op) : null;
}

/*
 * The other readers of the act list: what a settle, a door and the network answer need to know about the entries — answered here,
 * because the runner is the one module that reads the list (`one-standing-predicate`), so no second reading of it can drift.
 */

/** The entry that carries round `roundId` of network `networkId`, if one stands: a pass that meets the round again joins it, never doubles it. */
export function spaceActOfRound(cfg: Pick<Config, 'pendingSpaceActs'>, networkId: string, roundId: string): SpaceActEntry | undefined {
  return (cfg.pendingSpaceActs ?? []).find(e => e.rounds.some(r => r.networkId === networkId && r.roundId === roundId));
}

/** The entry `req` would join — the same act by key — if one stands: a door that repeats a local act answers that one. */
export function spaceActJoinedBy(cfg: Pick<Config, 'pendingSpaceActs'>, req: SpaceActRequest): SpaceActEntry | undefined {
  const key = keyOf(shapeOf(req));
  return (cfg.pendingSpaceActs ?? []).find(e => keyOf(e) === key);
}

/** The entries of `kind` standing now, every space, in registration order: a door that lets one act of its kind run at a time asks it. */
export function spaceActsOfKind(cfg: Pick<Config, 'pendingSpaceActs'>, kind: SpaceActKind): readonly SpaceActEntry[] {
  return (cfg.pendingSpaceActs ?? []).filter(e => e.kind === kind);
}

// The entries of one space are read beside the figures (`space-act-gauges.ts`), which need nothing of the runner; re-exported here for its importers.
export { spaceActsOfSpace } from './space-act-gauges.js';

/** The entries that carry a round of network `networkId`, or its deletion's network half: what the network answer lists as owed. */
export function spaceActsOfNetwork(cfg: Pick<Config, 'pendingSpaceActs'>, networkId: string): readonly SpaceActEntry[] {
  // Only a kind keyed by its network stores one (a deletion).
  return (cfg.pendingSpaceActs ?? []).filter(e => e.rounds.some(r => r.networkId === networkId) || e.networkId === networkId);
}

// What an operator reads of one act entry lives in the contract (`actEntryView`), re-exported here for its importers.
export { actEntryView, type ActEntryView } from './space-act-contract.js';

// ── register ────────────────────────────────────────────────────────────────────────────────────────────────────

let closed = false;

/** How many acts were registered on each space since the start. */
const registeredOn = new Map<string, number>();

/**
 * How many acts were registered on the space since the start: another number at the end of a work than at its beginning says that an act began meanwhile,
 * also one that is over by then and has left no entry. Every act counts, because every act comes through {@link registerSpaceAct}; one that stood
 * before the work began is {@link spaceActStands}'s to say. A crash ends the work with the count.
 */
export const spaceActsRegisteredOn = (localId: string): number => registeredOn.get(localId) ?? 0;

/**
 * Register `req` on `cfg` — the config the caller saves in its ONE write — or join the standing entry with the same key, appending
 * `req.round` to it. THROWS {@link SpaceActsClosedError} once shutdown closed the runner.
 */
export function registerSpaceAct(cfg: Config, req: SpaceActRequest, now: number): { entry: SpaceActEntry; joined: boolean } {
  if (closed) throw new SpaceActsClosedError();
  const shape = shapeOf(req);
  const key = keyOf(shape);
  const list = (cfg.pendingSpaceActs ??= []);
  const same = list.find(e => keyOf(e) === key);
  if (same) {
    if (req.round && !same.rounds.some(r => r.networkId === req.round!.networkId && r.roundId === req.round!.roundId)) {
      same.rounds.push({ ...req.round });
    }
    return { entry: same, joined: true };
  }
  // The marks a kind forgets (`forgetsMarks`) are named NOW, for the networks carrying the space at registration, and applied by the
  // completion write: a wipe forgets every mark, so the space is read again from the start; a restore forgets what it received.
  const step = SPACE_ACT_KINDS[req.kind].forgetsMarks;
  const forget = step === null ? []
    : (cfg.networks ?? []).filter(n => n.spaces.includes(req.localId)).map(n => ({ networkId: n.id, localSpaceId: req.localId }));
  const entry: SpaceActEntry = {
    id: randomUUID(), kind: req.kind, localId: req.localId,
    ...(shape.types ? { types: shape.types } : {}),
    ...(shape.networkId ? { networkId: shape.networkId } : {}),
    ...(shape.newId ? { newId: shape.newId } : {}),
    rounds: req.round ? [{ ...req.round }] : [],
    postSteps: step !== null && forget.length > 0 ? { [step]: forget } : {},
    registeredAt: new Date(now).toISOString(), state: 'registered', attempts: 0,
    ...(req.setId ? { setId: req.setId } : {}),
    ...(req.backupId ? { backupId: req.backupId } : {}),
    ...(shape.spoolId ? { spoolId: shape.spoolId } : {}),
  };
  list.push(entry);
  registeredOn.set(req.localId, spaceActsRegisteredOn(req.localId) + 1);
  abortTransfersOf(req.localId);
  hooks.afterRegister?.(entry);
  return { entry, joined: false };
}

/**
 * Register `req` in a config write of its own and return its entry id — for the callers whose act is not part of a conclusion's save
 * (a solo deletion or wipe, a rename). THROWS {@link SpaceActsClosedError} once shutdown closed the runner.
 */
export function registerOwnSpaceAct(req: SpaceActRequest): string {
  if (closed) throw new SpaceActsClosedError();
  let id = '';
  mutateConfig(cfg => { id = registerSpaceAct(cfg, req, Date.now()).entry.id; });
  return id;
}

// ── act sets ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a door asks for when it registers an act on every space at once. */
export interface SpaceActSetRequest {
  kind: SpaceActKind;
  /** The spaces it stands on, one entry each. */
  localIds: readonly string[];
  backupId?: string;
  emptied?: readonly string[];
  leftOut?: readonly string[];
  /** What the set acts toward, opaque here and sealed by its kind's module (a migrate's target URI); see `SpaceActSet.target`. */
  target?: string;
}

/** Does an act of a kind that stands on every space stand now, and which kind: THE answer for maintenance, the backup refusal and a door. */
export function instanceWideActStanding(cfg: Pick<Config, 'pendingSpaceActs'> | null = isConfigLoaded() ? getConfig() : null): SpaceActKind | null {
  return (cfg?.pendingSpaceActs ?? []).find(e => isInstanceWide(e.kind))?.kind ?? null;
}

/**
 * The refusal of a door's instance-wide `action` (a restore, a migrate) while an act of `kind` stands on every space: the code that kind
 * refuses writes with, so a client reads one vocabulary for "the instance is busy" whichever door it met.
 */
export function instanceWideActRefusal(action: string, kind: SpaceActKind): { error: string; code: string } {
  return { error: `A ${action} cannot start: ${SPACE_ACT_KINDS[kind].writeRefusalWhy({})}.`, code: SPACE_ACT_KINDS[kind].writeRefusalCode };
}

/** The backups a standing act names: what a backup's retention keeps whatever its count. */
export function backupsNamedByActs(): ReadonlySet<string> {
  return new Set(standingEntries().flatMap(e => (e.backupId ? [e.backupId] : [])));
}

/**
 * The act set of `kind`: the one standing, or the last that ended; undefined when none ever ran. A copy, never the live record, and
 * WITHOUT its `target`: this is what a report reads, and a migrate's target URI carries credentials ({@link spaceActSetTarget}).
 */
export function spaceActSetOf(kind: SpaceActKind): Omit<SpaceActSet, 'target'> | undefined {
  const set = (isConfigLoaded() ? getConfig().spaceActSets ?? [] : []).find(s => s.kind === kind);
  if (!set) return undefined;
  const { target: _target, ...rest } = structuredClone(set);
  return rest;
}

/**
 * Record on the standing set `setId` the backup its body went through (a migrate's dump), so the set's report, its end hook and its
 * outcome audit row name it as a restore's do. A set that has ended is left as it ended.
 */
export function noteSpaceActSetBackup(setId: string, backupId: string): void {
  mutateConfig(cfg => {
    const set = cfg.spaceActSets?.find(s => s.id === setId && !s.endedAt);
    if (set) set.backupId = backupId;
  });
}

/** The sealed `target` of the standing set `setId`, for its kind's body and completion only; undefined once the set ended. */
export function spaceActSetTarget(setId: string): string | undefined {
  return (isConfigLoaded() ? getConfig().spaceActSets ?? [] : []).find(s => s.id === setId && !s.endedAt)?.target;
}

/**
 * The entry of set `setId` that runs a {@link SpaceActKindSpec.wholeSet} kind's one body: its first standing entry in the config's order,
 * which stays the same while the set stands because every member leaves in one write.
 */
function leadOfSet(setId: string): SpaceActEntry | undefined {
  return standingEntries().find(e => e.setId === setId);
}

const runsWholeSet = (e: Pick<SpaceActEntry, 'kind' | 'setId'>): boolean => SPACE_ACT_KINDS[e.kind].wholeSet && e.setId !== undefined;

/** The entries of set `setId` standing now, for its report. Copies. */
export function entriesOfSet(setId: string): SpaceActEntry[] {
  return standingEntries().filter(e => e.setId === setId).map(e => structuredClone(e));
}

/**
 * Register an act of `req.kind` on every space of `req.localIds` and its set record, in ONE config write, and return the set. The set
 * record of the same kind that stood before is replaced: one record per kind, the last one kept for its report. THROWS
 * {@link SpaceActsClosedError} once shutdown closed the runner. Whether another instance-wide act stands is the door's question
 * ({@link instanceWideActStanding}), asked before this.
 */
export function registerSpaceActSet(req: SpaceActSetRequest): { set: Omit<SpaceActSet, 'target'>; entryIds: string[] } {
  if (closed) throw new SpaceActsClosedError();
  const now = Date.now();
  const set: SpaceActSet = {
    id: randomUUID(), kind: req.kind, startedAt: new Date(now).toISOString(),
    ...(req.backupId ? { backupId: req.backupId } : {}),
    members: Object.fromEntries(req.localIds.map(id => [id, { state: 'standing' as const }])),
    ...(req.emptied ? { emptied: [...req.emptied] } : {}),
    ...(req.leftOut ? { leftOut: [...req.leftOut] } : {}),
    ...(req.target ? { target: req.target } : {}),
  };
  const entryIds: string[] = [];
  mutateConfig(cfg => {
    cfg.spaceActSets = [...(cfg.spaceActSets ?? []).filter(s => s.kind !== req.kind), set];
    for (const localId of req.localIds) {
      entryIds.push(registerSpaceAct(cfg, { kind: req.kind, localId, setId: set.id, ...(req.backupId ? { backupId: req.backupId } : {}) }, now).entry.id);
    }
    // A set with no member ends as it begins.
    if (req.localIds.length === 0) { set.endedAt = set.startedAt; set.outcome = 'completed'; delete set.target; }
  });
  if (set.endedAt) setEnded(set);
  const { target: _target, ...shown } = structuredClone(set);
  return { set: shown, entryIds };
}

/** What an abandon came to: refused while a member's body runs, else the spaces it left as they were. */
export type SpaceActSetAbandon =
  | { abandoned: true; set: SpaceActSet; left: string[] }
  | { abandoned: false; reason: 'none_standing' | 'running'; running?: string[] };

/**
 * Abandon the standing set of `kind`: remove every entry of it not yet done, in ONE write that lifts their holds, and mark those members
 * `abandoned` on the set's record. Refused while a member's body is in its lane - an abandon never cuts a body. The spaces left are in
 * whatever state their acts reached; the caller says so.
 *
 * The removal is a removal like the completion's: in the same write, the marks the entries' post-steps name are forgotten (a space left
 * part restored is read again from its peers, never trusted at a mark its data no longer stands at) and every round they carry is
 * settled `not-carried`, so no entry leaves the list without them (`every-act-entry-is-cleared-with-its-post-steps`).
 */
export async function abandonSpaceActSet(kind: SpaceActKind): Promise<SpaceActSetAbandon> {
  await countersLoaded();
  const standing = (getConfig().spaceActSets ?? []).find(s => s.kind === kind && !s.endedAt);
  if (!standing) return { abandoned: false, reason: 'none_standing' };
  const running = standingEntries().filter(e => e.setId === standing.id && (e.state === 'running' || spaceActRunning(e.localId)))
    .map(e => e.localId);
  if (running.length > 0) return { abandoned: false, reason: 'running', running };
  const { left, ended } = endSetAbandoned(standing.id);
  return { abandoned: true, set: ended ?? structuredClone(standing), left };
}

/**
 * End set `setId` as abandoned in ONE write: remove every entry of it (lifting their holds), forget the marks their post-steps name and
 * settle their rounds `not-carried` - a removal like the completion's - mark the members not done `abandoned`, record `lastError` when
 * given, and drop the set's `target`. The set's end hook runs after the write. Whether an abandon may happen now is the caller's question.
 */
function endSetAbandoned(setId: string, lastError?: string): { left: string[]; ended: SpaceActSet | undefined } {
  const left: string[] = [];
  const removed: string[] = [];
  let ended: SpaceActSet | undefined;
  mutateConfig(cfg => {
    const set = cfg.spaceActSets?.find(s => s.id === setId);
    const mine = (cfg.pendingSpaceActs ?? []).filter(e => e.setId === setId);
    for (const e of mine) { left.push(e.localId); removed.push(e.id); }
    cfg.pendingSpaceActs = (cfg.pendingSpaceActs ?? []).filter(e => e.setId !== setId);
    if (cfg.pendingSpaceActs.length === 0) delete cfg.pendingSpaceActs;
    for (const e of mine) {
      for (const step of e.postSteps.forgetReceiveMarks ?? []) {
        const net = cfg.networks.find(n => n.id === step.networkId);
        if (net) forgetEveryMark(net, step.localSpaceId);
      }
      for (const step of e.postSteps.forgetReceived ?? []) {
        const net = cfg.networks.find(n => n.id === step.networkId);
        if (net) forgetWhatWasReceived(net, step.localSpaceId);
      }
      for (const r of e.rounds) {
        const net = cfg.networks.find(n => n.id === r.networkId);
        const round = net?.pendingRounds.find(x => x.roundId === r.roundId);
        if (net && round) spaceRounds!.settleSpaceAct(net, round, 'not-carried');
      }
    }
    if (!set) return;
    // Every member not done, by the id the set was asked for by: an entry that a rename gave another id is no second member.
    for (const m of Object.values(set.members)) if (m.state === 'standing') m.state = 'abandoned';
    set.endedAt = new Date().toISOString();
    set.outcome = 'abandoned';
    if (lastError) set.lastError = lastError;
    delete set.target;
    ended = structuredClone(set);
  });
  for (const id of removed) { failureSaid.forget(id); waitingSaid.forget(id); }
  if (ended) setEnded(ended);
  return { left: left.sort(), ended };
}

/** Run the ended set's hook once, after the write that ended it; a hook that throws is said and never undoes the end. */
function setEnded(set: SpaceActSet): void {
  try { setHooks.get(set.kind)?.onSetEnd(set); }
  catch (err) { log.error(`the end of the ${set.kind} set ${peerText(set.id)} could not run its follow-up: ${peerText(err)}`); }
}

// ── run ─────────────────────────────────────────────────────────────────────────────────────────────────────────

type Lane = SpaceActLane;
const laneOf = (kind: SpaceActKind): Lane => SPACE_ACT_KINDS[kind].lane;

interface Queued { start(): Promise<void>; abandon(): void }

const limiterOf = (): KeyedLimiter<string, Queued> => keyedLimiter<string, Queued>({
  concurrency: 1, bound: Number.MAX_SAFE_INTEGER,
  run: (_key, item) => item.start(),
  onError: (key, err) => log.error(`space act queue '${peerText(key)}': ${peerText(err)}`),
});

let spaceOrder = limiterOf();
let lanes = limiterOf();

const jobs = new Map<string, Promise<SpaceRoundSettled>>();
const waiters = new Map<string, number>();
const runningBySpace = new Map<string, number>();
let runningCount = 0;
let bodyRuns: Record<SpaceActKind, number> = perSpaceActKind(0);
const startedAt = new Map<string, { kind: SpaceActKind; localId: string; at: number }>();

const waitingSaid = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });
const failureSaid = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });
const slowSaid = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

const readEntry = (id: string): SpaceActEntry | undefined => getConfig().pendingSpaceActs?.find(e => e.id === id);

/** The entries on the live config — none before a config exists (a first-run instance, a scrape before setup, a shutdown then). */
const standingEntries = (): SpaceActEntry[] => (isConfigLoaded() ? getConfig().pendingSpaceActs ?? [] : []);

const result = (entry: SpaceActEntry | undefined, id: string, more: Partial<SpaceRoundSettled>): SpaceRoundSettled => ({
  entryId: id, ok: false, rounds: entry ? [...entry.rounds] : [],
  ...(entry ? { kind: entry.kind, localId: entry.localId, ...(entry.rounds[0] ? { roundId: entry.rounds[0].roundId } : {}) } : {}),
  ...more,
});

const interrupted = (entry: SpaceActEntry | undefined, id: string): SpaceRoundSettled =>
  result(entry, id, { ok: false, interrupted: true, error: 'shutting down; the act resumes after the next start' });

function setState(id: string, state: SpaceActState): void {
  if (readEntry(id)?.state === state) return;
  mutateConfig(cfg => { const e = cfg.pendingSpaceActs?.find(x => x.id === id); if (e) e.state = state; });
}

/** Run `fn` in `lane` when the lane is free; refused (and answered as interrupted) once shutdown closed the lanes. */
function inLane<T>(lane: Lane, fn: () => Promise<T>, onClosed: () => T): Promise<T> {
  return new Promise<T>(resolve => {
    const item: Queued = {
      start: () => fn().then(resolve, (err: unknown) => { log.error(`space act lane '${lane}': ${peerText(err)}`); resolve(onClosed()); }),
      abandon: () => resolve(onClosed()),
    };
    if (lanes.submit(lane, item) === 'refused') resolve(onClosed());
  });
}

/**
 * Run the act of entry `entryId` — or join its run when one is going. NEVER rejects: the answer says what happened. `waiter: true` says a
 * caller is waiting for the answer (a door), so the completion is not audited for it; the caller ends the wait with
 * {@link releaseSpaceActWaiter}. `via` names who started it, for the counter.
 */
export function runSpaceAct(entryId: string, opts: { waiter?: boolean; via?: string } = {}): Promise<SpaceRoundSettled> {
  // A member of a set whose kind has one body for the whole set runs as that set's lead: the body runs once, whichever member is asked.
  const asked = readEntry(entryId);
  if (asked && runsWholeSet(asked)) {
    const lead = leadOfSet(asked.setId!);
    if (lead && lead.id !== entryId) return runSpaceAct(lead.id, opts);
  }
  if (opts.waiter) waiters.set(entryId, (waiters.get(entryId) ?? 0) + 1);
  const running = jobs.get(entryId);
  if (running) return running;
  const entry = asked;
  if (!entry) return Promise.resolve(result(undefined, entryId, { ok: true }));
  if (closed) return Promise.resolve(interrupted(entry, entryId));
  const via = opts.via ?? 'door';
  // Every run, whoever started it (a door, the resume after a start, the tick), is background work of its space: a shutdown and a test
  // wait for it there. `jobs` stays the runner's own answer to "is this entry's run going", which a second start joins.
  const job = trackInBackground('space-act', entry.localId, new Promise<SpaceRoundSettled>(resolve => {
    const item: Queued = {
      start: () => runJob(entryId, via).then(resolve),
      abandon: () => resolve(interrupted(entry, entryId)),
    };
    if (spaceOrder.submit(entry.localId, item) === 'refused') resolve(interrupted(entry, entryId));
  }));
  jobs.set(entryId, job);
  void job.finally(() => { if (jobs.get(entryId) === job) jobs.delete(entryId); });
  return job;
}

/** A door that waited for an act has answered: a completion from now on is audited, because nobody is told of it. */
export function releaseSpaceActWaiter(entryId: string): void {
  const n = (waiters.get(entryId) ?? 0) - 1;
  if (n > 0) waiters.set(entryId, n); else waiters.delete(entryId);
}

async function runJob(id: string, via: string): Promise<SpaceRoundSettled> {
  let entry = readEntry(id);
  if (!entry) return result(undefined, id, { ok: true });
  try {
    await countersLoaded();
    for (;;) {
      if (closed) return interrupted(entry, id);
      // One body for the whole set acts on every member's space, so it waits for the transfers of every one of them.
      const spaces = runsWholeSet(entry) ? entriesOfSet(entry.setId!).map(e => e.localId) : [entry.localId];
      let drained: 'drained' | 'waiting' = 'drained';
      for (const localId of spaces) {
        if (await awaitSpaceTransfersDrained(localId, spaceActKnob('EXCHANGE_DRAIN_MS')) !== 'drained') { drained = 'waiting'; break; }
      }
      if (drained === 'drained') break;
      setState(id, 'draining');
      const { localId, kind } = entry;
      waitingSaid(id, () => log.info(`${kind} of '${peerText(localId)}' is waiting for transfer(s) of it to end`));
      entry = readEntry(id) ?? entry;
    }
    await hooks.afterDrain?.(entry);
  } catch (err) {
    return failed(id, entry, err, via);
  }
  const kind = entry.kind;
  return inLane(laneOf(kind), () => runBody(id, via), () => interrupted(readEntry(id), id));
}

async function runBody(id: string, via: string): Promise<SpaceRoundSettled> {
  // Read again: a rename's commit may have moved the space this act names while it waited.
  const entry = readEntry(id);
  if (!entry) return result(undefined, id, { ok: true });
  if (closed) return interrupted(entry, id);
  setState(id, 'running');
  const localId = entry.localId;
  runningBySpace.set(localId, (runningBySpace.get(localId) ?? 0) + 1);
  runningCount++;
  bodyRuns[entry.kind]++;
  startedAt.set(id, { kind: entry.kind, localId, at: Date.now() });
  try {
    const body = bodies.get(entry.kind);
    if (!body) throw new Error(`no body is defined for a space ${entry.kind}: its module was not loaded`);
    // In the act's scope (`space-act-scope.ts`): every write gate the body reaches lets this act's own writes pass, and every other act refuse.
    const outcome = await withinHousekeepingBound(() => withinSpaceActScope(id, () => body(contextFor(entry))), { opMs: spaceActKnob('SPACE_ACT_OP_MS') });
    if (!outcome.refusal && !outcome.failedFinally) await hooks.beforeComplete?.(readEntry(id) ?? entry);
    return complete(id, entry, outcome, via);
  } catch (err) {
    return failed(id, entry, err, via);
  } finally {
    runningCount = Math.max(0, runningCount - 1);
    const n = (runningBySpace.get(localId) ?? 1) - 1;
    if (n > 0) runningBySpace.set(localId, n); else runningBySpace.delete(localId);
    startedAt.delete(id);
  }
}

/**
 * The completion: ONE config write removes the entry (and, for a deletion that left the space gone, every other entry of that space),
 * forgets the receive marks its post-steps name and settles every round the removed entries cover. The hold lifts through this write
 * alone, so no exchange can be admitted between the last delete and the forget and write a pre-wipe mark back.
 */
function complete(id: string, entry: SpaceActEntry, outcome: SpaceActBodyOutcome, via: string): SpaceRoundSettled {
  // An input that is gone ends the act as a refusal does (the entry leaves, no post-step runs, nothing is retried), and is said as a failure.
  const refused = outcome.refusal !== undefined || outcome.failedFinally !== undefined;
  const spaceGone = entry.kind === 'delete' && !getConfig().spaces.some(s => s.id === entry.localId);
  // One body for the whole set: its completion is every member's, in this one write.
  const wholeSet = runsWholeSet(entry);
  let covered: SpaceActRound[] = entry.rounds;
  let setDone: SpaceActSet | undefined;
  mutateConfig(cfg => {
    if (!cfg.pendingSpaceActs) return;
    const self = cfg.pendingSpaceActs.find(e => e.id === id) ?? entry;
    covered = self.rounds;
    const leaving = cfg.pendingSpaceActs.filter(e => e.id === id || (spaceGone && e.localId === self.localId)
      || (wholeSet && !refused && e.setId === self.setId));
    const leavingIds = new Set(leaving.map(e => e.id));
    cfg.pendingSpaceActs = cfg.pendingSpaceActs.filter(e => !leavingIds.has(e.id));
    if (cfg.pendingSpaceActs.length === 0) delete cfg.pendingSpaceActs;
    if (refused) return;
    // A member of an act set: its space is done, with what its body reported; the last member to end ends the set in this same write.
    const set = self.setId ? cfg.spaceActSets?.find(s => s.id === self.setId && !s.endedAt) : undefined;
    if (set) {
      const at = new Date().toISOString();
      const done = { state: 'done' as const, completedAt: at, ...(outcome.report ? { report: outcome.report } : {}) };
      for (const e of leaving) if (e.setId === set.id) set.members[e.localId] = { ...done };
      if (!(cfg.pendingSpaceActs ?? []).some(e => e.setId === set.id)) {
        set.endedAt = at;
        set.outcome = 'completed';
        // What the kind's completion changes rides this write (a migrate's URI), and the set's target never outlives it.
        setHooks.get(set.kind)?.inCompletionWrite?.(cfg, set);
        delete set.target;
        setDone = structuredClone(set);
      }
    }
    // `forgetReceiveMarks` keeps its 5.x key and meaning (every mark); `forgetReceived` is a restore's (what was received only).
    for (const step of self.postSteps.forgetReceiveMarks ?? []) {
      const net = cfg.networks.find(n => n.id === step.networkId);
      if (net) forgetEveryMark(net, step.localSpaceId);
    }
    for (const step of self.postSteps.forgetReceived ?? []) {
      const net = cfg.networks.find(n => n.id === step.networkId);
      if (net) forgetWhatWasReceived(net, step.localSpaceId);
    }
    for (const e of leaving) {
      for (const r of e.rounds) {
        const net = cfg.networks.find(n => n.id === r.networkId);
        const round = net?.pendingRounds.find(x => x.roundId === r.roundId);
        if (net && round) spaceRounds!.settleSpaceAct(net, round, e.id === id && !outcome.absent ? 'completed' : 'absent');
      }
    }
  });
  afterCompletion(entry, outcome);
  if (outcome.failedFinally) {
    const { message, status } = outcome.failedFinally;
    counters?.spaceActsTotal.inc({ kind: entry.kind, via, outcome: 'failed' });
    log.error(peerText(message));
    // Its own completion row, with a failing status: nobody else is told, and a row that read as a success would be the lie.
    if (!waiters.has(id)) logAuditEntryInBackground({ ...internalAuditInput(completionRow(entry, id)), status });
    return result(entry, id, { ok: false, error: message, cause: new SpaceActInputFailure(message), rounds: covered });
  }
  if (refused) {
    return result(entry, id, { ok: false, refused: true, error: outcome.refusal!.message, cause: outcome.refusal, rounds: covered });
  }
  counters?.spaceActsTotal.inc({ kind: entry.kind, via, outcome: 'completed' });
  failureSaid.forget(id);
  waitingSaid.forget(id);
  if (setDone) setEnded(setDone);
  if (wholeSet) {
    // No completion row: a whole-set body moved what the audit log is written to (a migrate's database is no longer this one), so the
    // row would land where nobody reads it. The set's own end hook says what happened.
  } else if (!waiters.has(id) && covered.length === 0) {
    // Nobody is told of this completion — the door answered `queued`, or the act was resumed — so it is said in the audit log.
    // The kind is in the path, so a restore's per-space rows read apart from a wipe's or a deletion's.
    logInternalAudit(completionRow(entry, id, outcome.counts, outcome.auditFields));
  } else if (!waiters.has(id)) {
    // A passed round's act nobody is waiting for — a relay, gossip, the tick, or a door that already answered (X17, VR7): one entry
    // per round it carried out. The request a door is still waiting on is that door's route's own entry.
    for (const r of covered) auditRoundEffect(ROUND_SPACE_ACT_OPERATION, r.networkId, r.roundId, entry.localId);
  }
  return result(entry, id, {
    ok: true, rounds: covered,
    ...(outcome.counts ? { counts: outcome.counts } : {}),
    ...(outcome.removedHere !== undefined ? { removedHere: outcome.removedHere } : {}),
    ...(outcome.renamed ? { renamed: outcome.renamed } : {}),
  });
}

/**
 * Start the body's after-completion step once the completion write removed the entry, as background work of the act's space:
 * nobody awaits it, a test and a shutdown wait for it there. A failure, thrown or rejected, is said once and changes nothing.
 */
function afterCompletion(entry: SpaceActEntry, outcome: SpaceActBodyOutcome): void {
  const step = outcome.afterCompletion;
  if (!step) return;
  const said = (err: unknown): void => { log.error(`the ${entry.kind} of '${peerText(entry.localId)}' completed and its follow-up failed: ${peerText(err)}`); };
  // Registered before the act's run settles, so a wait for the run waits for its step; a throw becomes the rejection `said` takes.
  startInBackground('space-act', entry.localId, () => new Promise<void>(resolve => resolve(step())).catch(said));
}

/** The audit operation of an act with no round that completed after its door answered (or with no door at all). Declared beside the
 *  round effects (`networks/round-audit.ts`), which `audit/middleware.ts` re-exports without importing this module. */
export { SPACE_ACT_COMPLETED_OPERATION };

function failed(id: string, entry: SpaceActEntry, err: unknown, via: string): SpaceRoundSettled {
  if (closed) {
    // The store is closing under the body: nothing is recorded, and the entry resumes at once after the next start.
    counters?.spaceActsTotal.inc({ kind: entry.kind, via, outcome: 'interrupted' });
    log.info(`${entry.kind} of '${peerText(entry.localId)}' interrupted by shutdown; resumes after the next start`);
    return interrupted(entry, id);
  }
  try { hooks.afterBodyFailed?.(entry, err); } catch { /* a test hook does not change the failure */ }
  const attempts = (readEntry(id)?.attempts ?? entry.attempts) + 1;
  // An input failure is never retried (another attempt meets the same input): no `retryAt`, and the sentence says what ends it.
  const input = err instanceof SpaceActInputFailure;
  const retryAt = input ? undefined : new Date(Date.now() + backoffDelayMs(attempts - 1, 60_000, 3_600_000)).toISOString();
  const wholeSet = runsWholeSet(entry);
  if (wholeSet && input) {
    // One body for the whole set met an input it cannot act on: the set ends here, every hold lifts, and nothing it acted toward is kept.
    const sentence = `The ${entry.kind} of this instance ended without completing: ${err.message} Every space takes writes again.`;
    try { endSetAbandoned(entry.setId!, sentence); }
    catch (writeErr) { log.error(`the failed ${entry.kind} could not be ended: ${peerText(writeErr)}`); }
    counters?.spaceActsTotal.inc({ kind: entry.kind, via, outcome: 'failed' });
    log.error(`${peerText(sentence)} Cause: ${peerText(err)}`);
    return result(entry, id, { ok: false, error: sentence, cause: err });
  }
  const sentence = input
    ? `The ${entry.kind} of space '${entry.localId}' cannot complete: ${err.message} It is not retried; abandon it to lift the hold.`
    : wholeSet
      ? `The ${entry.kind} of this instance did not complete; it is retried automatically at ${retryAt}.`
      // A rename that stands in the way is something the operator can end, so the sentence says which.
      : `The ${entry.kind} of space '${entry.localId}' did not complete; it is retried automatically at ${retryAt}.${err instanceof SpaceHeldByRenameError ? ` ${err.message}` : ''}`;
  try {
    mutateConfig(cfg => {
      // One body for the whole set failed for every member alike, so every member carries the one retry clock and is due together.
      const failing = (cfg.pendingSpaceActs ?? []).filter(x => x.id === id || (wholeSet && x.setId === entry.setId));
      for (const e of failing) {
        e.attempts = attempts; e.state = 'owed'; e.lastError = sentence;
        if (retryAt) { e.retryAt = retryAt; delete e.needsAbandon; } else { delete e.retryAt; e.needsAbandon = true; }
      }
    });
  } catch (writeErr) {
    log.error(`the failed ${entry.kind} of '${peerText(entry.localId)}' could not be recorded as owed: ${peerText(writeErr)}`);
  }
  counters?.spaceActsTotal.inc({ kind: entry.kind, via, outcome: 'failed' });
  counters?.spaceActRetriesTotal.inc({ kind: entry.kind });
  // A failure on the store's side is said once, with its text, by the door or walk that answers it; this line names only the act then.
  failureSaid(id, () => log.error(isStoreSide(err) ? `${peerText(sentence)} The store failed it.` : `${peerText(sentence)} Cause: ${peerText(err)}`));
  return result(entry, id, { ok: false, error: sentence, cause: err, ...(retryAt ? { retryAt } : {}) });
}

function contextFor(entry: SpaceActEntry): SpaceActBodyContext {
  const what = `the ${entry.kind} of '${entry.localId}'`;
  return {
    entry,
    async deleteInBatches(collection, filter, remove) {
      const coll = getDb().collection<{ _id: unknown }>(collection);
      let total = 0;
      let lastDeleted = 0;
      for (;;) {
        let deleted: number | null;
        try {
          deleted = await withinTimeBound((async () => {
            const ids = (await coll.find(filter as never, { projection: { _id: 1 } }).sort({ _id: 1 })
              .limit(spaceActKnob('SPACE_ACT_BATCH')).toArray()).map(d => d._id);
            if (ids.length === 0) return null;
            await hooks.beforeBatch?.(collection, ids.length);
            const r = await remove(ids);
            await hooks.afterBatch?.(collection, ids.length);
            return r.deletedCount ?? 0;
          })(), spaceActKnob('SPACE_ACT_OP_MS'), `a batch of ${what} in ${collection}`);
        } catch (err) {
          // A bound that ended a batch after the one before it deleted something is progress, not failure: the batch runs again.
          if ((isTimeBoundEnded(err) || isWriteTimeout(err)) && lastDeleted > 0) {
            counters?.spaceActBatchesRetriedTotal.inc();
            lastDeleted = 0;
            continue;
          }
          throw err;
        }
        if (deleted === null) return total;
        total += deleted;
        lastDeleted = deleted;
      }
    },
    fileTree: (fn) => withinFsBound(async () => { await hooks.atFileTree?.(entry.localId); return fn(); },
      spaceActKnob('SPACE_ACT_FS_MS'), `the file tree of ${what}`),
    claimWait: (fn) => withinTimeBound(fn(), spaceActKnob('SPACE_ACT_CLAIM_MS'), `the media claims of ${what}`),
  };
}

// ── resume, retry, shutdown ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Is an act entry due to start at `now`: anything but an owed one whose `retryAt` is still ahead. The one answer to "may this act
 * start now" for the runner's resume and tick, the apply step, a door's repeat and a proposer's second click — written four times it
 * let a door start an act the tick was holding back, or hold back one the tick would have run. The act of a rename an admin ended is due whatever its
 * clock says, which can be an hour ahead: it closes its space until it has run once more ({@link renameActEnded}).
 */
export const spaceActDueAt = (e: SpaceActEntry, now: number): boolean =>
  e.state !== 'owed' || (!e.needsAbandon && (e.retryAt === undefined || Date.parse(e.retryAt) <= now || renameActEnded(getConfig(), e)));

/**
 * Run every entry on disk that is due, after listen, one walk over their spaces: each space isolated (a failure in one never stops the
 * others), a failure said through the shared reporter and LEFT owed. An entry interrupted by a shutdown is due at once; an owed one waits
 * for its `retryAt` (the tick takes it then).
 */
export async function resumeSpaceActs(now: number = Date.now()): Promise<void> {
  // What a kind left on disk that no standing act names (an import's spool) goes first, whatever is due: a start is when nothing runs.
  for (const [kind, sweep] of bootSweeps) {
    try { sweep(standingEntries().filter(e => e.kind === kind)); }
    catch (err) { log.error(`the start's sweep of what ${kind} acts left could not run: ${peerText(err)}`); }
  }
  const entries = standingEntries().filter(e => spaceActDueAt(e, now));
  if (entries.length === 0) return;
  // Each due space is held at once, in this turn, as the boot's work for it (`boot-resume-holds.ts`): the walk reaches a space after awaits.
  const { bySpace, reached, end } = holdBootResume(entries);
  try {
    await eachSpace('Resume of space acts', [...bySpace.keys()], async (spaceId) => {
      try {
        for (const id of bySpace.get(spaceId) ?? []) {
          const r = await runSpaceAct(id, { via: 'resume' });
          // An act that failed for good (its input is gone) has ended: its entry left, its failure is said by the completion, and the walk
          // must not report it as a space's failure "retried next cycle" (CI run 41329371938 said so of an import whose spool was gone).
          if (!r.ok && !r.interrupted && !r.refused && readEntry(id)) throw r.cause ?? new Error(r.error);
        }
      } finally { reached(spaceId); }
    }, { limit: bySpace.size, whileRenamed: true });
  } finally { end(); }
}

/** Start every owed entry whose `retryAt` has passed at `now` — the round-expiry tick's retry. Joins a run already going. */
export function retryOwedSpaceActs(now: number): Promise<SpaceRoundSettled[]> {
  const owed = standingEntries().filter(e => e.state === 'owed' && spaceActDueAt(e, now));
  return Promise.all(owed.map(e => runSpaceAct(e.id, { via: 'tick' })));
}

/**
 * Shutdown: refuse every new act and say what is left — registered, draining or running. Nothing waits; each entry is on disk and
 * resumes after the next start.
 */
export function closeSpaceActs(): { left: { kind: SpaceActKind; localId: string; entryId: string; state: string }[] } {
  closed = true;
  for (const item of [...spaceOrder.close(), ...lanes.close()]) item.abandon();
  const left = standingEntries().filter(e => e.state !== 'owed')
    .map(e => ({ kind: e.kind, localId: e.localId, entryId: e.id, state: e.state }));
  return { left };
}

/** Report every act running longer than `SLOW_SPACE_ACT_MS` — reported, never cut. */
export function reportSlowSpaceActs(now: number): void {
  for (const [id, s] of startedAt) {
    if (now - s.at < spaceActKnob('SLOW_SPACE_ACT_MS')) continue;
    slowSaid(id, () => log.warn(`${s.kind} of '${peerText(s.localId)}' has been running for ${Math.round((now - s.at) / 1000)}s`));
  }
}

// ── what the gauges and the stand-aside read ────────────────────────────────────────────────────────────────────

/**
 * A body for `localId` is in its lane NOW: of any kind, or of `kind` alone, and of the rename to `newId` alone. Asked with a kind, the space is the one the
 * act names today: a body goes on with a space whose rename it finished first.
 */
export function spaceActRunning(localId: string, kind?: SpaceActKind, newId?: string): boolean {
  if (kind === undefined) return (runningBySpace.get(localId) ?? 0) > 0;
  return [...startedAt].some(([id, started]) => started.kind === kind && (spaceOfAct(id) ?? started.localId) === localId
    && (newId === undefined || readEntry(id)?.newId === newId));
}

/** The space the act of entry `id` names today, or undefined when it has ended: a rename's commit gives every act of the space the new id. */
export const spaceOfAct = (id: string): string | undefined => readEntry(id)?.localId;

/** THE counter: bodies running now, every kind. */
export function spaceActsRunning(): number {
  return runningCount;
}
export { oldestOwedSpaceActSeconds, owedSpaceActCount, waitingSpaceActs } from './space-act-gauges.js';

// ── seams for tests ─────────────────────────────────────────────────────────────────────────────────────────────

/** Bodies the runner started since the last reopen, by kind — the REAL bodies, which is what "acted once" counts. */
export function spaceActBodyRuns(): Readonly<Record<SpaceActKind, number>> {
  return { ...bodyRuns };
}

export function setSpaceActKnobsForTest(k: Partial<SpaceActKnobs> | null): void {
  setSpaceActKnobs(k);
}

export function setSpaceActHooksForTest(h: Partial<SpaceActHooks> | null): void {
  hooks = h ? { ...h } : {};
}

/** An in-process boot keeps module state: reopen the runner, empty its queues, counts and the fence's counts. */
export function reopenSpaceActsForTest(): void {
  closed = false;
  leavingFor = null;
  spaceOrder.close();
  lanes.close();
  spaceOrder = limiterOf();
  lanes = limiterOf();
  jobs.clear();
  waiters.clear();
  runningBySpace.clear();
  runningCount = 0;
  startedAt.clear();
  bodyRuns = perSpaceActKind(0);
  resetSpaceTransfersForTest();
}
