/**
 * How much bigger does a write of records make its space? The size that is asked for with `withRoom` (Q-982).
 *
 * ## Several callers, one way to count
 *
 * - {@link plansGrowth}: a write that is planned, so the record it leaves is known.
 * - {@link arrivalsGrowth}: a page of records from another member.
 * - {@link linkGrowth}: one link that is written on its own.
 * - {@link updateGrowth}: a patch that has read its record and settled its `$set` and `$unset`.
 * - {@link mergeGrowth}: a record that takes over what another one holds, which is deleted.
 * - {@link bodiesGrowth}: a request that is several writes (a record with its links and edges, a batch), before the first of them is planned.
 *
 * ## What it prevents
 *
 * - **A write that passes for less than it takes.** Beside what a record says, its space stores the text a search reads, which says it a second time, and a
 *   vector unless it is suppressed (`embeddingSuppressedFor`, the rule the queue asks). The one is most of a long record, the other of a short one. Often
 *   both are stored by a job after the write, so they are counted by what the record says ({@link wholeRecord}), never by what is stored of them yet.
 *   Where a size is not known it is taken too large, never too small.
 * - **A full space that refuses what it has room for.** A shorter text, the same request sent again, a vector computed anew: each takes the place of
 *   something stored. That is read by id, and only once the write does not fit without it.
 *
 * ## What it does not count
 *
 * What the instance derives beside the record (rows of the RDF index, a job in a queue), the names of an edge's two ends, with which its search text begins,
 * and the tombstones of what goes, those of the links and edges that get a new id in a merge among them. They are small, they are no reason to refuse, and
 * the next measurement of the space sees them. The same holds for the vector of a stored record whose job had failed: a write over it is taken to replace
 * one, and brings it.
 */
import type { LabelReadings } from '@ythril-network/schema/internal';
import { edgeIdFor } from '../brain/edge-id.js';
import { linkIdFor } from '../brain/link-id.js';
import { embeddingSuppressedFor } from '../brain/suppress-embeddings.js';
import { declaredEdge, tripletsToRead, type EdgeEnds } from '../brain/write-plan/edge-declared-form.js';
import type { WritePlan } from '../brain/write-plan/types.js';
import { getEmbeddingConfig } from '../config/loader.js';
import { LINK_INPUT_FIELDS, RECORD_COLLECTION, REF_KINDS, isRefKind, type DesiredLinks, type RecordType, type RefKind } from '../config/types-knowledge.js';
import { operationBytes } from '../db/one-command.js';
import { readStoredById } from '../db/read-by-id.js';
import { spaceCollection, type SpacePart } from '../db/space-collection.js';
import { labelReadingsOfEdgeTypes } from '../spaces/schema-closure-memo.js';
import { getSpaceMeta } from '../spaces/schema-validation.js';
import { DERIVED_LOCAL_FIELDS, LOCAL_ONLY_FIELDS } from '../sync/local-only-fields.js';
import { vectorBytes } from './derived-size.js';
import type { Amount, Growth } from './room-ledger.js';

type Fields = Readonly<Record<string, unknown>>;

/** The version and the position a planned record takes when it is written. */
const STAMP_BYTES = 100;
/** What a record holds beside the fields of a request: its id, author, times, version, position, schema stamp. */
const OWN_FIELDS_BYTES = 400;
const LINK_ROW_BYTES = 250;

const vectorOf = (spaceId: string, kind: RecordType, record: Fields): number => (
  embeddingSuppressedFor(spaceId, kind, record as Record<string, unknown>) ? 0 : vectorBytes(getEmbeddingConfig().dimensions));

/** The fields the text a search reads is made of, over all kinds (`brain/embed-text.ts`). */
const SEARCHED_FIELDS: ReadonlySet<string> = new Set(['name', 'type', 'title', 'status', 'label', 'fact', 'tags', 'description', 'properties']);

/** What that text takes: at least as much as the text itself, and the same for the same fields, so a write that changes none of them brings nothing. */
const searchedText = (record: Fields): number => operationBytes(Object.fromEntries(Object.entries(record).filter(([key]) => SEARCHED_FIELDS.has(key))));

/** What a record takes once everything is made of it that will be: what it says, the text a search reads, its vector. */
function wholeRecord(spaceId: string, kind: RecordType, record: Fields): number {
  const says = Object.fromEntries(Object.entries(record).filter(([key]) => !DERIVED_LOCAL_FIELDS.has(key)));
  return operationBytes(says) + searchedText(says) + vectorOf(spaceId, kind, says);
}

/** One row a write stores. Where a row stands under one of `ids` already, it takes the place of what `replaces` says of that one. */
interface Row {
  readonly collection: SpacePart;
  readonly ids: readonly string[];
  readonly bytes: number;
  readonly replaces: (stored: Fields) => number;
}

/** A row that takes the place of nothing. */
const newRow = (collection: SpacePart, bytes: number): Row => ({ collection, ids: [], bytes, replaces: () => 0 });

function growthOf(spaceId: string, rows: readonly Row[]): Growth {
  const mayBeStored = rows.filter(r => r.ids.length > 0);
  return {
    brain: rows.reduce((sum, r) => sum + r.bytes, 0),
    ...(mayBeStored.length > 0 ? { replaced: async () => ({ brain: await replacedBytes(spaceId, mayBeStored) }) } : {}),
  };
}

async function replacedBytes(spaceId: string, rows: readonly Row[]): Promise<number> {
  let bytes = 0;
  for (const collection of new Set(rows.map(r => r.collection))) {
    const here = rows.filter(r => r.collection === collection);
    const stored = await readStoredById<Record<string, unknown>>(spaceCollection(spaceId, collection), here.flatMap(r => r.ids), 'all');
    for (const r of here) {
      const id = r.ids.find(each => stored.has(each));
      if (id === undefined) continue;
      bytes += r.replaces(stored.get(id)!);
      stored.delete(id);   // a request may name one record twice: what is stored is replaced once
    }
  }
  return bytes;
}

const isFields = (value: unknown): value is Fields => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * What of `stored` a request takes the place of that names `fields`. Properties are joined with the stored ones, and a list may be: of those it is the keys
 * and the elements that are named.
 */
function placeTaken(stored: Fields, fields: Fields): Fields {
  return Object.fromEntries(Object.entries(fields).flatMap(([key, value]) => {
    const held = stored[key];
    if (held === undefined) return [];
    if (Array.isArray(value)) return [[key, Array.isArray(held) ? value.filter(each => held.includes(each)) : []]];
    if (key === 'properties' && isFields(value) && isFields(held)) return [[key, Object.fromEntries(Object.entries(held).filter(([name]) => name in value))]];
    return [[key, held]];
  }));
}

const linkRow = (from: string, fromKind: RefKind, to: string, toKind: RefKind, bytes: number): Row => (
  { collection: 'links', ids: [linkIdFor(from, fromKind, to, toKind)], bytes, replaces: () => bytes });

/** What one link brings that is written on its own. One that stands already brings nothing. */
export function linkGrowth(spaceId: string, from: string, fromKind: RefKind, to: string, toKind: RefKind): Growth {
  return growthOf(spaceId, [linkRow(from, fromKind, to, toKind, LINK_ROW_BYTES)]);
}

/** The link rows a plan names, as stored but for their stamp. */
function plannedLinkRows(p: WritePlan): Row[] {
  if (!p.links) return [];
  const { desired, fromKind, author } = p.links;
  return (Object.keys(desired) as RefKind[]).flatMap(toKind => (desired[toKind] ?? []).map(to => (
    linkRow(p.id, fromKind, to, toKind, operationBytes({ _id: linkIdFor(p.id, fromKind, to, toKind), spaceId: p.spaceId, from: p.id, fromKind, to, toKind, author })))));
}

/** What one insert or converge writes: its record and the link rows it names, and the bytes of them all. */
export function plannedWrites(p: WritePlan): { operations: number; bytes: number } {
  const links = plannedLinkRows(p);
  return { operations: 1 + links.length, bytes: recordBytes(p) + links.reduce((sum, l) => sum + l.bytes, 0) };
}

const recordBytes = (p: WritePlan): number => operationBytes(p.op === 'insert' ? p.doc : { $set: p.set ?? {}, $unset: p.unset ?? {} });

/** What `plans` bring together. A record that is deleted with them gives its room to the others. */
export function plansGrowth(spaceId: string, plans: readonly WritePlan[]): Growth {
  return growthOf(spaceId, plans.flatMap((p): Row[] => {
    const collection = RECORD_COLLECTION[p.kind];
    const whole = (record: Fields): number => wholeRecord(spaceId, p.kind, record);
    if (p.op === 'delete') return [newRow(collection, -whole(p.result))];
    if (p.op === 'insert') return [newRow(collection, whole(p.result) + STAMP_BYTES), ...plannedLinkRows(p)];
    return [{ collection, ids: [p.id], bytes: whole(p.result), replaces: whole }, ...plannedLinkRows(p)];
  }));
}

/** A record as another member sent it, whole: where it is stored, and its type, which decides about its vector (none for a link). */
export interface ArrivedRecord { readonly collection: SpacePart; readonly kind: RecordType | null; readonly doc: object }

/**
 * What records from another member bring. Each takes the place of the whole row that is stored under its id. What this instance adds to a row for itself (who
 * delivered it, its position) no member sends, and it is added to every arrival: so it counts alike on both sides, and a record of the same length brings
 * nothing. A full space would else hold back each of a member's updates.
 */
export function arrivalsGrowth(spaceId: string, records: readonly ArrivedRecord[]): Growth {
  return growthOf(spaceId, records.map(({ collection, kind, doc }): Row => {
    const whole = (record: Fields): number => {
      const sent = Object.fromEntries(Object.entries(record).filter(([key]) => !LOCAL_ONLY_FIELDS.has(key)));
      return STAMP_BYTES + (kind === null ? operationBytes(sent) : wholeRecord(spaceId, kind, sent));
    };
    const arrived = doc as Fields, id = textAt(arrived, '_id');
    return { collection, ids: id === undefined ? [] : [id], bytes: whole(arrived), replaces: whole };
  }));
}

/** What `plans` add to what is stored, with what they replace read at once: one number, for a caller that adds up more plans than it can keep. */
export async function plansAdd(spaceId: string, plans: readonly WritePlan[]): Promise<number> {
  const { brain = 0, replaced } = plansGrowth(spaceId, plans);
  return brain - ((await replaced?.())?.brain ?? 0);
}

/**
 * What a patch brings to the `stored` record with this `id` it was settled against, and the links it names. Below zero when it makes the record smaller. A
 * link it no longer names goes only after the record is written, so its room is not counted as free.
 */
export function updateGrowth(
  spaceId: string, kind: RecordType, id: string, stored: object, set: Fields, unset: Fields, links: DesiredLinks = {},
): Growth {
  const record = newRow(RECORD_COLLECTION[kind], updateAdds(spaceId, kind, stored as Fields, set, unset));
  if (kind === 'edge') return growthOf(spaceId, [record]);
  return growthOf(spaceId, [record, ...REF_KINDS.flatMap(toKind => (links[toKind] ?? []).map(to => linkRow(id, kind, to, toKind, LINK_ROW_BYTES)))]);
}

/** The record after the update less the record before it. */
function updateAdds(spaceId: string, kind: RecordType, before: Fields, set: Fields, unset: Fields): number {
  const after = Object.fromEntries(Object.entries({ ...before, ...set }).filter(([key]) => !(key in unset)));
  return wholeRecord(spaceId, kind, after) - wholeRecord(spaceId, kind, before);
}

/** What a merge brings: the `survivor` with what it takes over, less what it and the `absorbed` record are. What pointed at the one points at the other. */
export function mergeGrowth(spaceId: string, kind: RecordType, survivor: object, absorbed: object, set: Fields, unset: Fields): Growth {
  return { brain: updateAdds(spaceId, kind, survivor as Fields, set, unset) - wholeRecord(spaceId, kind, absorbed as Fields) };
}

/** A record as a request states it: `id` where it names one that may be stored. Its links and inline edges are in `body`, as every door takes them. */
export interface RequestedRecord { readonly kind: RecordType; readonly id?: string | undefined; readonly body: unknown }

const textAt = (record: Fields, key: string): string | undefined => (typeof record[key] === 'string' ? record[key] : undefined);

const kindAt = (record: Fields, key: string): RefKind | undefined => (isRefKind(record[key]) ? record[key] : undefined);

/** What a request says beside its record: where it goes, how it is written, what is linked with it. Its row holds none of it. */
const NOT_IN_THE_ROW: ReadonlySet<string> = new Set([
  'id', 'space', 'ttlDays', 'deleteFields', 'waitForEmbedding', 'checkDuplicates', 'checkContradictions', 'dupeThreshold', ...Object.values(LINK_INPUT_FIELDS),
]);

/** The record itself. */
function requestedRow(spaceId: string, kind: RecordType, ids: readonly string[], body: Fields): Row {
  const fields = Object.fromEntries(Object.entries(body).filter(([key]) => !NOT_IN_THE_ROW.has(key)));
  const says = (named: Fields): number => OWN_FIELDS_BYTES + operationBytes(named) + searchedText(named);
  const itsVector = vectorOf(spaceId, kind, fields);
  return {
    collection: RECORD_COLLECTION[kind], ids, bytes: says(fields) + itsVector,
    // The type decides about the vector, and a request may leave it out: then the stored one does.
    replaces: (stored) => says(placeTaken(stored, fields)) + itsVector + vectorOf(spaceId, kind, stored) - vectorOf(spaceId, kind, { ...stored, ...fields }),
  };
}

/**
 * An edge, in the form it is stored in, with the id of each spelling its relationship may be stored under: `Fluffy ownedBy Mia` takes the place of the
 * stored `Mia owns Fluffy`. One with an end that is still to be written, `from` or `to`, is new.
 */
function requestedEdge(spaceId: string, readings: LabelReadings, edge: Fields, from = textAt(edge, 'from'), fromKind = kindAt(edge, 'fromKind')): Row {
  const to = textAt(edge, 'to'), label = textAt(edge, 'label'), toKind = kindAt(edge, 'toKind');
  if (from === undefined || to === undefined || label === undefined) return requestedRow(spaceId, 'edge', [], edge);
  const ends: EdgeEnds = { from, to, label, opts: { ...(fromKind && { fromKind }), ...(toKind && { toKind }) }, validFrom: textAt(edge, 'validFrom') };
  const { input } = declaredEdge(readings, ends);
  const ids = tripletsToRead(readings, input).map(t => edgeIdFor(t.from, t.to, t.label, t.fromKind, t.toKind, t.validFrom));
  const says = Object.fromEntries(Object.entries(edge).filter(([key]) => key !== 'fromKind' && key !== 'toKind'));
  return requestedRow(spaceId, 'edge', ids, { ...says, from: input.from, to: input.to, label: input.label });
}

/** Several growths of one operation, as one. */
export function growthTogether(parts: readonly Growth[]): Growth {
  const sum = (sizes: readonly Partial<Amount>[]): Amount => ({
    files: sizes.reduce((n, s) => n + (s.files ?? 0), 0), brain: sizes.reduce((n, s) => n + (s.brain ?? 0), 0),
  });
  const replacing = parts.flatMap(p => (p.replaced ? [p.replaced] : []));
  return { ...sum(parts), replaced: async () => sum(await Promise.all(replacing.map(read => read()))) };
}

/** What a request of several writes brings: each record with its links and its inline edges. At most this much, since nothing of it is planned yet. */
export function bodiesGrowth(spaceId: string, records: readonly RequestedRecord[]): Growth {
  // One read of the schema for all edges of the request: each may resolve it anew.
  const readings = labelReadingsOfEdgeTypes(getSpaceMeta(spaceId)?.typeSchemas?.edge);
  return growthOf(spaceId, records.flatMap(({ kind, id, body }): Row[] => {
    if (!isFields(body)) return [];
    if (kind === 'edge') return [id === undefined ? requestedEdge(spaceId, readings, body) : requestedRow(spaceId, kind, [id], body)];
    const { edges, ...fields } = body;
    const rows = [requestedRow(spaceId, kind, id === undefined ? [] : [id], fields)];
    for (const toKind of REF_KINDS) {
      const named = fields[LINK_INPUT_FIELDS[toKind]];
      for (const to of Array.isArray(named) ? named : []) {
        rows.push(id === undefined ? newRow('links', LINK_ROW_BYTES) : linkRow(id, kind, String(to), toKind, LINK_ROW_BYTES));
      }
    }
    for (const edge of Array.isArray(edges) ? edges.filter(isFields) : []) {
      rows.push(id === undefined ? requestedRow(spaceId, 'edge', [], edge) : requestedEdge(spaceId, readings, edge, id, kind));
    }
    return rows;
  }));
}
