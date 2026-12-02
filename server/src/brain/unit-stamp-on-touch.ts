/**
 * The unit companions a write owes the record it rewrites (Q-1002, design D1): a record whose stamp is older than the space's usual unit holds its
 * unit-less quantities in the unit of ITS era (`spaces/unitless-unit.ts`); a writer that rewrites it writes that unit beside each such value, in the
 * same update, unless the write itself sets the value or its unit (then the caller wrote in the new meaning).
 *
 * ## What it prevents
 *
 * A conforming update moves the record's stamp to the current fingerprint, and the conversion run reads only records that do not carry it: an edit
 * of the description between a unit change and the run would take `300` (written under kg) out of the run, and it would silently mean 300 g. Every
 * writer that rewrites a stored record asks this function before `recordAfterPatch`, so the schema check, the stamp and `_converted` all judge the
 * record with its units: `every-typed-record-writer-states-its-converted-value.test.js` holds each writer to it.
 *
 * Cost: nothing unless the record's stamp is not the current fingerprint and its type marks a quantity; then one memoised snapshot lookup.
 */
import type { KnowledgeType } from '../config/types.js';
import { eraResolverFor, type EraPair } from '../spaces/unitless-unit.js';

/** What a writer applies: the whole `properties` to set (the write's own, or the stored ones, with the owed units), or `null`; and the record as it means. */
export interface OwedUnits {
  /** The properties the write sets, whole (writers `$set` properties whole), with each owed unit companion; `null` when none is owed. */
  readonly properties: Record<string, unknown> | null;
  /** The stored record with every era unit applied: what the record says, whatever the patch does. */
  readonly meant: object;
}

/**
 * The unit companions `stored` (a record of `kind` in `spaceId`) owes, judged under `write` (the pair the writer's check uses). `setProperties` is
 * the whole properties the write sets (or `undefined` when it sets none); `named` the properties the write's caller set or removed itself.
 */
export async function owedUnitSet(
  spaceId: string, write: EraPair, kind: KnowledgeType, stored: object,
  setProperties: Readonly<Record<string, unknown>> | undefined, named: readonly string[],
): Promise<OwedUnits> {
  const era = (await eraResolverFor(spaceId, write, kind, [stored]))(stored);
  const storedProps = ((stored as { properties?: unknown }).properties ?? {}) as Record<string, unknown>;
  const keys = Object.keys(era);
  if (keys.length === 0) return { properties: null, meant: stored };
  const meant = { ...stored, properties: { ...storedProps, ...Object.fromEntries(keys.map(p => [`${p}@unit`, era[p]!])) } };
  const left: Record<string, unknown> = { ...(setProperties ?? storedProps) };
  let owed = false;
  for (const p of keys) {
    // The caller set the value or its unit, or removed it: what it wrote is in the new meaning.
    if (named.includes(p) || named.includes(`${p}@unit`)) continue;
    const value = left[p];
    if (typeof value !== 'number' || !Number.isFinite(value) || Object.hasOwn(left, `${p}@unit`)) continue;
    left[`${p}@unit`] = era[p];
    owed = true;
  }
  return { properties: owed ? left : null, meant };
}

/** The property names a caller's patch sets (`properties`) or removes (`deleteFields` paths `properties.<p>`): what {@link owedUnitSet} leaves to it. */
export function namedByPatch(properties: Readonly<Record<string, unknown>> | undefined, deleteFieldsPaths: readonly string[] | undefined): string[] {
  return [...Object.keys(properties ?? {}), ...(deleteFieldsPaths ?? []).filter(p => p.startsWith('properties.')).map(p => p.slice('properties.'.length))];
}
