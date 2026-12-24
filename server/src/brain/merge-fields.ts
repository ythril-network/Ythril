/**
 * The one merge rule for `tags` and `properties`, in one place.
 *
 * ## Why this file exists
 *
 * Every brain write that lands on an existing record has to answer the same question: what do the
 * stored `tags`/`properties` become once the incoming ones are applied? The answer is two lines —
 * a de-duplicated tag union and a shallow property merge — and it was written **eleven times** across
 * six files before this module: in the entity writer, the edge writer, the fact writer, the chrono
 * writer, three REST handlers and two MCP tools.
 *
 * A canonical version did exist (`mergedEntityWrite`, in `entities.ts`), and it was already generic —
 * its signature never mentioned an entity. It had two call sites. Everyone else re-derived it, because
 * **a helper named and placed for its first caller is invisible to the second**: nobody reaches into
 * `brain/entities.ts` to merge a chrono entry's properties. Two of the eleven copies were added hours
 * before the 2.4.0 docs promised that all four record types converge "matching the entity path".
 *
 * That promise is the reason this is correctness rather than tidiness. A stated guarantee with eleven
 * implementations is held together by nothing, and it was not in fact held: `update_fact`'s own tool
 * schema said `properties` were "to merge" while `updateFact` **replaced** them, so an agent that
 * patched one property silently destroyed every other property on the record.
 *
 * ## The rule
 *
 * - **tags** — union, de-duplicated, stored order first. Adding a tag never removes one.
 * - **properties** — shallow merge, incoming wins per key. A patch that names one key keeps the rest.
 * - Removing either is `deleteFields`' job, never an absence.
 *
 * `*OrKeep` are the PATCH-shaped variants: `undefined` incoming means *do not touch*, which is a
 * different statement from an empty object and must not collapse into one.
 */

import { companionOf, companionKey } from '@ythril-network/schema/companions';

/** The value shape a brain record's `properties` map is allowed to hold. */
export type RecordProperties = Record<string, string | number | boolean>;

/** A record that has no type schema (a file): its keys are ordinary keys, never companions. */
export const NO_TYPE = Symbol('no type schema');
/**
 * The type schema of the record as the write leaves it (Q-994), or {@link NO_TYPE}: what the merge reads to store a language companion of a
 * marked property in canonical case. Required by every merge function, so no writer can leave it out and store `label@zh-hant`.
 */
export type CompanionRule = { readonly propertySchemas?: Readonly<Record<string, { readonly carries?: unknown } | undefined>> } | undefined | typeof NO_TYPE;

/** One language of one marked property as a key reads it: its identity (the property and the language, whatever the tag's case or direction) and its canonical key. */
export interface LanguageKey { readonly id: string; readonly key: string }

/**
 * The language a key names under `rule`: `{ id, key }`, or `undefined` for every key that is not a language companion of a marked property (a plain
 * key, `weight@unit`, an unmarked `note@DE`, a declared `a@b`, a bad tag, no type). The one test of "the same language" every caller shares: two keys are
 * one language when their `id`s are equal (`label@de`, `label@DE` and `label@de--ltr`), and the canonical `key` is what a write stores it under
 * (`label@zh-hant` is `label@zh-Hant`). The only place that cuts a caller's key into a canonical companion key (`companionKey`).
 */
export function languageKeyOf(rule: CompanionRule, key: string): LanguageKey | undefined {
  if (rule === NO_TYPE || !rule?.propertySchemas) return undefined;
  const c = companionOf(key, rule as Parameters<typeof companionOf>[1]);
  return c.kind === 'language' ? { id: `${c.property}\u0000${c.tag.language}`, key: companionKey(c.property, c.tag.tag) } : undefined;
}

/** One language of a bag: the key a READ returns it by, and every spelling the bag holds of it. */
export interface BagLanguage { readonly key: string; readonly spellings: readonly string[] }

/**
 * The languages a bag of properties names under `rule`, by {@link LanguageKey.id}: each with its spellings sorted, and `key`, the least of
 * them. The least is the key `companionsOf` keeps for a repeated language (a read of the record returns its value), so the merge plan, which
 * compares a language by this key, and a read of the same record cannot name two different values. The one place the choice of a spelling is made.
 */
export function languagesOf(rule: CompanionRule, props: Readonly<Record<string, unknown>>): Map<string, BagLanguage> {
  const found = new Map<string, string[]>();
  for (const key of Object.keys(props)) {
    const language = languageKeyOf(rule, key);
    if (language === undefined) continue;
    const spellings = found.get(language.id);
    if (spellings) spellings.push(key); else found.set(language.id, [key]);
  }
  return new Map([...found].map(([id, spellings]) => {
    const sorted = spellings.sort();
    return [id, { key: sorted[0]!, spellings: sorted }];
  }));
}

/** Whether `keys`, those of one write, name a language twice: the merge then stores every one of them as it is spelled, for the validator to judge. */
export function namesALanguageTwice(rule: CompanionRule, keys: readonly string[]): boolean {
  const ids = keys.flatMap(key => languageKeyOf(rule, key)?.id ?? []);
  return new Set(ids).size < ids.length;
}

/**
 * The incoming bag with each language companion of a marked property in canonical case (`companionKey`), and the stored keys it replaces:
 * a stored key of a language the write names under another spelling (`label@DE` when the write says `label@de`, `label@ar` when it says
 * `label@ar--rtl`). A write that names one language twice is returned as sent and replaces nothing, so the validator refuses it
 * (`language_repeated`) and nothing is guessed. Every other key is left as it is: an unmarked `note@DE`, `weight@unit`, a declared `a@b`, and
 * a bad tag (the validator's to refuse).
 */
function canonicalIncoming(rule: CompanionRule, stored: RecordProperties, incoming: RecordProperties): { incoming: RecordProperties; replaced: string[] } {
  if (rule === NO_TYPE || !rule?.propertySchemas) return { incoming, replaced: [] };
  const languageOf = (key: string) => languageKeyOf(rule, key);
  const named = new Set(Object.keys(incoming).flatMap(key => languageOf(key)?.id ?? []));
  // No language named: nothing is rewritten and no stored key is replaced, so the stored keys are never scanned (most writes name none).
  if (named.size === 0 || namesALanguageTwice(rule, Object.keys(incoming))) return { incoming, replaced: [] };
  const out: RecordProperties = {};
  const canonical = new Set<string>();
  for (const [key, value] of Object.entries(incoming)) {
    const k = languageOf(key)?.key ?? key;
    out[k] = value;
    canonical.add(k);
  }
  const replaced = Object.keys(stored).filter(key => {
    if (canonical.has(key)) return false;
    const l = languageOf(key);
    return l !== undefined && named.has(l.id);
  });
  return { incoming: out, replaced };
}

/** A record's mergeable fields — any of the five brain types, none of them named. */
export interface MergeableFields {
  tags?: string[];
  properties?: RecordProperties;
}

/**
 * The stored tags plus the incoming ones, de-duplicated, stored order first.
 *
 * Order matters more than it looks: it is what a caller sees echoed back, and a `Set` preserves
 * insertion order, so the stored tags keep their positions and new ones append.
 */
export function mergeTags(existing?: readonly string[] | null, incoming?: readonly string[]): string[] {
  return Array.from(new Set([...(existing ?? []), ...(incoming ?? [])]));
}

/** Whether a stored value is a plain object, the only shape a properties bag is ever stored as (an array, a string, a number and null are not). */
function isPlainBag(value: unknown): value is RecordProperties {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The stored properties with the incoming ones laid over — one level deep, incoming wins per key.
 *
 * A stored value that is not a plain object counts as ABSENT: spreading an array or a string into a map yields index keys, which no caller ever stored.
 */
export function mergeProperties(
  existing: RecordProperties | null | undefined,
  incoming: RecordProperties | undefined,
  companions: CompanionRule,
): RecordProperties {
  const stored = isPlainBag(existing) ? existing : {};
  const { incoming: canonical, replaced } = canonicalIncoming(companions, stored, incoming ?? {});
  const merged: RecordProperties = { ...stored };
  for (const key of replaced) delete merged[key];
  return { ...merged, ...canonical };
}

/**
 * {@link mergeProperties} in the database's spelling: the pipeline expression a write puts as the `properties` key of its own `$set` stage, so the
 * merge happens in the same write that stores it and no edit landing between a read and that write can lose a key.
 *
 * ## The question it answers, and what it prevents
 *
 * "What does the database store when the incoming bag is laid over whatever it holds?" The same rule as `mergeProperties` (one level, incoming wins
 * per key, a stored value that is not an object is absent), so the two cannot drift: `merge-properties-and-its-database-stage-agree-db` runs every
 * row through both. The incoming bag goes under `$literal`, so a key or a value that starts with `$` or holds a dot is data, never an operator or a
 * path. Put it OUTSIDE any `$literal` mapping of the same `$set` (a stage inside one is stored as text).
 */
export function mergePropertiesStage(incoming: RecordProperties): Record<string, unknown> {
  return {
    $mergeObjects: [
      { $cond: [{ $eq: [{ $type: '$properties' }, 'object'] }, '$properties', {}] },
      { $literal: incoming },
    ],
  };
}

/**
 * Both fields at once: what a write will actually store, given the record it lands on.
 *
 * `existing` is null/undefined for an insert, where the merge is the identity function. Schema
 * validation calls this so it can check the record that will EXIST rather than the payload — the
 * distinction that made a partial upsert of a conformant record fail in a strict space.
 */
export function mergeTagsAndProperties(
  existing: MergeableFields | null | undefined,
  incoming: MergeableFields,
  companions: CompanionRule,
): { tags: string[]; properties: RecordProperties } {
  return {
    tags: mergeTags(existing?.tags, incoming.tags),
    properties: mergeProperties(existing?.properties, incoming.properties, companions),
  };
}

/**
 * `mergeProperties` for a PATCH: `undefined` incoming means the caller said nothing about properties,
 * so the stored map is returned untouched — `undefined` included, so a writer can tell "leave it out
 * of the `$set`" from "store an empty map".
 *
 * A copy is returned rather than the stored reference: `deleteFields` mutates what it is handed, and
 * aliasing the document just read from the driver is a defect waiting for the first caller that does
 * both in one request.
 *
 * ## The question it answers, and what it prevents
 *
 * "What properties does a patch store?" A patch writer that spelled the `undefined` case itself would drop it or turn it into an empty
 * map, which erases the stored properties of a record the caller said nothing about. The case is inside, so no writer can leave it out.
 */
export function mergePropertiesOrKeep(
  existing: RecordProperties | null | undefined,
  incoming: RecordProperties | undefined,
  companions: CompanionRule,
): RecordProperties | undefined {
  if (incoming === undefined) return existing == null ? undefined : { ...existing };
  return mergeProperties(existing, incoming, companions);
}

/** `mergeTags` for a PATCH: `undefined` incoming leaves the stored tags alone. */
export function mergeTagsOrKeep(existing?: readonly string[] | null, incoming?: readonly string[]): string[] {
  if (incoming === undefined) return [...(existing ?? [])];
  return mergeTags(existing, incoming);
}
