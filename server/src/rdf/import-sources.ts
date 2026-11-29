/**
 * The RDF import's source addresses (Q-967): which of a file's foreign subjects and ends a record of the space already holds as a source address
 * (`source-address.ts`), so a re-import converges onto the records the first import made and an edge lands on a record an earlier file brought.
 * Its own module so the act (`spaces/rdf-import-act.ts`) keeps one concern per pass.
 *
 * ## What it prevents
 *
 * - **A record minted twice.** A subject whose address one record holds, of the subject's kind, resolves to that record (`held`).
 * - **A guess between two records.** An address two records hold, or a holder of another kind, is a clash the translation answers whole
 *   (`source-address-held-twice`, `contradicting-kind`), naming the records.
 * - **An unbounded hold.** Only subjects a record holds are kept, so the maps grow with what was imported before, never with the file.
 */
import type { RecordKind } from './term-iri.js';
import { holdersOf, sourceAddressRefusal } from './source-address.js';

/** One record a subject or an end resolves to. */
export interface HeldRecord { kind: RecordKind; id: string }

/** What the index pass found of the file's foreign subjects. */
export interface SourceResolution {
  held: Map<string, HeldRecord>;
  clashes: Map<string, { code: 'source-address-held-twice' | 'contradicting-kind'; records: string[] }>;
}

export const newSourceResolution = (): SourceResolution => ({ held: new Map(), clashes: new Map() });

/** Whether a subject's key is a foreign address still to be looked up: an address, named by no record of the space, keepable, not yet resolved. */
export function isUnresolvedForeign(sources: SourceResolution, key: string, isIri: boolean, spaceAddress: unknown): boolean {
  return isIri && spaceAddress === null && sourceAddressRefusal(key) === null && !sources.held.has(key) && !sources.clashes.has(key);
}

/**
 * Look the window's foreign subjects up: each one a record holds is kept in `sources.held` and handed to `onResolved`; a clash goes to
 * `sources.clashes`; the rest (nobody holds them, or they clash) are answered, to be minted.
 */
export async function resolveForeignSubjects<T extends { key: string; kind: RecordKind }>(
  spaceId: string, foreign: readonly T[], sources: SourceResolution, onResolved: (r: { key: string } & HeldRecord) => void,
): Promise<T[]> {
  const holders = await holdersOf(spaceId, foreign.map(f => f.key));
  const fresh: T[] = [];
  for (const f of foreign) {
    const found = holders.get(f.key) ?? [];
    const one = found[0];
    if (found.length > 1) sources.clashes.set(f.key, { code: 'source-address-held-twice', records: found.map(h => h.id) });
    else if (one !== undefined && one.kind !== f.kind) sources.clashes.set(f.key, { code: 'contradicting-kind', records: [one.id] });
    else if (one !== undefined) {
      sources.held.set(f.key, { kind: one.kind, id: one.id });
      onResolved({ key: f.key, kind: one.kind, id: one.id });
      continue;
    }
    fresh.push(f);
  }
  return fresh;
}

/**
 * A node of a window's statement that names no record of the space: a subject resolved by the index pass is a record pass 2 must read
 * (`wants`); an object no subject of the file states is an end to look up (`ends`), when it is keepable.
 */
export function noteForeignNode(sources: SourceResolution, address: string, subjectOfFile: boolean, wants: HeldRecord[], ends: Set<string>): void {
  const held = sources.held.get(address);
  if (held) wants.push(held);
  else if (!subjectOfFile && sourceAddressRefusal(address) === null) ends.add(address);
}

export { sourceAddressRefusal };

/** The reader the translation asks a subject or an end by (`QuadsToOpsContext.held`): the subjects resolved, then the window's ends one record holds. */
export async function heldWithEnds(spaceId: string, sources: SourceResolution, ends: Iterable<string>): Promise<{ get(key: string): HeldRecord | undefined }> {
  const endHolders = new Map<string, HeldRecord>();
  for (const [address, found] of await holdersOf(spaceId, ends)) if (found.length === 1) endHolders.set(address, found[0]!);
  return { get: (key: string) => sources.held.get(key) ?? endHolders.get(key) };
}
