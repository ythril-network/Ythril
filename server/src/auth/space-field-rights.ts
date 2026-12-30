/**
 * What each SETTING on a space requires — because one route carries twenty-two unrelated ones.
 *
 * ## Why this is not a `ROUTE_RIGHTS` row
 *
 * `ROUTE_RIGHTS` says "this route is a view of THIS area's data at THIS rung". `PATCH /api/spaces/:id` is
 * not a view of one area: it carries the space's name, its share of the host's disk, its media-analysis
 * levels, its duplicate rules, its record lifetime and its whole type map. It has a `NOT_AREA_SCOPED` row
 * saying exactly that, and this table is the answer to the question that row cannot answer.
 *
 * ## What was wrong before it existed
 *
 * Every field demanded Space-admin — `admin` on all four areas at once. On the busiest space-configuration
 * door in the API, the four areas therefore bought nothing at all: a `files` administrator could not set a
 * media level, a `dataQuality` writer could not tune a duplicate rule, and either had to be handed the
 * entire space instead. Owner, 2026-09-08: *"if it makes sense decompose the PATCH and give it to the
 * correct areas/rungs"*.
 *
 * ## Why a table, when the rule it replaced was refused
 *
 * A generalised rule was proposed first — *"a multi-field route's row names the highest rung any field in
 * its body can demand"* — and the owner refused it as *"complicated and prone to errors"*. It was: it
 * over-required by construction, and it failed OPEN on the widest body in the API.
 *
 * This is the opposite shape, and it is safe for one reason that must not be removed:
 * `a-settings-field-answers-to-the-area-that-owns-it.test.js` asserts this table is **TOTAL** over
 * `UpdateSpaceBody` and `SpaceMetaBody`, derived from those schemas rather than from a list. **A field with
 * no row here is a field nobody governs**, because the route's guard admits anyone who can reach the space
 * — so the build fails instead. The body being `.strict()` is the second half: a field nobody declared is
 * already a 400 and cannot arrive at all.
 *
 * ## Reading a row
 *
 * `'instanceAdmin'` and `'spaceAdmin'` are not areas — they are the two requirements that sit outside the
 * four-area grid, and they are spelled out rather than approximated by "admin on everything".
 *
 * `'nobody'` is the third of those: a field the route accepts and no caller may set, including an
 * instance administrator. It is a row rather than a branch so the totality claim still covers it.
 *
 * **Most rows LOOSEN**, because everything needed the whole space before. Each one hands a field to the
 * area the design already says owns it. `maxGiB` is the single row that TIGHTENS: a space's quota is its
 * share of the HOST's disk, so a space administrator raising their own was self-granting.
 *
 * `meta.purpose` and `meta.usageNotes` stay at Space-admin deliberately. They are the space's description
 * of itself, shown to clients; there is no data area they belong to, and inventing one to avoid an
 * exception would be worse than the exception.
 */
import type { SpaceArea, Rung } from './space-rights.js';
import { RUNGS } from './space-rights.js';
import type { TokenRights } from '../config/rights-shape.js';
import { effectiveRung } from './mint-cap.js';
import { isSpaceAdminFor } from './editor-scope.js';
import { isDeepStrictEqual } from 'node:util';
import { getConfig } from '../config/loader.js';
import type { SpaceMeta } from '../config/types.js';
import { metaWriteBase, mergeSpaceMeta } from '../spaces/meta-write-base.js';
import { PER_TYPE_META_FIELD } from '../spaces/meta-fields.js';
import { isPlainObject } from '../util/plain-object.js';

/** Rungs contain the ones below them, so "at least" is an index comparison and never a set of cases. */
const meetsRung = (held: Rung, need: Rung): boolean => RUNGS.indexOf(held) >= RUNGS.indexOf(need);

/**
 * What one field demands: an area rung, one of the two requirements outside the grid, or `'nobody'`.
 *
 * `'nobody'` is a field the route still ACCEPTS and no caller may set — not even an instance
 * administrator, because it is not something the product can do any more. It is a row rather than a branch
 * above the table so that the table stays TOTAL over the body: a field governed by a hand-written `if` is
 * one the totality gate cannot see, and the next field retired this way would be governed by nothing.
 */
export type FieldRight =
  | { area: SpaceArea; needs: Exclude<Rung, 'none'> }
  | 'instanceAdmin'
  | 'spaceAdmin'
  | 'nobody';

const area = (a: SpaceArea, needs: Exclude<Rung, 'none'>): FieldRight => ({ area: a, needs });

/**
 * Keyed as the field arrives: top-level names bare, `meta` children prefixed `meta.`.
 *
 * `meta` itself has no row. It is a container, and a container's requirement would be a fifth way of
 * saying the highest rung of its children — which is the rule that was refused.
 */
export const SPACE_FIELD_RIGHTS: Readonly<Record<string, FieldRight>> = {
  // The space's identity, like `/rename` beside it. No data area owns a name.
  label: 'spaceAdmin',

  // The one row that TIGHTENS. A quota is the INSTANCE's resource to give.
  maxGiB: 'instanceAdmin',

  // Changing the width invalidates every stored face descriptor, and the descriptors are files.
  faceDescriptorDims: area('files', 'admin'),

  // Changing the shape records must take. `replace` deletes types, but it deletes them from a payload the
  // caller wrote — the destructive act is authoring the map, which is the same `write` either way.
  typeSchemasMode: area('schema', 'write'),
  // Sending a definition to a network is sharing with it — the Networks column's `write`, as creating a network
  // with the space is. The definition itself is still priced by its own `meta.*` rows.
  targetNetwork: area('networks', 'write'),
  'meta.typeSchemas': area('schema', 'write'),
  'meta.whenDuePasses': area('schema', 'write'),
  // `Q-217`: it changes what a space's records are checked against — a stamp that disagrees with the server's clock is a warning, and
  // `warnMinutes: 0` switches the check off — which is the shape the schema area owns, and the same rung as `whenDuePasses`.
  'meta.stampSkew': area('schema', 'write'),
  // A rule says what every record of the space must satisfy, so it can start refusing writes that used to succeed: the same rung as
  // `validationMode`, which is what decides whether a violation refuses at all (R6-12). A TYPE's rules are priced by this row too
  // (`typeRuleEditsIn`): `meta.typeSchemas` alone is the write rung, and a rule refuses writes at either level.
  'meta.rules': area('schema', 'admin'),
  // Q-748: the space's RDF names. Its base is every address the space gives out, set once and moved only deliberately (a rebase, which on a
  // shared space opens a `space_rebase` round): the schema area's `admin`, the rung of the other settings whose change reaches every caller.
  'meta.rdf': area('schema', 'admin'),

  // ENFORCEMENT rather than shape: flipping either makes writes that used to succeed start failing, for
  // every caller in the space, without anything having changed about their data.
  'meta.validationMode': area('schema', 'admin'),
  'meta.strictLinkage': area('schema', 'admin'),

  // Stops embedding space-wide, so recall silently stops finding anything written afterwards.
  'meta.suppressEmbeddings': area('knowledge', 'admin'),

  // It DELETES records on a clock.
  recordTtlDays: area('knowledge', 'admin'),

  // `Q-745`: it can make this instance, and every member of a network the schema change is voted in, REWRITE every record of a type — a mass
  // write of the knowledge graph that no schema write alone makes. Priced as the other whole-space rewrites are: `recordTtlDays` above and the
  // `space_reindex` / `space_reembed` rows (`space-rights.ts`), the knowledge area's `admin`. Top level, never `meta.`: it is not part of the schema.
  convertRecords: area('knowledge', 'admin'),

  // Q-320: this instance's answer to a top-level field a brain write does not take. `refuse` makes writes that used to succeed start
  // failing for every caller in the space, so it is priced as the enforcement rows above are: the schema area's `admin`, the rung of
  // `meta.validationMode`. Top level, not `meta.`: it is a local setting, never replicated or voted (`SpaceConfig.unknownWriteFields`).
  // `update_space` stays `spaceAdmin` (the four areas), which is stricter and applies to every one of its arguments.
  unknownWriteFields: area('schema', 'admin'),

  /*
   * SETTABLE BY NOBODY.
   *
   * It was an ordinary reversible space setting: turning it off made a space accept the 4.x link arrays
   * again, which is what made a single-space conversion a genuine pilot. 5.0 removed the arrays, so
   * turning it off now means "read my links from a shape that does not exist" — every link read on that
   * space is refused, and the operator who flipped it sees a working space stop answering.
   *
   * Above an instance administrator on purpose: they are allowed to do anything the product can do, and
   * this is not something the product can do. The conversion and space creation set it, and neither comes
   * through this route.
   */
  completeLinkage: 'nobody',

  // Tuning how duplicates are judged.
  dupeRules: area('dataQuality', 'write'),
  dupeMergeSurvivor: area('dataQuality', 'write'),
  // Admin, not write: it makes merges happen ON WRITE, so records are combined without anyone looking.
  dupeRulesOnInsert: area('dataQuality', 'admin'),
  // Admin, not write: it makes merges happen ON WRITE, so records are combined without anyone looking.

  // How uploaded files are processed.
  documentExtraction: area('files', 'write'),
  imageAnalysis: area('files', 'write'),
  audioAnalysis: area('files', 'write'),
  videoAnalysis: area('files', 'write'),
  textAnalysis: area('files', 'write'),

  // Prose about the space, shown to clients. Not the shape of anything, so no data area owns it.
  'meta.purpose': 'spaceAdmin',
  'meta.usageNotes': 'spaceAdmin',
};

/** The keys of a parsed update body, `meta.` prefixed, in the order they arrived. */
export function settingsFieldsIn(body: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(body)) {
    if (v === undefined) continue;
    if (k === 'meta') {
      for (const [mk, mv] of Object.entries((v ?? {}) as Record<string, unknown>)) {
        if (mv !== undefined) out.push(`meta.${mk}`);
      }
      continue;
    }
    out.push(k);
  }
  return out;
}

/**
 * Which fields in this body the caller may NOT set, in the order they arrived.
 *
 * Empty means the whole update is allowed. The route refuses the REQUEST rather than dropping the fields:
 * a partial apply on a settings save is the failure mode where an operator sees "Saved" and half of what
 * they typed is gone.
 *
 * The message names every refused field and what each needs, so an operator can ask for the right grant
 * once instead of discovering them one save at a time.
 */
export function refusalsForSpaceUpdate(
  body: Record<string, unknown>,
  spaceId: string,
  instanceAdmin: boolean,
  rights: TokenRights | null | undefined,
): string[] {
  /*
   * The `'nobody'` rows come FIRST, above the instance-admin shortcut, because they are the one
   * requirement an instance administrator does not satisfy — see the type. Read out of the table rather
   * than named here, so retiring a second field is a row and not another branch nothing can see.
   */
  const settable = [...settingsFieldsIn(body), ...typeRuleEditsIn(body, spaceId)];
  const refusedOutright = settable.filter(f => SPACE_FIELD_RIGHTS[f] === 'nobody');
  if (refusedOutright.length > 0) return refusedOutright;

  // An instance administrator passes everything else. Saying it once here keeps every row below about the
  // per-space question, which is the only question the rows differ on.
  if (instanceAdmin) return [];

  const spaceAdmin = isSpaceAdminFor(rights, spaceId);
  const refused: string[] = [];

  for (const field of settable) {
    const need = requirementOf(field);
    /*
     * An unknown field is REFUSED, not allowed.
     *
     * The gate asserts this table is total, so this branch should be unreachable — but "should be
     * unreachable" and "fails closed" are different claims, and only one of them survives somebody
     * deleting the gate. The route's guard admits anyone who can reach the space, so allowing here would
     * make a new field settable by everybody.
     */
    if (!need) { refused.push(field); continue; }
    if (need === 'nobody') { refused.push(field); continue; }          // returned above; fails closed anyway
    if (need === 'instanceAdmin') { refused.push(field); continue; }   // instanceAdmin returned above
    if (need === 'spaceAdmin') { if (!spaceAdmin) refused.push(field); continue; }
    if (!rights || !meetsRung(effectiveRung(rights, spaceId, need.area), need.needs)) refused.push(field);
  }
  return refused;
}

/** The `meta.typeSchemas.<kind>.<type>.rules` pseudo-field a type-rule edit is priced as (see {@link typeRuleEditsIn}). */
const TYPE_RULES_FIELD = /^meta\.typeSchemas\.[^.]+\..+\.rules$/;

/** What `field` requires: its row, and for a type's rules the row of `meta.rules` — a rule is a rule at either level (R6-12). */
function requirementOf(field: string): FieldRight | undefined {
  return TYPE_RULES_FIELD.test(field) ? SPACE_FIELD_RIGHTS['meta.rules'] : SPACE_FIELD_RIGHTS[field];
}

/** A rules map compared as content: absent and empty say the same thing. */
const rulesOf = (def: unknown): unknown => (isPlainObject(def) && isPlainObject(def['rules']) ? def['rules'] : {});

/**
 * The types whose RULES a body changes, as `meta.typeSchemas.<kind>.<type>.rules` — priced as `meta.rules` (schema admin), because a
 * type's rule can start refusing writes exactly as a space's can, and `meta.typeSchemas` alone is the schema WRITE rung (R6-12).
 *
 * A type sent with the rules the store already holds for it is not an edit of them: a schema writer may change a type that carries a
 * rule without being refused for the rule it left alone. The comparison is against what the write is merged over — this instance's
 * own definitions, or the targeted network's layer.
 */
export function typeRuleEditsIn(body: Record<string, unknown>, spaceId: string): string[] {
  const meta = isPlainObject(body['meta']) ? body['meta'] : undefined;
  if (!meta || !isPlainObject(meta[PER_TYPE_META_FIELD])) return [];
  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === spaceId);
  // The definitions the write is merged over, asked of the planner's own answer (`metaWriteBase`): the OWN ones, or the targeted
  // network's layer. A network that does not carry the space is refused by the planner; priced here against nothing, so every rule counts.
  const targetNetwork = typeof body['targetNetwork'] === 'string' ? body['targetNetwork'] : undefined;
  const base = (space ? metaWriteBase(space, targetNetwork, cfg.networks) : undefined) ?? {};
  // What the write LEAVES, not what it names: under `typeSchemasMode: 'replace'` a type is removed by leaving it out of the body.
  const mode = body['typeSchemasMode'] === 'replace' ? 'replace' : 'merge';
  const after = mergeSpaceMeta(base, { [PER_TYPE_META_FIELD]: meta[PER_TYPE_META_FIELD] } as Partial<SpaceMeta>, mode);
  const typesOf = (m: object): Record<string, unknown> => {
    const types = (m as Record<string, unknown>)[PER_TYPE_META_FIELD];
    return isPlainObject(types) ? types : {};
  };
  const before = typesOf(base);
  const left = typesOf(after);
  const edits: string[] = [];
  for (const kind of new Set([...Object.keys(before), ...Object.keys(left)])) {
    const was = isPlainObject(before[kind]) ? before[kind] : {};
    const is = isPlainObject(left[kind]) ? left[kind] : {};
    for (const type of new Set([...Object.keys(was), ...Object.keys(is)])) {
      const ruleOf = (types: Record<string, unknown>) => rulesOf(Object.hasOwn(types, type) ? types[type] : undefined);
      if (!isDeepStrictEqual(ruleOf(is), ruleOf(was))) edits.push(`meta.${PER_TYPE_META_FIELD}.${kind}.${type}.rules`);
    }
  }
  return edits;
}

/** How a refusal reads to the operator who has to go and ask for the grant. */
export function describeFieldRequirement(field: string): string {
  const need = requirementOf(field);
  if (!need) return `${field} (no requirement is declared for this field, so it is refused)`;
  if (need === 'instanceAdmin') return `${field} (instance administrator)`;
  if (need === 'nobody') return `${field} (set by the link conversion, by space creation and by a start that finds no 4.x link array in the space; `
    + 'with the 4.x link arrays gone there is no other shape for a space to be read through, so nobody may change it)';
  if (need === 'spaceAdmin') return `${field} (space administrator)`;
  return `${field} (${need.needs} on ${need.area})`;
}
