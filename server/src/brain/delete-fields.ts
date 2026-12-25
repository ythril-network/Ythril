/**
 * deleteFields utility — validates and applies dot-notation path deletions
 * to documents during update operations.
 *
 * Used by entity, edge, and fact update endpoints to support the
 * `deleteFields` array parameter.
 */

// ── System fields that cannot be deleted ────────────────────────────────────

import { MAX_DELETE_FIELDS, countError } from '../util/request-bounds.js';
import { isObjectInternalKey } from '../util/object-internal-keys.js';
import { RequestRefusal } from '../util/errors.js';
import { SCHEMA_FINGERPRINT_FIELD } from '../spaces/schema-stamp.js';
import type { KnowledgeType } from '../config/types-knowledge.js';
import { languageKeyOf, languagesOf, namesALanguageTwice, type CompanionRule } from './merge-fields.js';

const SYSTEM_FIELDS = new Set([
  'id', '_id', 'name', 'type', 'spaceId', 'createdAt', 'updatedAt',
  // Chrono's required fields, added with `deleteFields` support for chrono (X-4). They are here rather than
  // simply omitted from the writer's unset list because the two behave differently where it matters: a path
  // the writer ignores is accepted and silently does nothing, while a path listed here is REFUSED with a
  // message naming it. "Nothing happened and nobody said so" is the failure this whole file exists to avoid.
  //
  // Harmless on the other three record types: the check is against the TOP-LEVEL segment only, so
  // `properties.title` is still deletable everywhere, and no entity, edge or fact has a bare `title` or
  // `startsAt` to remove.
  'title', 'startsAt', 'status',
  // The schema stamp (Q-736): the server's own claim that the record conforms as stored, set and removed only by the write that checked it.
  // Refused by name rather than ignored: a caller who asks to remove it is told it cannot, and no write `$unset`s and `$set`s one path.
  SCHEMA_FINGERPRINT_FIELD,
  // The record's source addresses (Q-967): written only by an RDF import's and an Update's trusted change set, never by a request body, so a request that
  // names them is refused by name and not accepted and ignored (`DELETABLE_FIELDS` does not list them).
  'sourceAddresses',
]);

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Validate a `deleteFields` array from a request body.
 *
 * Returns `{ ok: true }` if valid, or `{ ok: false, error }` with a
 * user-facing error message if invalid.
 */
export function validateDeleteFields(
  deleteFields: unknown,
  /**
   * The key the door's paths hold a companion key under, for the sentence that names the form that works: `properties` on a record (the
   * default), `propertySchemas` on a schema-library entry (whose paths start with a key of the schema, so `properties.*` is refused there).
   */
  { keysUnder = 'properties' }: { keysUnder?: string } = {},
): { ok: true } | { ok: false; error: string } {
  if (deleteFields === undefined || deleteFields === null) return { ok: true };

  if (!Array.isArray(deleteFields)) {
    return { ok: false, error: '`deleteFields` must be an array of strings' };
  }
  const tooMany = countError('deleteFields', deleteFields, MAX_DELETE_FIELDS);
  if (tooMany) return { ok: false, error: tooMany };

  for (const p of deleteFields) {
    if (typeof p !== 'string' || !p.trim()) {
      return { ok: false, error: '`deleteFields` entries must be non-empty strings' };
    }
    const segments = p.split('.');
    // Reject empty segments from consecutive dots (e.g. "properties..key")
    if (segments.some(s => s === '')) {
      return { ok: false, error: `Invalid deleteFields path '${p}': contains empty segments` };
    }
    // Reject any segment that could cause prototype pollution
    for (const seg of segments) {
      if (isObjectInternalKey(seg)) {
        return { ok: false, error: `Invalid deleteFields path segment '${seg}'` };
      }
    }
    // The top-level segment is what matters for system field protection
    const topLevel = segments[0] ?? '';
    // A language or unit companion key (`label@de`, `weight@unit`) is a key of `properties`, never of the record: a root path naming one reaches
    // no field and removed nothing while the door answered 200. Refused with the form that works (drive D1).
    if (topLevel.includes('@')) {
      return { ok: false, error: `Invalid deleteFields path '${p}': a companion key (a language or a unit) is a property, so name it '${keysUnder}.${p}'` };
    }
    if (SYSTEM_FIELDS.has(topLevel)) {
      return {
        ok: false,
        error: `Cannot delete system field '${topLevel}' via deleteFields`,
      };
    }
  }

  return { ok: true };
}

/**
 * Apply `deleteFields` paths to a plain object, mutating it in place.
 *
 * Each path is a dot-notation string (e.g. `"properties.oldKey"`).
 * - `"properties.oldKey"` deletes `obj.properties.oldKey`.
 * - `"description"` deletes `obj.description`.
 * - `"properties.items.*.stale"` deletes `stale` from every object inside
 *   the `items` array (wildcard `*` iterates over array elements).
 * - Paths targeting non-existent keys are silently ignored (no-op).
 *
 * Returns the set of top-level keys that were affected (useful for
 * determining whether re-embedding is needed).
 */
export function applyDeleteFields(
  obj: Record<string, unknown>,
  deleteFields: string[],
): Set<string> {
  const affected = new Set<string>();

  for (const path of deleteFields) {
    const segments = path.split('.');
    if (segments.length === 0) continue;

    const firstSeg = segments[0] ?? '';
    affected.add(firstSeg);

    applyDeletePath(obj, segments, 0);
  }

  return affected;
}

/**
 * `paths` with each `properties.<key>` that names a language companion of a marked property widened to every key of `merged.properties` in
 * that property and language, whatever its spelling or direction (Q-994): `deleteFields: ['properties.label@de']` removes `label@DE` and
 * `label@de--ltr` too, since RFC 5646 tags that differ in case are one tag. Every other path is kept as it is (`properties.weight@unit`
 * removes the unit only).
 *
 * A key that the same write states (`written`, its own properties) stays, unless a path names it as it is spelled there: an editor that
 * corrects `label@DE` to `label@de`, or back, sends the new key and the removal of the old one, and the text it wrote went with it (Q-1195).
 *
 * The bag's languages are read once for all paths (`languagesOf`), and not at all when no path names one (Q-1215).
 */
function languagePathsWhole(merged: Record<string, unknown>, paths: readonly string[], rule: CompanionRule, written: Readonly<Record<string, unknown>>): string[] {
  // The stated keys, each as the merge stored it: in canonical case, or all as they are spelled when one language is written twice.
  const asSpelled = namesALanguageTwice(rule, Object.keys(written));
  const stated = new Set(paths);
  const kept = new Set(Object.keys(written).filter(key => !stated.has(`properties.${key}`)).map(key => (asSpelled ? undefined : languageKeyOf(rule, key)?.key) ?? key));
  const out = paths.filter(path => !(path.startsWith('properties.') && kept.has(path.slice('properties.'.length))));
  const bag = merged['properties'];
  if (typeof bag !== 'object' || bag === null || Array.isArray(bag)) return out;
  const named = new Set(paths.flatMap(path => (path.startsWith('properties.') ? languageKeyOf(rule, path.slice('properties.'.length))?.id ?? [] : [])));
  if (named.size === 0) return out;
  const whole = new Set(out);
  for (const [id, { spellings }] of languagesOf(rule, bag as Readonly<Record<string, unknown>>)) {
    if (named.has(id)) for (const stored of spellings) if (!kept.has(stored)) whole.add(`properties.${stored}`);
  }
  return [...whole];
}

/**
 * The top-level fields a `deleteFields` path may name on each record kind, in the order a removal is reflected. One table, for the four update
 * writers and the four planners: a path under a field that is not listed is accepted and does nothing, which is the failure this file exists to
 * remove, so a kind's list is the writer's whole answer for it. The chrono list is the one `updateChrono` has always had (its required fields
 * `title`, `startsAt` and `status` are refused by {@link validateDeleteFields}); the link sets are not fields since 5.0.
 */
export const DELETABLE_FIELDS = {
  entity: ['description', 'tags', 'properties'],
  fact: ['description', 'tags', 'properties'],
  edge: ['description', 'tags', 'properties', 'weight', 'validFrom', 'validUntil'],
  chrono: ['description', 'tags', 'properties', 'recurrence', 'endsAt', 'confidence', 'suppressEmbeddings'],
} as const satisfies Record<KnowledgeType, readonly string[]>;

/**
 * Apply `paths` to `merged` (the record's merged view, mutated) and reflect the result into `$set` and `$unset`: a listed field that is gone from
 * the view is `$unset` and taken out of `$set`, a listed field a path reached that remains is re-`$set` from the view (a pruned bag, a pruned
 * element list). A field no path reached is left to the caller.
 *
 * ## What it prevents
 *
 * The block was written inline in `updateEntityById`, `updateEdgeById`, `updateFact` and `updateChrono`, each a little different, and the
 * planners would have been a fifth and sixth copy decided by whichever writer their author read last. A field that is `undefined` in the view is
 * never re-`$set`: the driver stores it as `null`, which the record's `Incoming*` schema refuses on push (the rule `setUnlessDeleted` keeps for
 * the writers' own `$set`).
 *
 * The paths are NOT validated here: a door validates a request's (`validateDeleteFields`), and the planners refuse a bad path where they take
 * it (`refuseUndeletableFields`).
 */
export function reflectDeleteFields(
  merged: Record<string, unknown>,
  paths: readonly string[],
  fields: readonly string[],
  $set: Record<string, unknown>,
  $unset: Record<string, unknown>,
  /** The type schema the record is left under (Q-994): a language companion's path removes every spelling of that language. */
  companions: CompanionRule,
  /** The properties the same request writes: a removal of one spelling of a language leaves the spelling it writes. */
  written: Readonly<Record<string, unknown>> = {},
): void {
  applyDeleteFields(merged, languagePathsWhole(merged, paths, companions, written));
  for (const field of fields) {
    if (!(field in merged)) {
      $unset[field] = '';
      delete $set[field];
    } else if (merged[field] !== undefined && paths.some(p => p === field || p.startsWith(field + '.'))) {
      $set[field] = merged[field];
    }
  }
}

/**
 * Refuse `paths` when {@link validateDeleteFields} would, as a request refusal naming the path. For a caller that is not a door and so has no
 * `400` to answer with: a planner takes paths built by code (an RDF Update's, from the triples it removes) and must refuse a system field, an
 * empty segment or an object-internal key by name, never write it.
 */
export function refuseUndeletableFields(paths: readonly string[]): void {
  const verdict = validateDeleteFields([...paths]);
  if (!verdict.ok) throw new RequestRefusal(verdict.error);
}

/**
 * Write `field` into `$set` — unless the same update is REMOVING it, in which case `$unset` wins.
 *
 * ## Why this is a function and not four lines at each call site
 *
 * It was four lines at each call site, and seven of the eight were wrong in the same way. `entities.ts` and
 * `edges.ts` each guarded with
 *
 *     if (updates.tags !== undefined || (deleteFieldsPaths && !$unset['tags'])) $set['tags'] = newTags;
 *
 * and `$unset` entries are written as `$unset['tags'] = ''`, which is Mongo's convention and also FALSY. So
 * `!$unset['tags']` was always true, `$set['tags']` was always written, and the update reached Mongo naming one
 * path in both `$set` and `$unset`. Mongo rejects that outright — *"Updating the path 'tags' would create a
 * conflict at 'tags'"* — so `deleteFields` on a whole field could never work on either record type. Reported by
 * the canary operator 2026-08-12 against `deleteFields: ["tags"]`, which returned a 500.
 *
 * **Nested paths were unaffected**, which is why it survived: deleting `properties.region` leaves `properties`
 * present, so no `$unset` is written for it and the guard never mattered. Every documented example used a nested
 * path.
 *
 * ## The precedence, and why `$unset` wins
 *
 * `deleteFields` is documented as applying AFTER the normal merge, so a request that both updates a field and
 * deletes it has asked for the deletion last. The `in` test is what makes that expressible at all: with the old
 * guard, that combination did not resolve one way or the other — it produced a rejected write.
 *
 * `fact.ts` had this right by a different route (it writes the `$set` first, then `delete $set[field]` beside the
 * `$unset`), and both broken files used the correct idiom a few lines away for a different field: `'_expireAt' in
 * $unset`. The test that was missing is the one that drives the real write path; `delete-fields.test.js` covered
 * the pure helper above, which was never the broken part.
 */
export function setUnlessDeleted(
  $set: Record<string, unknown>,
  $unset: Record<string, unknown>,
  field: string,
  value: unknown,
  requested: boolean,
): void {
  if (field in $unset) {
    // Defensive: the caller may have written the `$set` before deciding on the `$unset`, as `fact.ts` does.
    delete $set[field];
    return;
  }
  // A value that is `undefined` is not set: the driver stores it as `null`, and a record that never had the field then holds a null its `Incoming*` schema
  // refuses (`description`, `weight`), so a peer refuses the row on push. The rule is inside, so no caller can bring the null back (Q-624, side defects).
  if (requested && value !== undefined) $set[field] = value;
}

/**
 * Recursively apply a single deleteFields path starting at `depth`.
 * Handles `*` wildcard segments by iterating over array elements.
 */
function applyDeletePath(
  current: unknown,
  segments: string[],
  depth: number,
): void {
  if (current == null || typeof current !== 'object') return;

  const seg = segments[depth] ?? '';
  if (isObjectInternalKey(seg)) return;

  const isLeaf = depth === segments.length - 1;

  if (seg === '*') {
    // Wildcard: current must be an array — apply remaining path to each element
    if (!Array.isArray(current)) return;
    if (isLeaf) return; // `*` as the final segment is a no-op (can't delete array elements by wildcard)
    for (const item of current) {
      applyDeletePath(item, segments, depth + 1);
    }
    return;
  }

  if (Array.isArray(current)) {
    // Non-wildcard segment on an array — stop traversal
    return;
  }

  const obj = current as Record<string, unknown>;

  if (isLeaf) {
    if (Object.prototype.hasOwnProperty.call(obj, seg)) {
      delete obj[seg];
    }
    return;
  }

  // Continue traversal
  applyDeletePath(obj[seg], segments, depth + 1);
}
