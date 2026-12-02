/**
 * A schema write's renames, kept in the schema it leads to (Q-1009, bundle-397).
 *
 * ## The question it answers
 *
 * {@link recordRenames}: *"what does the merged schema say about the names this write renamed?"* Each `renameType` step (for an edge, its
 * label) writes `renamedFrom` on the new type, and each `renameProperty` step writes it on the new property: the old name first, then the
 * old name's own earlier names, at most {@link RENAMED_FROM_MAX}. The list is part of the type, so it is in the version text, its
 * fingerprint and every copy of the schema, and a diff of any two versions can name a rename (`spaces/schema-diff.ts`, `renames`).
 *
 * ## What it prevents
 *
 * - **A rename read as a removal plus an addition.** Without it a version text holds only the new name; nothing tells a later reader that
 *   records under the old one are the same thing.
 * - **History lost by the next edit.** A schema write that names a type replaces it whole, so a client that sends the type back without
 *   `renamedFrom` would erase it. A type or property the body names without the key keeps the base's list (for a renamed type, the list of
 *   the type it was renamed from); a body that states the key, even `[]`, sets it.
 * - **A merge recorded as a rename.** A step whose new name the base already declared joins two names; the target keeps its own history,
 *   and nothing is recorded for it.
 */
import { RENAMED_FROM_MAX } from './space-meta.js';
import { isPlainObject, ownValue, setOwn } from './plain-object.js';
import { CONVERSION_STEPS_MAX, type ConversionStep } from './conversion-steps.js';

export { RENAMED_FROM_MAX };

/** One rename this write recorded: a type's (no `property`) or a property's of `type`, the type named as it is after the write. */
export interface RecordedRename {
  readonly kind: string;
  readonly type: string;
  readonly property?: string;
  readonly from: string;
  readonly to: string;
}

/** The schema parts {@link recordRenames} reads: only `typeSchemas`. */
export interface RenameMeta { readonly typeSchemas?: unknown }

type Obj = Record<string, unknown>;
const objAt = (o: unknown, ...keys: string[]): Obj | undefined => {
  let v: unknown = o;
  for (const k of keys) v = ownValue(v, k);
  return isPlainObject(v) && typeof v['$ref'] !== 'string' ? v : undefined;
};
const namesOf = (def: Obj | undefined): string[] | undefined =>
  (Array.isArray(def?.['renamedFrom']) ? (def['renamedFrom'] as unknown[]).filter((n): n is string => typeof n === 'string') : undefined);
const stated = (def: Obj | undefined): boolean => def !== undefined && Object.hasOwn(def, 'renamedFrom');
/** `first` before `rest`, each name once, `except` left out, at most {@link RENAMED_FROM_MAX}. */
const listOf = (first: string, rest: readonly string[], except: string): string[] =>
  [...new Set([first, ...rest])].filter(n => n !== except).slice(0, RENAMED_FROM_MAX);

/**
 * `merged` with `renamedFrom` written from `steps` and kept from `base` (see the module docblock), and what was recorded, in step order.
 * `incoming` is the body as the caller sent it (which types and properties it names, and whether it stated `renamedFrom`). Never changes
 * its arguments; a library `$ref` type is left as it is.
 */
export function recordRenames<M extends RenameMeta>(args: {
  base: RenameMeta | undefined; incoming: RenameMeta | undefined; merged: M; steps: readonly ConversionStep[];
}): { meta: M; recorded: RecordedRename[] } {
  const { base, incoming, merged, steps } = args;
  if (!isPlainObject(merged.typeSchemas)) return { meta: merged, recorded: [] };
  const types = structuredClone(merged.typeSchemas) as Obj;
  const before = base?.typeSchemas;
  const sent = incoming?.typeSchemas;
  /**
   * The name a type had in `base`: the `from` of the rename step that made it, else its own. A step onto a type the base already declares is a
   * merge (review of bundle-397, finding 2): the target keeps its own name, so its own history, never the source's.
   */
  const beforeNameOf = (kind: string, type: string): string => (objAt(before, kind, type) || Object.hasOwn(objAt(before, kind) ?? {}, type) ? type
    : steps.find((s): s is Extract<ConversionStep, { op: 'renameType' }> => s.op === 'renameType' && s.kind === kind && s.to === type)?.from ?? type);

  // Kept: every type and property the body names without `renamedFrom` takes the list its before-name held in the base.
  for (const kind of Object.keys(isPlainObject(sent) ? sent : {})) {
    for (const type of Object.keys(objAt(sent, kind) ?? {})) {
      const def = objAt(types, kind, type);
      if (!def) continue;
      const was = beforeNameOf(kind, type);
      const held = namesOf(objAt(before, kind, was));
      if (!stated(objAt(sent, kind, type)) && held) setOwn(def, 'renamedFrom', held);
      for (const property of Object.keys(objAt(sent, kind, type, 'propertySchemas') ?? {})) {
        const p = objAt(def, 'propertySchemas', property);
        const heldP = namesOf(objAt(before, kind, was, 'propertySchemas', property));
        if (p && !stated(objAt(sent, kind, type, 'propertySchemas', property)) && heldP) setOwn(p, 'renamedFrom', heldP);
      }
    }
  }

  const recorded: RecordedRename[] = [];
  for (const s of steps) {
    if (s.op === 'renameType') {
      const target = objAt(types, s.kind, s.to);
      if (!target || objAt(before, s.kind, s.to) || Object.hasOwn(objAt(before, s.kind) ?? {}, s.to) || !objAt(before, s.kind, s.from)) continue;
      const rest = (stated(objAt(sent, s.kind, s.to)) ? namesOf(target) : namesOf(objAt(before, s.kind, s.from))) ?? [];
      setOwn(target, 'renamedFrom', listOf(s.from, rest, s.to));
      recorded.push({ kind: s.kind, type: s.to, from: s.from, to: s.to });
    } else if (s.op === 'renameProperty') {
      const was = beforeNameOf(s.kind, s.type);
      const props = objAt(before, s.kind, was, 'propertySchemas') ?? {};
      const target = objAt(types, s.kind, s.type, 'propertySchemas', s.to);
      if (!target || Object.hasOwn(props, s.to) || !Object.hasOwn(props, s.from)) continue;
      const rest = (stated(objAt(sent, s.kind, s.type, 'propertySchemas', s.to)) ? namesOf(target) : namesOf(objAt(props, s.from))) ?? [];
      setOwn(target, 'renamedFrom', listOf(s.from, rest, s.to));
      recorded.push({ kind: s.kind, type: s.type, property: s.to, from: s.from, to: s.to });
    }
  }
  dropDeclaredNames(types);
  return { meta: { ...merged, typeSchemas: types } as M, recorded };
}

/**
 * Review of bundle-397, finding 1: a name the schema declares is a thing of its own now, so no earlier-name list may keep it. Without this a
 * type `A` renamed to `B`, then a new `A`, then that `A` removed, left `B.renamedFrom: ["A"]`, and a Convert act re-typed every record of the new
 * `A` as `B`. Every type's list drops the type names its kind declares; every property's list drops the property names its type declares.
 */
function dropDeclaredNames(types: Obj): void {
  for (const kind of Object.keys(types)) {
    const declared = objAt(types, kind) ?? {};
    for (const type of Object.keys(declared)) {
      const def = objAt(declared, type);
      if (!def) continue;
      const names = namesOf(def);
      if (names?.some(n => Object.hasOwn(declared, n))) setOwn(def, 'renamedFrom', names.filter(n => !Object.hasOwn(declared, n)));
      const props = objAt(def, 'propertySchemas') ?? {};
      for (const property of Object.keys(props)) {
        const p = objAt(props, property);
        const pNames = namesOf(p);
        if (p && pNames?.some(n => Object.hasOwn(props, n))) setOwn(p, 'renamedFrom', pNames.filter(n => !Object.hasOwn(props, n)));
      }
    }
  }
}

/**
 * Do two steps act on one source? One type step per type, one rename per property, one enum map per property: a later step on the same source
 * replaces an earlier one. The one rule for a run that merges steps (`schema-convert-run.ts`) and for recorded steps a stated one wins over.
 */
export function sameStepSource(a: ConversionStep, b: ConversionStep): boolean {
  if (a.kind !== b.kind) return false;
  const typeStep = (s: ConversionStep): s is Extract<ConversionStep, { op: 'renameType' | 'splitType' }> => s.op === 'renameType' || s.op === 'splitType';
  if (typeStep(a) && typeStep(b)) return a.from === b.from;
  if (a.op === 'renameProperty' && b.op === 'renameProperty') return a.type === b.type && a.from === b.from;
  if (a.op === 'mapEnum' && b.op === 'mapEnum') return a.type === b.type && a.property === b.property;
  // Q-1002: one unit stamp per property; a run keeps the EARLIER one (its unit is the oldest era, `earlier_unit_kept`).
  if (a.op === 'stampUnit' && b.op === 'stampUnit') return a.type === b.type && a.property === b.property;
  return false;
}
const sameSource = sameStepSource;

/**
 * Q-1011: the conversion steps the `renamedFrom` lists of `meta` (the schema a run converts toward) stand for, so a Convert run converts records
 * written under any older version without its caller restating the renames. Each earlier name of a type is a `renameType` to its current name
 * (for an edge, its label), each earlier name of a property a `renameProperty` to it, in schema order; a chain resolves in one step from any
 * older name because the list holds every earlier name. An earlier name the schema declares again (a type of that kind, a property of that type)
 * is no source: records under it are current. A step of `stated` on the same source wins, and none is made for it.
 *
 * Two earlier names of one property give two steps into one property, which a caller's steps may not hold (`duplicate_property_rename`): the
 * converter answers `both_set` for a record holding both, so neither value is written over the other.
 */
export function recordedRenameSteps(meta: RenameMeta | undefined, stated: readonly ConversionStep[] = []): ConversionStep[] {
  const all: ConversionStep[] = [];
  const kinds = isPlainObject(meta?.typeSchemas) ? meta.typeSchemas : {};
  for (const kind of Object.keys(kinds)) {
    const declared = objAt(kinds, kind) ?? {};
    for (const type of Object.keys(declared)) {
      const def = objAt(declared, type);
      if (!def) continue;
      for (const from of namesOf(def) ?? []) {
        if (from !== type && !Object.hasOwn(declared, from)) all.push({ op: 'renameType', kind: kind as ConversionStep['kind'], from, to: type });
      }
      const props = objAt(def, 'propertySchemas') ?? {};
      for (const property of Object.keys(props)) {
        for (const from of namesOf(objAt(props, property)) ?? []) {
          if (from !== property && !Object.hasOwn(props, from)) all.push({ op: 'renameProperty', kind: kind as ConversionStep['kind'], type, from, to: property });
        }
      }
    }
  }
  // Review of bundle-397, finding 1: an earlier name two types of one kind list (or two properties of one type) cannot hand its records to
  // both, and schema order is no reason to pick one: it is no source for either. Finding 4: the steps stay within the bound a conversion holds,
  // the stated ones counted first, so a hand-stated list on every property cannot make every record pay for thousands of steps.
  const room = Math.max(0, CONVERSION_STEPS_MAX - stated.length);
  const out: ConversionStep[] = [];
  for (const s of all) {
    if (out.length >= room) break;
    if (all.some(x => x !== s && sameSource(x, s))) continue;
    if (!stated.some(x => sameSource(x, s))) out.push(s);
  }
  return out;
}
