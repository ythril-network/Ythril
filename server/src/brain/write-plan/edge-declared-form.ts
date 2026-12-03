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

/*
 * The read set is named by the two lookups this module asks of it, never imported: `read-set.ts` sits in the server's largest import cycle,
 * and a leaf the planner imports must stay outside it (check-i-architecture-dependency-direction).
 */
/** An edge identity as the read set keys it (`read-set.ts`'s `Triplet`, structurally). */
export interface Triplet { from: string; to: string; label: string; fromKind?: RefKind | undefined; toKind?: RefKind | undefined }
/** What this module asks of a read set: the stored edge of an identity, and the one this batch deleted under it. */
interface StoredEdges { triplet(t: Triplet): EdgeDoc | null; deletedTriplet(t: Triplet): EdgeDoc | null }
/** A triplet's key: the edge's own id, as `read-set.ts`'s `tripletKey` derives it. */
const tripletKey = (t: Triplet): string => edgeIdFor(t.from, t.to, t.label, t.fromKind, t.toKind);

/** The label and ends an edge write was SENT with, when it was stored in another form: what an answer says it normalised. */
export interface NormalisedFrom { readonly label: string; readonly from: string; readonly to: string }

/** The part of an edge write this module reads and rewrites; the rest of the write rides along unchanged. */
export interface EdgeEnds { from: string; to: string; label: string; opts?: { fromKind?: RefKind; toKind?: RefKind } }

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

/** The triplet an edge write names, as the read set keys it. */
export const tripletOf = (input: EdgeEnds): Triplet =>
  ({ from: input.from, to: input.to, label: input.label, fromKind: input.opts?.fromKind, toKind: input.opts?.toKind });

/** A triplet read from its other end. */
export function reverseTriplet(t: Triplet): Triplet {
  return { from: t.to, to: t.from, label: t.label, ...(t.toKind !== undefined ? { fromKind: t.toKind } : {}), ...(t.fromKind !== undefined ? { toKind: t.fromKind } : {}) };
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

/** The triplets a write of `input` (declared) must read to find the edge it lands on: its own, and its reverse for a symmetric label. */
export function tripletsToRead(readings: LabelReadings, input: EdgeEnds): Triplet[] {
  const own = tripletOf(input);
  const back = reverseTriplet(own);
  return readings.of(input.label)?.symmetric === true && tripletKey(back) !== tripletKey(own) ? [own, back] : [own];
}

/**
 * The stored edge a declared write lands on, as the read set holds it (stored, or deleted earlier in this batch): its own triplet, or —
 * for a symmetric label whose own triplet is absent — its reverse, in which case the write takes the stored edge's orientation. The
 * read set must hold what {@link tripletsToRead} names (the planner's `edgeWant` asks it), so no read is added.
 */
export function convergedEdge<I extends EdgeEnds>(
  view: StoredEdges, input: I, readings: LabelReadings,
): { input: I; existing: EdgeDoc | null; normalisedFrom?: NormalisedFrom } {
  const [own, back] = tripletsToRead(readings, input);
  const existing = view.triplet(own!) ?? view.deletedTriplet(own!);
  if (existing || back === undefined) return { input, existing };
  const reverse = view.triplet(back) ?? view.deletedTriplet(back);
  return reverse ? { input: reversed(input, input.label), existing: reverse, normalisedFrom: sentAs(input) } : { input, existing: null };
}

/**
 * U9: a symmetric write whose reverse PASSED earlier in the same body (`sameBody`, planned and not stored, so it has no era to read and
 * {@link convergedEdge} cannot see it) takes that edge's orientation, so the body counts and writes one relationship once.
 */
export function convergedInBody<I extends EdgeEnds>(readings: LabelReadings, input: I, sameBody: readonly Triplet[]): Declared<I> {
  const [, back] = tripletsToRead(readings, input);
  if (back === undefined || !sameBody.some(t => tripletKey(t) === tripletKey(back))) return { input };
  return { input: reversed(input, input.label), normalisedFrom: sentAs(input) };
}

/** What a relabel leaves an edge as: its ends, label and end kinds, and whether they were swapped to reach the declared form. */
export interface DeclaredRelabel {
  from: string; to: string; label: string; fromKind?: RefKind | undefined; toKind?: RefKind | undefined; swapped: boolean;
}

/**
 * What a patch of a stored edge leaves it as, in declared form. A patch that STATES an inverse name (`ownedBy` on a stored `Mia owns
 * Fluffy`) is the declared edge read from the other end: `(existing.to, existing.from, stored label)`, the kinds swapped (after the
 * patch's own kind corrections). A patch that states no label, or a declared one, leaves the ends and kinds as stored: an unrelated
 * edit of a row stored under an inverse name (an older peer's) is not re-keyed.
 */
export function declaredRelabel(
  readings: LabelReadings,
  existing: Pick<EdgeDoc, 'from' | 'to' | 'label' | 'fromKind' | 'toKind'>,
  patch: { label?: string; fromKind?: RefKind; toKind?: RefKind },
): DeclaredRelabel {
  const reading = patch.label === undefined ? undefined : readings.of(patch.label);
  if (!reading?.flipped) {
    return { from: existing.from, to: existing.to, label: patch.label ?? existing.label, fromKind: existing.fromKind, toKind: existing.toKind, swapped: false };
  }
  const fromKind = patch.fromKind !== undefined ? storedEdgeKind(patch.fromKind) : existing.fromKind;
  const toKind = patch.toKind !== undefined ? storedEdgeKind(patch.toKind) : existing.toKind;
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
