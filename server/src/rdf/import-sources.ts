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
 * - **Two records one fresh address.** An address no record holds, stated by two subjects of one file (`owl:sameAs`), is claimed by the first
 *   in the run and refused to the second (`source-address-held-twice`, naming both); the claims persist across the run's windows ({@link SourceResolution.claim}).
 * - **An uncharged hold.** The maps grow with every subject of the file that a record already holds (a re-import holds one entry per subject), so
 *   each entry is charged to the import's one meter when it is made ({@link holdAddress}, {@link clashAddress}), beside the index entry of the same
 *   subject; a file whose holds the room cannot take is refused as every other holder of the import is.
 */
import type { RecordKind } from './term-iri.js';
import { holdersOf, sourceAddressRefusal } from './source-address.js';
import { SOURCE_ENTRY_BYTES, textBytes, type ImportMemoryMeter } from './import-memory.js';

/** One record a subject or an end resolves to. */
export interface HeldRecord { kind: RecordKind; id: string }

/** An address the translation answers whole: its code and the stored records it names. */
export interface SourceClash { code: 'source-address-held-twice' | 'contradicting-kind'; records: string[] }

/**
 * What the index pass found of the file's foreign subjects. The maps are private and written through {@link hold}, {@link clash} and {@link claim} alone, which
 * charge the import's meter first (a refusal at the room leaves nothing kept), so no caller can add an entry the room does not know of.
 */
export class SourceResolution {
  readonly #held = new Map<string, HeldRecord>();
  readonly #clashes = new Map<string, SourceClash>();
  readonly #claims = new Map<string, string>();
  constructor(readonly meter: ImportMemoryMeter) {}

  /** The record a subject or an end was resolved to, if any. */
  heldBy(address: string): HeldRecord | undefined { return this.#held.get(address); }
  /** The clash an address was answered whole by, if any. */
  clashOf(address: string): SourceClash | undefined { return this.#clashes.get(address); }
  /** The clashes, as the translation reads them (`QuadsToOpsContext.clashes`). */
  get clashes(): Pick<ReadonlyMap<string, SourceClash>, 'get'> { return this.#clashes; }

  /** Keep `address` as held by `record`, charging the entry to the import's meter. */
  hold(address: string, record: HeldRecord): void {
    if (!this.#held.has(address)) this.meter.charge(SOURCE_ENTRY_BYTES + textBytes(address) + textBytes(record.id));
    this.#held.set(address, record);
  }

  /**
   * The run's claim on a source address no record holds yet: the first record to state it keeps it, a second one is told who has it. One entry per
   * address kept, charged to the import's meter like a held one, and kept across the windows of the run (this object is the run's), so two subjects
   * of one file that state one fresh address are refused whichever windows they fall in.
   *
   * @returns the id of the OTHER record that claimed `address` first, or undefined when `record` holds the claim (made now, or restated)
   */
  claim(address: string, record: string): string | undefined {
    const first = this.#claims.get(address);
    if (first !== undefined) return first === record ? undefined : first;
    this.meter.charge(SOURCE_ENTRY_BYTES + textBytes(address) + textBytes(record));
    this.#claims.set(address, record);
    return undefined;
  }

  /** Keep `address` as one the translation answers whole, charging the entry and the records it names to the import's meter. */
  clash(address: string, clash: SourceClash): void {
    if (!this.#clashes.has(address)) this.meter.charge(SOURCE_ENTRY_BYTES + textBytes(address) + clash.records.reduce((n, id) => n + textBytes(id), 0));
    this.#clashes.set(address, clash);
  }
}

export const newSourceResolution = (meter: ImportMemoryMeter): SourceResolution => new SourceResolution(meter);

/** Whether a subject's key is a foreign address still to be looked up: an address, named by no record of the space, keepable, not yet resolved. */
export function isUnresolvedForeign(sources: SourceResolution, key: string, isIri: boolean, spaceAddress: unknown): boolean {
  return isIri && spaceAddress === null && sourceAddressRefusal(key) === null && sources.heldBy(key) === undefined && sources.clashOf(key) === undefined;
}

/**
 * Look the window's foreign subjects up: each one a record holds is kept (`sources.hold`) and handed to `onResolved`; a clash is kept
 * (`sources.clash`); the rest (nobody holds them, or they clash) are answered, to be minted.
 */
export async function resolveForeignSubjects<T extends { key: string; kind: RecordKind }>(
  spaceId: string, foreign: readonly T[], sources: SourceResolution, onResolved: (r: { key: string } & HeldRecord) => void,
): Promise<T[]> {
  const holders = await holdersOf(spaceId, foreign.map(f => f.key));
  const fresh: T[] = [];
  for (const f of foreign) {
    const found = holders.get(f.key) ?? [];
    const one = found[0];
    if (found.length > 1) sources.clash(f.key, { code: 'source-address-held-twice', records: found.map(h => h.id) });
    else if (one !== undefined && one.kind !== f.kind) sources.clash(f.key, { code: 'contradicting-kind', records: [one.id] });
    else if (one !== undefined) {
      sources.hold(f.key, { kind: one.kind, id: one.id });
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
  const held = sources.heldBy(address);
  if (held) wants.push(held);
  else if (!subjectOfFile && sourceAddressRefusal(address) === null) ends.add(address);
}

export { sourceAddressRefusal };

/** The reader the translation asks a subject or an end by (`QuadsToOpsContext.held`): the subjects resolved, then the window's ends one record holds. */
export async function heldWithEnds(spaceId: string, sources: SourceResolution, ends: Iterable<string>): Promise<{ get(key: string): HeldRecord | undefined }> {
  const endHolders = new Map<string, HeldRecord>();
  for (const [address, found] of await holdersOf(spaceId, ends)) {
    if (found.length === 1) endHolders.set(address, found[0]!);
    // An address two records already hold is one no statement may name as a holder's (`owl:sameAs` would make a third): answered as a clash.
    else if (found.length > 1) sources.clash(address, { code: 'source-address-held-twice', records: found.map(h => h.id) });
  }
  return { get: (key: string) => sources.heldBy(key) ?? endHolders.get(key) };
}
