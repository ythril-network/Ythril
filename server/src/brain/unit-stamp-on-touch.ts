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
import { eraResolverFor, UNFINISHED_RUN, type EraPair } from '../spaces/unitless-unit.js';
import type { LandedEra } from './converted-values.js';

/**
 * The era of a stored row as the writers' landing reads it (`foldConvertedAtLanding`, the orphan keep's `convertedOpNow`): the row's own era
 * under `write`, by its stamp, with the unfinished run as the fallback; a constant per row, since the update may move the row's stamp.
 */
export function landedEraOf(spaceId: string, write: EraPair, kind: KnowledgeType): LandedEra {
  return async (landed) => {
    const own = (await eraResolverFor(spaceId, write, kind, [landed], UNFINISHED_RUN))(landed);
    return () => own;
  };
}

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
  // Q6: a row with no era of its own (no stamp, a snapshot only fetched) takes the unfinished run's step unit when it landed at or below its floor.
  const era = (await eraResolverFor(spaceId, write, kind, [stored], UNFINISHED_RUN))(stored);
  const storedProps = ((stored as { properties?: unknown }).properties ?? {}) as Record<string, unknown>;
  const keys = Object.keys(era);
  const meant = meantRecord(stored, era);
  if (keys.length === 0) return { properties: null, meant };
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

/**
 * `stored` as it means under its era (`era`, from `eraResolverFor`): each unit-less quantity with the unit it is in written beside it. `stored` itself
 * when the era is empty. The one spelling of "the record as it means": the writers (through {@link owedUnitSet}) and the run's pre-check read it.
 */
export function meantRecord<T extends object>(stored: T, era: Readonly<Record<string, string>>): T {
  const keys = Object.keys(era);
  if (keys.length === 0) return stored;
  const storedProps = ((stored as { properties?: unknown }).properties ?? {}) as Record<string, unknown>;
  return { ...stored, properties: { ...storedProps, ...Object.fromEntries(keys.map(p => [`${p}@unit`, era[p]!])) } };
}

/**
 * {@link owedUnitSet} for a planner's converge, asked BEFORE its schema check: the owed units are folded into the converge's stated fields
 * (`folded.data.properties`, which its `$set` spreads), and the answer is the stored record as it means, which the check classifies against, so a
 * bound the stamp exposes is pre-existing and the record judged is the record written. `existing` `null` (an insert) answers `null`.
 */
export async function owedUnitsOfConverge<T extends object>(
  spaceId: string, write: EraPair, kind: KnowledgeType, existing: T | null,
  folded: { readonly data: Record<string, unknown>; readonly unset: Readonly<Record<string, unknown>> }, named: readonly string[],
): Promise<T | null> {
  if (existing === null) return null;
  const owed = await owedUnitSet(spaceId, write, kind, existing, folded.data['properties'] as Record<string, unknown> | undefined, named);
  if (owed.properties && !('properties' in folded.unset)) folded.data['properties'] = owed.properties;
  return owed.meant as T;
}

/** The property names a caller's patch sets (`properties`) or removes (`deleteFields` paths `properties.<p>`): what {@link owedUnitSet} leaves to it. */
export function namedByPatch(properties: Readonly<Record<string, unknown>> | undefined, deleteFieldsPaths: readonly string[] | undefined): string[] {
  return [...Object.keys(properties ?? {}), ...(deleteFieldsPaths ?? []).filter(p => p.startsWith('properties.')).map(p => p.slice('properties.'.length))];
}
