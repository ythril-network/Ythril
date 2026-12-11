/**
 * The edge identity index, its swap from the full unique index to the partial one, and the one question "may this space store a fork edge yet"
 * (Q-624, design rev 4 sections M2 and 5).
 *
 * ## What it prevents
 *
 * An edge's identity is `(from, to, label, fromKind, toKind)`, and one UNIQUE index holds it. A fork of an edge is the other peer's version of the SAME
 * relationship, so it carries the same five fields as its subject; a unique index that counts it refuses it as a duplicate (an E11000 nobody can explain).
 * The identity index is therefore PARTIAL, over rows whose `forkOf` is null or absent: a fork row (a string `forkOf`) is outside it, and the subject stays
 * the one holder of the identity. A query uses a partial index only when it names the predicate, so every identity reader names `forkOf: null`
 * (`brain/chosen-versions.ts`).
 *
 * A space built before this change holds the FULL index. Swapping one for the other must never leave a moment with no unique identity, so it is three steps,
 * each exported and each idempotent, and {@link ensurePartialEdgeIdentity} runs them in order:
 *
 *  1. {@link buildPartialEdgeIdentity}: build the partial index (`edge_identity_period`) BESIDE the earlier ones (the store allows two under different names). It
 *     cannot fail on data: the partial index covers a subset of rows the full one already holds unique, and is finer than the periodless one.
 *  2. {@link confirmPartialEdgeIdentity}: look. Only a `listIndexes` that shows it counts; a build that returned is not evidence.
 *  3. {@link dropFullEdgeIdentity}: drop the earlier unique identity indexes the partial one replaces: the full index (matched by KEY SHAPE and the absence
 *     of `partialFilterExpression`, never by name) and, since Q-879, the periodless partial one (below). It refuses while `{ from: 1 }` is not in the list:
 *     the full index served every `from`-prefixed read through its prefix, and the partial one serves only a read that names `forkOf: null`, so dropping
 *     before `{ from: 1 }` stands would leave the entity delete guard, the relink and the Brain lists scanning.
 *
 * ## The start of the period joined the identity (Q-879)
 *
 * Two periods of one relationship are two edges (owner decision D-84), so the identity is six fields now: the five and `validFrom`, which an edge
 * with no period indexes as null. The partial index over six fields has its own name (`edge_identity_period`) and replaces the five-field one
 * (`edge_identity`) by the same three steps: built beside it (it cannot fail on data: six fields are finer than five), confirmed, and the periodless
 * index dropped in step 3 with the full one. Until the owed job has swapped a space, a second period of one triplet is refused there as a duplicate, so a
 * write or an arriving page that carries a start waits for it ({@link edgeIdentityAdmitsPeriods}: `EdgeIdentityBuilding`).
 *
 * ## Readiness is read, never remembered
 *
 * {@link edgeIdentityAdmitsForks} is true only when `listIndexes` shows the partial index and no full unique one, and false on anything else, an error from
 * `listIndexes` included (it fails CLOSED). It is never kept in process memory: a restore recreates indexes, so a remembered "ready" is wrong after one.
 *
 * ## Who builds it
 *
 * A collection that is new or holds no edge is built here by `initSpace` through the declaration (`spaces/space-indexes.ts`, `buildEdgeIdentityIndex`),
 * under the declaration's `throw` policy: the swap is free on an empty collection, and a failure is a space with no unique edge identity, which does not
 * initialise. An existing collection with edges is the OWED JOB's (`spaces/edge-identity-owed.ts`), retried every tick, never a boot step and never the
 * background pass: its failure policy is "report, and the full index stands" - the space is never without a unique identity.
 */
import type { Document } from 'mongodb';
import { col } from '../db/mongo.js';
import { isNamespaceNotFound } from '../db/namespace-answers.js';
import { spaceCollection } from '../db/space-collection.js';

/**
 * The fields an edge's identity is made of, in the order the index and `edgeIdFor` read them: the triplet, the end kinds and the start of its period
 * (Q-879, owner decision D-84: two periods of one relationship are two edges). An edge with no start indexes `validFrom` as null, as an entity end
 * indexes its kind, so every edge stored before the start joined the identity keeps exactly the uniqueness it had.
 */
export const EDGE_IDENTITY_KEYS = Object.freeze({ from: 1, to: 1, label: 1, fromKind: 1, toKind: 1, validFrom: 1 } as const);

/**
 * The fields of the identity before the start joined it (Q-624 to Q-878): the full index and the first partial one (`edge_identity`) are over these.
 * A space that still holds either is swapped onto {@link EDGE_IDENTITY_INDEX} by the owed job; until then a second period of one triplet is refused.
 */
const PERIODLESS_IDENTITY_KEYS = Object.freeze({ from: 1, to: 1, label: 1, fromKind: 1, toKind: 1 } as const);

/**
 * The partial identity index: unique over the identity fields, over the rows whose `forkOf` is null or absent. Its own name, never the periodless
 * one's (`edge_identity`): the swap builds it BESIDE that index, and the store refuses two indexes under one name.
 */
export const EDGE_IDENTITY_INDEX = Object.freeze({
  keys: EDGE_IDENTITY_KEYS,
  options: Object.freeze({ name: 'edge_identity_period', unique: true, partialFilterExpression: Object.freeze({ forkOf: null }) }),
});

/** The plain `{ from: 1 }` index the swap waits for (see the module header, step 3). */
export const EDGE_FROM_INDEX = Object.freeze({ keys: Object.freeze({ from: 1 } as const), options: Object.freeze({}) });

export type ListedIndex = Document & { name?: string; key?: Record<string, unknown>; unique?: boolean; partialFilterExpression?: unknown };

const edgesOf = (spaceId: string): string => spaceCollection(spaceId, 'edges');

/** The collection's indexes, as the store lists them; a collection that does not exist has none. Anything else the store throws is thrown. */
async function listedIndexes(spaceId: string): Promise<ListedIndex[]> {
  try {
    return await col(edgesOf(spaceId)).listIndexes().toArray() as ListedIndex[];
  } catch (err) {
    if (isNamespaceNotFound(err)) return [];
    throw err;
  }
}

/** Is `ix` an index over exactly the fields of `keys` (any order, any options)? */
const overFields = (ix: ListedIndex, keys: Readonly<Record<string, 1>>): boolean => {
  const listed = Object.keys(ix.key ?? {});
  return listed.length === Object.keys(keys).length && listed.every(k => k in keys);
};

/** Is `ix` unique and partial on `{ forkOf: null }`? */
const partialOnForks = (ix: ListedIndex): boolean =>
  ix.unique === true && JSON.stringify(ix.partialFilterExpression) === JSON.stringify(EDGE_IDENTITY_INDEX.options.partialFilterExpression);

/** Is `ix` the partial identity index (the identity fields with the start, unique, `{ forkOf: null }`)? Matched by shape; the rollback tool drops it by this question. */
export const isPartialIdentity = (ix: ListedIndex): boolean => overFields(ix, EDGE_IDENTITY_KEYS) && partialOnForks(ix);

/**
 * Is `ix` the partial identity index of before the start joined it (five fields, unique, `{ forkOf: null }`: `edge_identity`, Q-624)? It refuses a
 * second period of one triplet, so the swap drops it once the index with the start is confirmed; the rollback tool drops it by this question.
 */
export const isPeriodlessPartialIdentity = (ix: ListedIndex): boolean => overFields(ix, PERIODLESS_IDENTITY_KEYS) && partialOnForks(ix);

/** The full unique identity index: five fields, unique, and no partial filter. Matched by shape, never by name. */
const isFullIdentity = (ix: ListedIndex): boolean => overFields(ix, PERIODLESS_IDENTITY_KEYS) && ix.unique === true && ix.partialFilterExpression === undefined;

/** Is `ix` the plain `{ from: 1 }` index? The rollback tool drops it by this question. */
export const isFromIndex = (ix: ListedIndex): boolean => {
  const keys = Object.keys(ix.key ?? {});
  return keys.length === 1 && keys[0] === 'from';
};

/** What the edges collection's indexes say about its identity. Throws what the store throws; {@link edgeIdentityAdmitsForks} is the one that fails closed. */
export async function edgeIdentityState(spaceId: string): Promise<{ partial: boolean; periodless: boolean; full: boolean; from: boolean }> {
  const indexes = await listedIndexes(spaceId);
  return {
    partial: indexes.some(isPartialIdentity), periodless: indexes.some(isPeriodlessPartialIdentity),
    full: indexes.some(isFullIdentity), from: indexes.some(isFromIndex),
  };
}

/**
 * Is the swap owed on this space: anything but the partial index with the start alone (the full index, or the periodless partial one, still
 * standing, or no partial index at all). What the owed job asks of every space every tick (`edge-identity-owed.ts`).
 */
export const edgeIdentitySwapOwed = (s: { partial: boolean; periodless: boolean; full: boolean }): boolean => !s.partial || s.full || s.periodless;

/**
 * May this space store a fork edge: a partial identity index stands (with the start, or the periodless one: a fork row is outside both) and no
 * full unique one does. Read from `listIndexes` on every ask and false on any failure to read (fails closed). One `listIndexes` per call, under the caller's bound.
 */
export async function edgeIdentityAdmitsForks(spaceId: string): Promise<boolean> {
  try {
    const s = await edgeIdentityState(spaceId);
    return (s.partial || s.periodless) && !s.full;
  } catch {
    return false;
  }
}

/**
 * May this space store an edge that carries a start (Q-879): the partial index WITH the start stands, and no earlier unique identity index (the
 * full one, the periodless partial one) is left to refuse a second period of one triplet as a duplicate. Read from `listIndexes` on every ask and false
 * on any failure to read, as {@link edgeIdentityAdmitsForks} is: the swap is {@link edgeIdentitySwapOwed}'s question answered the other way. A write or
 * an arriving page that carries a start waits for it (`EdgeIdentityBuilding`), since the store's duplicate key would be answered as a lost race.
 */
export async function edgeIdentityAdmitsPeriods(spaceId: string): Promise<boolean> {
  try {
    return !edgeIdentitySwapOwed(await edgeIdentityState(spaceId));
  } catch {
    return false;
  }
}

/** Step 1: build the partial identity index beside the full one. Idempotent. The one `createIndex` of the swap. */
export async function buildPartialEdgeIdentity(spaceId: string): Promise<void> {
  await col(edgesOf(spaceId)).createIndex({ ...EDGE_IDENTITY_INDEX.keys }, { ...EDGE_IDENTITY_INDEX.options });
}

/** Step 2: confirm the partial identity index from `listIndexes`. Throws when it is absent, so the next step never runs on the strength of a call that returned. */
export async function confirmPartialEdgeIdentity(spaceId: string): Promise<void> {
  const s = await edgeIdentityState(spaceId);
  if (!s.partial) throw new Error(`the partial edge identity index (${EDGE_IDENTITY_INDEX.options.name}) is not in the index list of ${edgesOf(spaceId)} after its build; the full index is kept`);
}

/**
 * Step 3: drop the identity indexes the partial one with the start replaces: the full unique index and the periodless partial one (Q-879). Refuses
 * (throws, drops nothing) until the partial index is confirmed, and drops the full one only once `{ from: 1 }` stands (the periodless partial index
 * served no read the new one does not). Nothing to drop is a done step: the swap of a collection that never had either ends here.
 */
export async function dropFullEdgeIdentity(spaceId: string): Promise<void> {
  const indexes = await listedIndexes(spaceId);
  const full = indexes.filter(isFullIdentity);
  const periodless = indexes.filter(isPeriodlessPartialIdentity);
  if (full.length === 0 && periodless.length === 0) return;
  if (!indexes.some(isPartialIdentity)) throw new Error(`the earlier edge identity index of ${edgesOf(spaceId)} is kept: the partial one (${EDGE_IDENTITY_INDEX.options.name}) is not confirmed`);
  if (full.length > 0 && !indexes.some(isFromIndex)) throw new Error(`the full edge identity index of ${edgesOf(spaceId)} is kept: { from: 1 } does not stand, and every read by 'from' would scan once the full index is gone`);
  for (const ix of [...full, ...periodless]) await col(edgesOf(spaceId)).dropIndex(String(ix.name));
}

/** The swap: build beside, confirm, drop the full one. Each step is idempotent, so a swap that stopped anywhere is finished by running it again. */
export async function ensurePartialEdgeIdentity(spaceId: string): Promise<void> {
  await buildPartialEdgeIdentity(spaceId);
  await confirmPartialEdgeIdentity(spaceId);
  await dropFullEdgeIdentity(spaceId);
}

/** Does the edges collection hold no row at all: the case where the swap is free. */
export async function edgesHoldNoRow(spaceId: string): Promise<boolean> {
  return (await col(edgesOf(spaceId)).findOne({}, { projection: { _id: 1 } })) === null;
}

/** Does a unique identity index of any kind stand (the full one, the periodless partial one, or the partial one with the start)? Throws what the store throws. */
export async function someEdgeIdentityStands(spaceId: string): Promise<boolean> {
  const s = await edgeIdentityState(spaceId);
  return s.partial || s.periodless || s.full;
}
