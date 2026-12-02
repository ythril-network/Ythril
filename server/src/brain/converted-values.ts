/**
 * What each quantity of a typed record is worth in its type's usual unit, HERE (Q-992): the one question every writer, the arrival
 * writer, the sweep and the schema dry run ask of a record's quantities.
 *
 * A property marked `carries: { kind: 'quantity', unit }` (Q-991) holds a number; its companion `<property>@unit` (Q-989) names the UCUM
 * unit the number is in, and no companion means the number is in the usual unit already. The converted value is the number in the
 * usual unit, by THIS instance's UCUM table (Q-990): stored as `_converted` (`sync/local-only-fields.ts` CONVERTED_FIELDS), local, order-only
 * and unhashed, for filters, sorts and min/max rules to compare.
 *
 * ## What it prevents
 *
 * A writer that read the meta a second time could compute the value from a schema the record was not checked against: `convertedOp`
 * takes only the pair `readMetaForWrite` answered and throws on a pair with no stamp, as `stampOp` does. And a write that set the field
 * in `$set` while another step put it in `$unset` is refused by MongoDB: `foldConvertedOp` takes it out of the other map.
 *
 * Cost per call: one type lookup, one `companionsOf` over the record's keys, and a UCUM comparison per marked property (the converter
 * memoises each unit it reads). No I/O, so a sync page of a few hundred records pays microseconds per record.
 */
import { loadedUcumTable, declaredCompanionClashes } from '@ythril-network/schema';
import { SCHEMA_FINGERPRINT_FIELD } from '@ythril-network/schema/internal';
import { quantitiesInUsualUnit, quantityMarks, ERA_OF_PAIR, type EraOf } from '../spaces/quantities-in-usual-unit.js';

/** The era every reader below requires (Q-1002), and the era of a record whose unit-less values are all in the usual unit of the meta it is read with. */
export { type EraOf, ERA_OF_PAIR };
import type { KnowledgeType, SpaceMeta, TypeSchema } from '../config/types.js';
import { COLLECTION_SUFFIX } from '../config/types-knowledge.js';
import { CONVERTED } from '../sync/local-only-fields.js';
import { resolveMetaRefs } from '../spaces/schema-validation.js';
import { sha256Hex } from '../util/sha256-hex.js';

/** Each typed collection's kind, derived from the one kind-to-collection map, so a writer that holds a collection asks which type table to read. */
const KIND_OF_COLLECTION: ReadonlyMap<string, KnowledgeType> =
  new Map((Object.entries(COLLECTION_SUFFIX) as Array<[KnowledgeType, string]>).map(([kind, part]) => [part, kind]));

/** The knowledge kind whose records `part` holds (`entities` is `entity`), or `undefined` for a collection of no typed record. */
export const kindOfCollection = (part: string): KnowledgeType | undefined => KIND_OF_COLLECTION.get(part);

/**
 * What a space's converted values are computed from, as one key: the checksum of the UCUM table this instance LOADED (its version when the
 * loader gave none), every quantity mark of the effective meta (`$ref` types resolved) and every property declared under a companion key of
 * a marked one (`weight@unit` beside the quantity `weight`, which `companionsOf` then reads as a value and not as the unit), each a sorted
 * canonical list. Two metas with the same marks and no such declaration share a key whatever else differs.
 *
 * The sweep stamps its marker by this key (`converted-sweep.ts`), and a write asks it of the meta it read and of the meta in force when it
 * lands (`convertedInForce`), so the sweep and the writers agree on what a change is. It lives here, not in the sweep, because the writers
 * import it and the sweep imports the store and the walk helpers: a writer importing the sweep would put the sweep in the writers' import cycle.
 *
 * @throws what the table's loader throws: a key is never made from a table that cannot be read, so a pass over one is unfinished and no marker says the space is current.
 */
export function convertedKeyOf(meta: SpaceMeta | undefined): string {
  const table = loadedUcumTable();
  const marks: string[] = [];
  const clashes: string[] = [];
  const typeSchemas = meta ? resolveMetaRefs(meta).typeSchemas : undefined;
  for (const kind of Object.keys(COLLECTION_SUFFIX) as KnowledgeType[]) {
    for (const [type, schema] of Object.entries(typeSchemas?.[kind] ?? {})) {
      for (const [property, usual] of quantityMarks(schema?.propertySchemas)) marks.push(JSON.stringify([kind, type, property, usual]));
      for (const { declared } of declaredCompanionClashes(schema)) clashes.push(JSON.stringify([kind, type, declared]));
    }
  }
  return sha256Hex(JSON.stringify([table.sha256 ?? table.version, marks.sort(), clashes.sort()]));
}

/**
 * What the value is read from: a record's type (an edge's label) and its properties. Any stored or planned record object: the fields are
 * read as unknown and checked here, so a caller hands its own document type without a cast.
 */
export type ConvertibleRecord = object;
/** The fields of a {@link ConvertibleRecord} the value reads. */
type ConvertibleFields = { readonly type?: unknown; readonly label?: unknown; readonly properties?: unknown };

/** The op a write spreads: `$set` of the converted map, or `$unset` of the field when no quantity of the record converts. */
export type ConvertedOp = { readonly $set: { readonly [CONVERTED]: Readonly<Record<string, number>> } } | { readonly $unset: { readonly [CONVERTED]: '' } };

/** The type schema `record` is judged by: its label for an edge, its type otherwise; own keys only. One reading, shared with `inLanguage` (`language-read.ts`). */
export function typeSchemaOf(meta: SpaceMeta | undefined, kind: KnowledgeType, record: ConvertibleRecord): TypeSchema | undefined {
  const fields = record as ConvertibleFields;
  const name = kind === 'edge' ? fields.label : fields.type;
  const types = meta?.typeSchemas?.[kind] as Readonly<Record<string, TypeSchema>> | undefined;
  if (typeof name !== 'string' || !types || !Object.hasOwn(types, name)) return undefined;
  return types[name];
}

/** Each quantity of `record`: its value in the usual unit, or why it has none. */
function readQuantities(meta: SpaceMeta | undefined, kind: KnowledgeType, record: ConvertibleRecord, era: EraOf) {
  // The one conversion of a record's quantities (`quantities-in-usual-unit.ts`), which the validator's bounds and the rules read too.
  return quantitiesInUsualUnit(typeSchemaOf(meta, kind, record), (record as ConvertibleFields).properties, era(record));
}

/**
 * Each quantity of `record` in its usual unit under `meta`: `{ <property>: number }`, or `undefined` when none converts (an unmarked
 * type, no number, or a unit that does not convert). Pure. `era` (Q-1002, required so no caller reads a kg-era `300` as 300 g by leaving it out)
 * names the unit a value stored without one is in: the resolver of `spaces/unitless-unit.ts` for a stored row (the sweep, an arrival),
 * `eraPlannedUnder` for a record planned under another meta, {@link ERA_OF_PAIR} for a writer that wrote every owed unit first (`owedUnitSet`).
 */
export function convertedOf(
  meta: SpaceMeta | undefined, kind: KnowledgeType, record: ConvertibleRecord, era: EraOf,
): Record<string, number> | undefined {
  const { converted } = readQuantities(meta, kind, record, era);
  return Object.keys(converted).length > 0 ? converted : undefined;
}

/**
 * The pair a validating write judged with, as far as this module reads it: the meta, and the stamp that says the pair came from `readMetaForWrite`
 * (`spaces/schema-stamp.ts`, whose `MetaForWrite` has these fields and is assignable here). Declared here so that this module imports nothing of the
 * spaces layer that is in that cycle (`schema-validation.ts`, which `convertedKeyOf` reads, is not): every typed-record writer is in one import cycle, and the stamp module would put this one in it (`check-i-architecture-dependency-direction`).
 */
export interface StampedMeta {
  readonly meta: SpaceMeta | undefined;
  readonly stamp: { readonly fp: string };
}

/**
 * The op a validating write spreads for `record` (the record the write leaves): computed from the pair the write's schema check used.
 *
 * @throws when `write` carries no stamp: a pair that did not come from `readMetaForWrite` is a meta read again, not the one the check judged with.
 */
export function convertedOp(write: StampedMeta, kind: KnowledgeType, record: ConvertibleRecord, era: EraOf): ConvertedOp {
  if (!write?.stamp?.fp) {
    throw new Error('convertedOp: the meta it was handed carries no stamp. A write computes its converted values only from the pair '
      + 'readMetaForWrite(spaceId) answered, so they are read by the schema the record was checked against.');
  }
  const converted = convertedOf(write.meta, kind, record, era);
  return converted ? { $set: { [CONVERTED]: converted } } : { $unset: { [CONVERTED]: '' } };
}

/** The fields an update must name for its record's converted value to change: the type, an edge's label, the properties. */
const CONVERTED_INPUTS: readonly string[] = ['type', 'label', 'properties'];

/**
 * {@link convertedOp} for an update: the op of the record `stored` with `$set`/`$unset` applied (top-level keys, as every update path
 * builds them), or `null` when the update names none of the fields the value reads, so a write that lands on a version another writer
 * moved keeps that writer's value.
 */
export function convertedOpOfUpdate(
  write: StampedMeta, kind: KnowledgeType, stored: object, $set: Readonly<Record<string, unknown>>, $unset: Readonly<Record<string, unknown>>,
  era: EraOf,
): ConvertedOp | null {
  if (!CONVERTED_INPUTS.some(f => f in $set || f in $unset)) return null;
  return convertedOpOfUpdated(write, kind, stored, $set, $unset, era);
}

/**
 * {@link convertedOp} of the record `stored` with `$set`/`$unset` applied, whether or not the update names a field the value reads: for a write
 * whose pair is NOT the meta in force when it lands (`convertedInForce`), so a value an older meta stated is restated even by an update of the tags.
 * `era` is asked of the record the update leaves.
 */
export function convertedOpOfUpdated(
  write: StampedMeta, kind: KnowledgeType, stored: object, $set: Readonly<Record<string, unknown>>, $unset: Readonly<Record<string, unknown>>,
  era: EraOf,
): ConvertedOp {
  const left: Record<string, unknown> = { ...(stored as Record<string, unknown>), ...$set };
  for (const k of Object.keys($unset)) delete left[k];
  return convertedOp(write, kind, left, era);
}

/** The era of a row an update lands on, read by its own stamp: the stamp module's resolver, handed in so this module imports nothing of it. */
export type LandedEra = (landed: object) => Promise<EraOf>;

/** What a writer reads of the stored row it lands on, for {@link foldConvertedIfMoved}: the fields the value reads. */
// The stamp and the position too (Q-1002): the era of a moved row is read by its own stamp, and by its landing for the run's floor.
export const CONVERTED_READ: Readonly<Record<string, 1>> = Object.freeze(Object.fromEntries(
  [...CONVERTED_INPUTS, SCHEMA_FINGERPRINT_FIELD, 'pos'].map(field => [field, 1 as const])));

/**
 * Restate the converted value of an update from the row the write LANDS on (`at.readSeq`) when that is not the row the check validated: the
 * schema stamp has `stampOpIfUnmoved` for the same reason. An update that names the type but not the properties computes its value from the
 * properties the row holds, and when another writer moved the row between the read and the write, the retry lands on THEIR properties.
 *
 *  - the row is the one the check validated (`at.readSeq` is `validated.seq`): nothing to do, the value the writer folded from `validated`
 *    (`convertedOpOfUpdate` + {@link foldConvertedOp}, before its write) is of this very row;
 *  - the row moved: `readLanded` reads the row at `at.readSeq` (the filter the write is made with) and the value is of that row with the update
 *    applied, replacing what an earlier attempt folded. When that row is gone too (it moved again) the write cannot land, and `false` makes
 *    the caller's attempt a miss, which the loop retries.
 *
 * Answers whether the attempt may write.
 *
 * Q-1002: the moved row's unit-less values are in the unit of ITS era (`landedEra`, read by the row's own stamp), unless the update sets the
 * properties whole: those are the writer's, with every owed unit written (`owedUnitSet`), so they are read with no era. `readLanded` reads the
 * stamp and the position beside {@link CONVERTED_READ}'s fields.
 */
export async function foldConvertedIfMoved(
  at: { readonly readSeq: number | null }, validated: { readonly seq?: number | null },
  write: StampedMeta, kind: KnowledgeType, readLanded: () => Promise<object | null>,
  $set: Record<string, unknown>, $unset: Record<string, unknown>, landedEra: LandedEra,
): Promise<boolean> {
  if (at.readSeq === (validated.seq ?? null)) return true;
  const landed = await readLanded();
  if (landed === null) return false;
  const era = 'properties' in $set ? ERA_OF_PAIR : await landedEra(landed);
  const own = era(landed);
  foldConvertedOp(convertedOpOfUpdate(write, kind, landed, $set, $unset, () => own), $set, $unset);
  return true;
}

/**
 * Fold `op` into the `$set` and `$unset` a write builds, taking the field out of the other one, so one write never both sets and
 * unsets it (MongoDB refuses that) and a retried attempt replaces what an earlier attempt folded in. `null` folds nothing.
 */
export function foldConvertedOp(op: ConvertedOp | null, $set: Record<string, unknown>, $unset: Record<string, unknown>): void {
  if (op === null) return;
  if ('$set' in op) {
    $set[CONVERTED] = op.$set[CONVERTED];
    delete $unset[CONVERTED];
  } else {
    $unset[CONVERTED] = '';
    delete $set[CONVERTED];
  }
}

/** What `op` sets, as a map an insert document or a re-key's patch spreads (empty for an unset). */
export const convertedSetOf = (op: ConvertedOp): Readonly<Record<string, unknown>> => ('$set' in op ? op.$set : {});
