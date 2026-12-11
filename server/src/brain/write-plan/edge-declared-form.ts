/**
 * An edge write in its DECLARED form (Q-767, D-75 row A3): what is stored for an edge written under an inverse name, or written backwards
 * under a symmetric label.
 *
 * ## What it prevents
 *
 * Owner, D-75: one stored edge per relationship. `owns` declares `inverseOf: 'ownedBy'` (Q-765), so `Fluffy ownedBy Mia` IS `Mia owns
 * Fluffy`; `marriedTo` is symmetric, so `Bob marriedTo Mia` IS a stored `Mia marriedTo Bob`. A write stored as sent keeps the relationship
 * twice, under two ids, and every later traversal reads it twice. A strict space refuses nothing for an inverse write: the write is
 * normalised, and the endpoint and functional rules judge the declared edge.
 *
 * ## The forgettable parts, kept here
 *
 * - **The end kinds swap with the ends.** An edge's id is the v5 of its triplet and its non-entity end kinds (`edgeIdFor`), so the
 *   normalised id equals the declared write's only when the kinds swap too (probe-id-and-older-reader.mjs: a fact-ended edge with its
 *   kinds kept derives another id).
 * - **Idempotent.** An inverse name can never be a label of the schema (Q-765 refuses it, the readings ignore it), so a declared edge
 *   normalises to itself: each planner entry may normalise what another already did.
 * - **No canonical reordering for a symmetric label.** The first write's orientation is stored; a reverse write lands on it
 *   ({@link convergedEdge}), found in the same read as the triplet (the planner's want carries both, one `$or`).
 *
 * Callers: the edge planner's four entries (`plan-edge.ts`) and the relabel (`updateEdgeById`). A sync arrival never comes here: it is
 * stored as the peer sent it (my instance is my data). `every-edge-identity-site-says-whether-it-normalises.test.js` holds every site
 * that derives or finds an edge identity to one of those words.
 */
import type { LabelReadings } from '@ythril-network/schema/internal';
import type { EdgeDoc } from '../../config/types.js';
import type { RefKind } from '../../config/types-knowledge.js';
import { edgeEndpointKind, foldEdgeKinds, storedEdgeKind } from '../entity-refs.js';
import { edgeIdFor } from '../edge-id.js';
import { identityStart, identityEnd } from '../edge-validity.js';

/*
 * The read set is named by the two lookups this module asks of it, never imported: `read-set.ts` sits in the server's largest import cycle,
 * and a leaf the planner imports must stay outside it (check-i-architecture-dependency-direction).
 */
/**
 * An edge identity as the read set keys it (`read-set.ts`'s `Triplet`, structurally): the start of the period is part of it (Q-879), the end rides
 * along for the functional count.
 */
export interface Triplet {
  from: string; to: string; label: string; fromKind?: RefKind | undefined; toKind?: RefKind | undefined;
  validFrom?: string | undefined; validUntil?: string | undefined;
}
/** What this module asks of a read set: the stored edge of an identity, and the one this batch deleted under it. */
interface StoredEdges { triplet(t: Triplet): EdgeDoc | null; deletedTriplet(t: Triplet): EdgeDoc | null }
/** A triplet's key: the edge's own id, as `read-set.ts`'s `tripletKey` derives it. */
const tripletKey = (t: Triplet): string => edgeIdFor(t.from, t.to, t.label, t.fromKind, t.toKind, t.validFrom);

/** The label and ends an edge write was SENT with, when it was stored in another form: what an answer says it normalised. */
export interface NormalisedFrom { readonly label: string; readonly from: string; readonly to: string }

/**
 * The part of an edge write this module reads and rewrites; the rest of the write rides along unchanged. The period (Q-877) is read, never rewritten:
 * its start is part of the identity (Q-879), and a write turned round keeps it.
 */
export interface EdgeEnds { from: string; to: string; label: string; opts?: { fromKind?: RefKind; toKind?: RefKind }; validFrom?: string | undefined; validUntil?: string | undefined }

/** An edge write in its declared form, and what it was sent as when that differs. */
export interface Declared<I extends EdgeEnds> { input: I; normalisedFrom?: NormalisedFrom }

const sentAs = (input: EdgeEnds): NormalisedFrom => ({ label: input.label, from: input.from, to: input.to });

/** `input` read from its other end under `label`: the ends and the end kinds swapped, every other field as written. */
function reversed<I extends EdgeEnds>(input: I, label: string): I {
  if (input.opts === undefined) return { ...input, from: input.to, to: input.from, label };
  const { fromKind, toKind, ...rest } = input.opts;
  const opts = { ...rest, ...(toKind !== undefined ? { fromKind: toKind } : {}), ...(fromKind !== undefined ? { toKind: fromKind } : {}) };
  return { ...input, from: input.to, to: input.from, label, opts };
}

/**
 * A STORED edge row read from its other end under `label`: its ends and end kinds swapped, every other field as stored. THE one turning of a row that
 * was stored under an inverse name before the declaration (`Fluffy ownedBy Bob` is `Bob owns Fluffy`), for the read set's count and the merge's alike,
 * so no two sites key a legacy row differently.
 */
export function turnedRound<E extends Pick<EdgeDoc, 'from' | 'to' | 'fromKind' | 'toKind'>>(e: E, label: string): E {
  const { fromKind, toKind, ...rest } = e;
  return { ...rest, from: e.to, to: e.from, label, ...(toKind ? { fromKind: toKind } : {}), ...(fromKind ? { toKind: fromKind } : {}) } as unknown as E;
}

/** A stored row as the declared edge it is: a row stored under an inverse name is turned round ({@link turnedRound}), any other row is itself. */
export function declaredRow<E extends Pick<EdgeDoc, 'from' | 'to' | 'label' | 'fromKind' | 'toKind'>>(readings: LabelReadings, row: E): E {
  const reading = readings.of(row.label);
  return reading?.flipped ? turnedRound(row, reading.stored) : row;
}

/**
 * The triplet an edge write names, as the read set keys it: with the start of its period in the stored form (Q-879, `identityStart`), so a batch's
 * want, read before the planner normalises the period, and the planner's own question key one edge alike. The end likewise, for the count.
 */
export const tripletOf = (input: EdgeEnds): Triplet => {
  const validFrom = identityStart(input.validFrom);
  const validUntil = identityEnd(input.validUntil);
  return {
    from: input.from, to: input.to, label: input.label, fromKind: input.opts?.fromKind, toKind: input.opts?.toKind,
    ...(validFrom !== undefined ? { validFrom } : {}), ...(validUntil !== undefined ? { validUntil } : {}),
  };
};

/** A triplet read from its other end: the ends and their kinds swapped, the period as it is. */
export function reverseTriplet(t: Triplet): Triplet {
  return {
    from: t.to, to: t.from, label: t.label, ...(t.toKind !== undefined ? { fromKind: t.toKind } : {}), ...(t.fromKind !== undefined ? { toKind: t.fromKind } : {}),
    ...(t.validFrom !== undefined ? { validFrom: t.validFrom } : {}), ...(t.validUntil !== undefined ? { validUntil: t.validUntil } : {}),
  };
}

/**
 * The declared form of an edge write: a write under an inverse name becomes the stored label with its ends and end kinds swapped
 * (`normalisedFrom` says what was sent); every other write is itself. Pure and idempotent.
 */
export function declaredEdge<I extends EdgeEnds>(readings: LabelReadings, input: I): Declared<I> {
  const reading = readings.of(input.label);
  if (!reading?.flipped) return { input };
  return { input: reversed(input, reading.stored), normalisedFrom: sentAs(input) };
}

/**
 * EVERY triplet one relationship can be stored under, `t` first: THE one answer to "where else is this edge", asked by every finder of a stored
 * edge (the planner's read, the relabel, a merge and its relink, SPARQL and the RDF import), so none can forget a spelling.
 *
 * Owner, D-75: one stored edge per relationship, and a duplicate that reached his data stays. A relationship is stored as (1) the declared
 * triplet; (2) for a symmetric label its reverse (`Bob marriedTo Mia` for `Mia marriedTo Bob`); (3) for a label with an inverse name, a row
 * stored under that name before the declaration (`Fluffy ownedBy Mia` for `Mia owns Fluffy`: ends and kinds swapped, label the inverse).
 * `t` may itself be any of them: it is first normalised to the declared triplet, so the answer is the same set whichever spelling asks.
 * A label the readings neither declare nor name as an inverse has one spelling, `t`.
 */
export function spellingsOf(readings: LabelReadings, t: Triplet): Triplet[] {
  // An edge whose ends or label are not even strings has no other spelling (the planner refuses it; a key built from it would throw first).
  if (typeof t.from !== 'string' || typeof t.to !== 'string' || typeof t.label !== 'string') return [t];
  const reading = readings.of(t.label);
  const declared: Triplet = reading?.flipped ? { ...reverseTriplet(t), label: reading.stored } : t;
  const out: Triplet[] = [t];
  const seen = new Set([tripletKey(t)]);
  const add = (x: Triplet): void => { const k = tripletKey(x); if (!seen.has(k)) { seen.add(k); out.push(x); } };
  add(declared);
  if (readings.of(declared.label)?.symmetric === true) add(reverseTriplet(declared));
  const inverse = readings.inverseNameOf(declared.label);
  if (inverse !== undefined) add({ ...reverseTriplet(declared), label: inverse });
  return out;
}

/** The triplets a write of `input` (declared) must read to find the edge it lands on: its own, then every other spelling of its relationship. */
export function tripletsToRead(readings: LabelReadings, input: EdgeEnds): Triplet[] {
  return spellingsOf(readings, tripletOf(input));
}

/**
 * The stored edge a declared write lands on, as the read set holds it (stored, or deleted earlier in this batch): its own triplet, or —
 * for a symmetric label whose own triplet is absent — its reverse, in which case the write takes the stored edge's orientation. The
 * read set must hold what {@link tripletsToRead} names (the planner's `edgeWant` asks it), so no read is added.
 */
export function convergedEdge<I extends EdgeEnds>(
  view: StoredEdges, input: I, readings: LabelReadings,
): { input: I; existing: EdgeDoc | null; normalisedFrom?: NormalisedFrom } {
  const [own, ...others] = tripletsToRead(readings, input);
  const existing = view.triplet(own!) ?? view.deletedTriplet(own!);
  if (existing) return { input, existing };
  for (const spelled of others) {
    const found = view.triplet(spelled) ?? view.deletedTriplet(spelled);
    // The write takes the stored row's orientation and, for a row under the inverse name, its label: it is judged as that row.
    if (found) return { input: reversed(input, spelled.label), existing: found, normalisedFrom: sentAs(input) };
  }
  return { input, existing: null };
}

/**
 * U9: a symmetric write whose reverse PASSED earlier in the same body (`sameBody`, planned and not stored, so it has no era to read and
 * {@link convergedEdge} cannot see it) takes that edge's orientation, so the body counts and writes one relationship once.
 */
export function convergedInBody<I extends EdgeEnds>(readings: LabelReadings, input: I, sameBody: readonly Triplet[]): Declared<I> {
  if (readings.of(input.label)?.symmetric !== true) return { input };
  const back = reverseTriplet(tripletOf(input));
  if (!sameBody.some(t => tripletKey(t) === tripletKey(back))) return { input };
  return { input: reversed(input, input.label), normalisedFrom: sentAs(input) };
}

/** What a relabel leaves an edge as: its ends, label and end kinds, and whether they were swapped to reach the declared form. */
export interface DeclaredRelabel {
  from: string; to: string; label: string; fromKind?: RefKind | undefined; toKind?: RefKind | undefined; swapped: boolean;
}

/**
 * What a patch of a stored edge leaves it as, in declared form. A patch that STATES an inverse name (`ownedBy` on a stored `Mia owns
 * Fluffy`) is the declared edge read from the other end: `(existing.to, existing.from, stored label)`, the kinds swapped (after the
 * patch's own kind corrections). A patch that states no label, or a declared one, leaves the ends as stored, and the kinds as the patch's
 * own corrections leave them (a kind-only patch is still the same edge for every guard decided from it): an unrelated edit of a row stored
 * under an inverse name (an older peer's) is not re-keyed.
 */
export function declaredRelabel(
  readings: LabelReadings,
  existing: Pick<EdgeDoc, 'from' | 'to' | 'label' | 'fromKind' | 'toKind'>,
  patch: { label?: string; fromKind?: RefKind; toKind?: RefKind },
): DeclaredRelabel {
  const reading = patch.label === undefined ? undefined : readings.of(patch.label);
  // The kinds the row is LEFT with: the patch's own corrections over the stored ones, swapped or not (the symmetric guard keys on them).
  const fromKind = patch.fromKind !== undefined ? storedEdgeKind(patch.fromKind) : existing.fromKind;
  const toKind = patch.toKind !== undefined ? storedEdgeKind(patch.toKind) : existing.toKind;
  if (!reading?.flipped) {
    return { from: existing.from, to: existing.to, label: patch.label ?? existing.label, fromKind, toKind, swapped: false };
  }
  return { from: existing.to, to: existing.from, label: reading.stored, fromKind: toKind, toKind: fromKind, swapped: true };
}

/**
 * What a relabel answers it normalised: the label the patch asked and the ends it asked it on, when that label is an inverse name and the
 * stored edge is therefore its declared form (`stored`, as the write left it, its ends swapped back). `undefined` for any other patch. Read
 * from the readings, never from a difference between the asked and the stored label, so a label the write spells otherwise is not taken
 * for a normalisation.
 */
export function relabelSentAs(
  readings: LabelReadings, askedLabel: string | undefined, stored: Pick<EdgeDoc, 'from' | 'to'>,
): NormalisedFrom | undefined {
  if (askedLabel === undefined || readings.of(askedLabel)?.flipped !== true) return undefined;
  return { label: askedLabel, from: stored.to, to: stored.from };
}

/**
 * Fold a swapped relabel's ends and kinds into an update's `$set`/`$unset` (the in-place write of a peer-authored edge, and what a
 * re-key carries): both ends set, both kinds restated so a side that became an entity end is unset (`foldEdgeKinds`).
 */
export function foldDeclaredEnds(relabel: DeclaredRelabel, $set: Record<string, unknown>, $unset: Record<string, unknown>): void {
  if (!relabel.swapped) return;
  $set['from'] = relabel.from;
  $set['to'] = relabel.to;
  for (const side of ['fromKind', 'toKind'] as const) { delete $set[side]; delete $unset[side]; }
  foldEdgeKinds({ fromKind: edgeEndpointKind(relabel.fromKind), toKind: edgeEndpointKind(relabel.toKind) }, $set, $unset);
}

/** An answer built from the stored edge, with a swapped relabel's ends and kinds: what the in-place write left. */
export function withDeclaredEnds<E extends Pick<EdgeDoc, 'from' | 'to' | 'fromKind' | 'toKind'>>(edge: E, relabel: DeclaredRelabel): E {
  if (!relabel.swapped) return edge;
  const out = { ...edge, from: relabel.from, to: relabel.to };
  delete out.fromKind; delete out.toKind;
  return { ...out, ...(relabel.fromKind ? { fromKind: relabel.fromKind } : {}), ...(relabel.toKind ? { toKind: relabel.toKind } : {}) };
}
