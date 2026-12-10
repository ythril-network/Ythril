/**
 * The per-type schema edits, as pure operations over one `TypeSchemaState`.
 *
 * ## Why they left the service
 *
 * These lived on `SpaceSettingsState` and reached into its own `schTypeSchemas` map to find the type they
 * were editing. That made them unusable anywhere else — and "anywhere else" is now a real requirement: the
 * Brain Overview's data-model panel opens the SAME per-type editor in place, rather than sending an operator
 * off to Space Settings to make a one-field change.
 *
 * `SpaceSettingsState` is `@Injectable()` with no `providedIn`, so it is provided by the settings page and
 * the Brain page cannot inject it. Making it root-provided would turn per-space editing state into a
 * cross-page singleton, which is a worse problem than the one being solved.
 *
 * So the editing logic operates on a state object it is handed. The service keeps its map and delegates;
 * the dialog keeps a draft and delegates to the same functions. One implementation, two callers, and no
 * service dragged across the app.
 *
 * ## What is deliberately NOT here
 *
 * **Persistence.** The two callers save differently and must keep doing so: Space Settings is STAGED — edit
 * several types, then Save — while the Overview panel is IMMEDIATE, editing one type and writing it now.
 * Pushing a save into these functions would force one of those hosts to adopt the other's model.
 *
 * **Expansion state.** Which property rows are open is a property of a VIEW, not of the schema, and the two
 * hosts disagree about it: the settings tab keeps a set across every type it has open, and a modal editing
 * one type does not need one at all. The service keeps its own set and calls these for the data half.
 */
import { KNOWLEDGE_TYPES, type KnowledgeType, type PropertySchema } from '../../core/api.types';
import type { TypeSchemaState } from './space-settings-state.service';
import type { LabelHierarchyField } from '../../core/type-relations';

/** A property key that is blank, or already taken, is not an edit — it is a typo. */
export function canAddProp(state: TypeSchemaState): string | null {
  const key = (state._newPropInput ?? '').trim();
  if (!key) return null;
  if (state.propertySchemas.some(e => e.key === key)) return null;
  return key;
}

/**
 * Append the pending property.
 *
 * Returns the key that was added, or `null` when nothing was — the caller needs to know, because the
 * settings tab also expands the new row and cannot do that for a key that was never created.
 *
 * Mutates in place because the callers hold this object directly and Angular's change detection here is
 * driven by the containing signal, not by identity of this leaf.
 */
export function addProp(state: TypeSchemaState): string | null {
  const key = canAddProp(state);
  // The input is cleared either way. Leaving a rejected duplicate sitting in the box reads as "the button
  // did nothing", which is the report we would get.
  state._newPropInput = '';
  if (!key) return null;
  state.propertySchemas = [...state.propertySchemas, { key, s: {}, _enumInput: '' }];
  return key;
}

export function removeProp(state: TypeSchemaState, propKey: string): void {
  state.propertySchemas = state.propertySchemas.filter(e => e.key !== propKey);
}

// ── Renames, and what the stored schema needs to hear about them (Q-747) ────────────────────────────────────
//
// A rename of a property or a type is not a removal plus an addition: the records already written carry the old name, and the
// Save dialog proposes a conversion step (`renameProperty`, `renameType`) only when it is told which name a thing was STORED under.
// So the edit remembers it, on the thing itself: `_stored` says the thing existed when the schema was opened or last saved, `_was` the
// name it was stored under once it carries another. The ledger the dialog reads is derived from those marks (`renameLedgerOf`), so no
// host has to tell it anything, a removed thing takes its entry with it, and an entry cannot outlive what it names.

/** Why a rename was refused: no name, a name the type or space already holds, or the thing is not there any more. */
export type RenameError = 'empty' | 'exists' | 'missing';

/** What both a type and a property carry for a rename. */
interface RenameMarks { _stored?: boolean; _was?: string }

/**
 * Record that a thing now named `to` was named `from`, keeping the STORED name.
 *
 * ## What it prevents
 *
 * A chain read as its last link: `a` to `b` to `c` recorded as `b` to `c` proposes a step that moves values the records do not hold
 * (they are still under `a`). So the earliest name is kept, a rename back to it forgets the rename, and a thing that was never stored
 * (added in this sitting, or removed and added again) has nothing stored to convert from and records nothing.
 */
export function trackRename(item: RenameMarks, from: string, to: string): void {
  const stored = item._stored ? (item._was ?? from) : undefined;
  if (stored === undefined || stored === to) delete item._was;
  else item._was = stored;
}

/**
 * Rename one property of a type, in place, keeping its definition and its place in the list.
 *
 * The same shape as the type rename: an error KEY when it cannot be done (`empty`, `exists` for a key another property of the type
 * already holds, `missing`), and nothing changed then. Never a merge: two definitions never become one key. The new name is trimmed,
 * and the name it already has is no change.
 */
export function renameProp(state: TypeSchemaState, from: string, to: string): RenameError | null {
  const key = to.trim();
  if (!key) return 'empty';
  const at = state.propertySchemas.findIndex(e => e.key === from);
  if (at < 0) return 'missing';
  if (key === from) return null;
  if (state.propertySchemas.some(e => e.key === key)) return 'exists';
  // The row object stays the same object, re-keyed, so whatever holds it (the editor's open card, its focus) keeps holding it.
  const entry = state.propertySchemas[at]!;
  entry.key = key;
  trackRename(entry, from, key);
  return null;
}

/**
 * Mark a type and its properties as the stored schema: what is there now is what the server holds, so nothing is renamed yet.
 * Called when a space is opened and after a save.
 */
export function markStored(state: TypeSchemaState): void {
  state._stored = true;
  delete state._was;
  for (const entry of state.propertySchemas) {
    entry._stored = true;
    delete entry._was;
    // The values as stored, so the editor can show a stored value removed in this sitting struck until Save (drawing 1c, 2b); never on the wire.
    if (Array.isArray(entry.s.enum)) entry._storedEnum = [...entry.s.enum];
    else delete entry._storedEnum;
    // The mark as stored (Q-1005): the editor holds it fixed until the server takes a change of it; never on the wire.
    if (entry.s.carries) entry._storedCarries = { ...entry.s.carries };
    else delete entry._storedCarries;
  }
}

/** The stored values of a property that this sitting removed, in their stored order: what the editor shows struck. */
export function removedEnumVals(entry: TypeSchemaState['propertySchemas'][number]): (string | number | boolean)[] {
  const now = entry.s.enum ?? [];
  return (entry._storedEnum ?? []).filter(v => !now.includes(v));
}

/** Put a removed stored value back, in its stored place among the values that are there. Nothing for a value that was not stored. */
export function restoreEnumVal(state: TypeSchemaState, propKey: string, val: string | number | boolean): void {
  const entry = state.propertySchemas.find(e => e.key === propKey);
  const order = entry?._storedEnum;
  if (!entry || !order?.includes(val)) return;
  const now = entry.s.enum ?? [];
  if (now.includes(val)) return;
  const back = [...now, val];
  const rank = (v: string | number | boolean): number => { const i = order.indexOf(v); return i < 0 ? order.length + back.indexOf(v) : i; };
  entry.s = { ...entry.s, enum: back.sort((a, b) => rank(a) - rank(b)) };
}

/**
 * Mark the inline copy of a library entry as stored, when the type it replaces was linked to that entry in the stored schema.
 *
 * ## What it prevents
 *
 * A type linked to a library entry has no properties of its own: the stored schema holds them through the link and the space's records
 * carry their names. Unlinking turns the link into an inline copy whose properties carry no `_stored` mark, so a rename of one was not
 * in the ledger and a conversion would have left the values under the old name. Called by the settings state on every assignment of
 * the staged definitions, so no edit that replaces a linked type can forget it; a copy of a type that was linked only in this sitting,
 * and a property added after the unlink, stay unmarked (nothing stored to convert from). A type renamed while linked keeps the name it
 * was stored under.
 *
 * Reads the entry's properties as the copy's own: a copy that did not come from the entry (a file imported over the linked type) is
 * marked the same way, and a rename of a property the records never held then proposes a step that moves nothing.
 */
export function markStoredAfterUnlink(
  before: Partial<Record<KnowledgeType, Record<string, TypeSchemaState>>>,
  after: Partial<Record<KnowledgeType, Record<string, TypeSchemaState>>>,
): void {
  for (const kind of KNOWLEDGE_TYPES) {
    for (const [name, now] of Object.entries(after[kind] ?? {})) {
      const was = before[kind]?.[name];
      if (!was || was === now || was._libRef === undefined || !was._stored) continue;
      if (now._libRef !== undefined || now._stored) continue;
      markStored(now);
      if (was._was !== undefined) now._was = was._was;
    }
  }
}

/** A type renamed since the schema was stored: the kind, the stored name, the name it has now. */
export interface TypeRename { kind: KnowledgeType; from: string; to: string }

/**
 * A property renamed since the schema was stored. `type` is the name its type has NOW (a conversion applies its type step first, so a
 * property step names the new type), `wasType` the name the type was stored under, `from` and `to` the stored and the current key.
 */
export interface PropRename { kind: KnowledgeType; type: string; wasType: string; from: string; to: string }

/** Every rename waiting to be saved, in STORED names. */
export interface RenameLedger { types: TypeRename[]; props: PropRename[] }

/**
 * What the stored schema needs, as far as names go, to become the staged one: derived from the marks `trackRename` keeps.
 *
 * Kinds in their fixed order, types and properties in the order they stand in the editor.
 */
export function renameLedgerOf(schemas: Partial<Record<KnowledgeType, Record<string, TypeSchemaState>>>): RenameLedger {
  const types: TypeRename[] = [];
  const props: PropRename[] = [];
  for (const kind of KNOWLEDGE_TYPES) {
    for (const [type, state] of Object.entries(schemas[kind] ?? {})) {
      const wasType = state._stored && state._was !== undefined ? state._was : type;
      if (wasType !== type) types.push({ kind, from: wasType, to: type });
      for (const entry of state.propertySchemas) {
        if (entry._stored && entry._was !== undefined && entry._was !== entry.key) {
          props.push({ kind, type, wasType, from: entry._was, to: entry.key });
        }
      }
    }
  }
  return { types, props };
}

/**
 * Add the pending enum value to one property.
 *
 * Compared by `String(v)` rather than by value: the input is text, and a stored `4` and a typed `"4"` are
 * the same allowed value to anyone reading the list. Comparing strictly would let the list grow a visually
 * duplicated entry that no record could ever satisfy twice.
 */
export function addEnumVal(state: TypeSchemaState, propKey: string): void {
  const entry = state.propertySchemas.find(e => e.key === propKey);
  if (!entry) return;
  const val = (entry._enumInput ?? '').trim();
  if (!val) return;
  const curr: NonNullable<PropertySchema['enum']> = entry.s.enum ?? [];
  if (!curr.some(v => String(v) === val)) entry.s = { ...entry.s, enum: [...curr, val] };
  entry._enumInput = '';
}

export function removeEnumVal(state: TypeSchemaState, propKey: string, val: string | number | boolean): void {
  const entry = state.propertySchemas.find(e => e.key === propKey);
  if (!entry) return;
  entry.s = { ...entry.s, enum: (entry.s.enum ?? []).filter(v => v !== val) };
}

// ── An edge label's permitted ends, and its cardinality (G-12) ──────────────────────────────────────────────
//
// Two fields the API has accepted since S-1 and that no control could set. They are here rather than in the
// component for the reason the whole module exists: the settings tab and the Brain Overview open the same
// editor, and a rule written in one of them is a rule the other one gets wrong.

/** Which end of the edge a list constrains. */
export type EndpointSide = 'from' | 'to';

/** The explicit "an entity with no type at all" member, spelled as the API spells it. */
export const UNTYPED_END = 'UNTYPED';

/** The names currently permitted at one end, or an empty array when the end is unrestricted. */
export function endpointsFor(state: TypeSchemaState, side: EndpointSide): string[] {
  return state.endpoints?.[side] ?? [];
}

/**
 * True when this end permits ANY entity type — which is the absence of a list, not an empty one.
 *
 * The difference is the whole control. `endpoints.from` absent means any type may be the source;
 * `endpoints.from: []` is refused by the API and, were it not, would forbid every edge of the label. So an
 * operator clearing the last checkbox has to land on "any", and `toggleEndpoint` is what guarantees it.
 */
export function isAnyEnd(state: TypeSchemaState, side: EndpointSide): boolean {
  return endpointsFor(state, side).length === 0;
}

/**
 * The names an ends picker must OFFER: the vocabulary, plus whatever is already picked.
 *
 * Owner-reported, `B-16`: the picker listed the entity types the space CURRENTLY declares, so deleting
 * a type that an edge named as an end left the stored name with no checkbox — nothing to untick, still
 * enforced, and invisible on a control that looked complete. The declaration became permanent.
 *
 * **The shape recurs wherever a picker's OPTIONS come from a vocabulary and its VALUES come from a
 * record.** Those are different sets, and rendering only the first hides the difference rather than
 * reporting it. Here rather than in the component so it can be tested without a fixture — and because
 * the union is a rule about the data, not about the view.
 *
 * `UNTYPED_END` is appended last: it is a real choice ("an entity carrying no type at all") but the
 * unusual one, and at the top of a list it reads as a header or as the default.
 */
export function endNamesFor(declared: readonly string[], state: TypeSchemaState): string[] {
  const picked = [...endpointsFor(state, 'from'), ...endpointsFor(state, 'to')].filter(n => n !== UNTYPED_END);
  return [...new Set([...declared, ...picked])].sort((a, b) => a.localeCompare(b)).concat(UNTYPED_END);
}

/**
 * True for an offered name that the space no longer declares — shown as such.
 *
 * An operator meeting a name they do not recognise cannot otherwise tell whether it is a type they
 * forgot or one somebody deleted out from under the edge.
 */
export function isStaleEndName(declared: readonly string[], name: string): boolean {
  return name !== UNTYPED_END && !declared.includes(name);
}

/**
 * Add or remove one type name at one end, keeping the "empty means absent" invariant.
 *
 * Removing the last name deletes the side, and deleting the last side deletes the object — because
 * `endpoints: {}` is refused too, with "an empty object constrains nothing and is more likely a typo".
 * Every intermediate state a click can produce is therefore one the API accepts.
 */
export function toggleEndpoint(state: TypeSchemaState, side: EndpointSide, name: string): void {
  const curr = endpointsFor(state, side);
  const next = curr.includes(name) ? curr.filter(n => n !== name) : [...curr, name];
  const other = side === 'from' ? 'to' : 'from';
  const keep = endpointsFor(state, other);
  if (next.length === 0 && keep.length === 0) { state.endpoints = undefined; return; }
  state.endpoints = {
    ...(side === 'from' ? { from: next } : { from: keep.length ? keep : undefined }),
    ...(side === 'to' ? { to: next } : { to: keep.length ? keep : undefined }),
  };
  if (state.endpoints.from === undefined) delete state.endpoints.from;
  if (state.endpoints.to === undefined) delete state.endpoints.to;
}

/**
 * Every pair this label permits, for a preview under the two lists.
 *
 * **The reason this function exists at all.** Two lists mean the CROSS PRODUCT and not pairing by position
 * — owner's ruling, 2026-08-31 — and two lists side by side imply pairs to almost everybody. Two names on
 * the left and three on the right is SIX permitted edges, not two, and a control that leaves the reader to
 * work that out from the layout is a control that says something the API does not do.
 *
 * An unrestricted end appears as `*`. Both unrestricted returns nothing: there is no restriction to preview,
 * and a preview reading `* -> *` would look like a rule where there is none.
 */
export function endpointPairs(state: TypeSchemaState): string[] {
  const from = endpointsFor(state, 'from');
  const to = endpointsFor(state, 'to');
  if (from.length === 0 && to.length === 0) return [];
  const left = from.length ? from : ['*'];
  const right = to.length ? to : ['*'];
  return left.flatMap(f => right.map(t => `${f} \u2192 ${t}`));
}

// \u2500\u2500 What a value carries (Q-1005) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
//
// A property marked for several languages takes companions `label@de`; a quantity takes `weight@unit` and compares in its usual unit. The
// save's own rule decides which type can hold which mark (`PropertySchemaZ`: languages on `string` or no type, a quantity on `number`), and
// the server refuses a stored mark removed or changed until a conversion keeps stored values meaning what they meant. The editor offers
// only what the save takes: these say what can be chosen, and why not.

/** The three choices of the control. */
export type CarriesChoice = 'value' | 'languages' | 'quantity';
/** Why a choice cannot be made: the type cannot hold it, or a stored mark is fixed. */
export type CarriesBlock = 'languagesNeedsString' | 'quantityNeedsNumber' | 'fixed';

type PropEntry = TypeSchemaState['propertySchemas'][number];

/** The choice a property's mark is. */
export function carriesChoice(s: PropertySchema): CarriesChoice {
  return s.carries?.kind ?? 'value';
}

/** Set the mark: none, languages, or a quantity keeping a unit already drafted (empty until one is typed). */
export function setCarries(entry: PropEntry, choice: CarriesChoice): void {
  if (choice === 'value') { delete entry.s.carries; return; }
  if (choice === 'languages') { entry.s.carries = { kind: 'languages' }; return; }
  const unit = entry.s.carries?.kind === 'quantity' ? entry.s.carries.unit : '';
  entry.s.carries = { kind: 'quantity', unit };
}

/** Whether a type can hold a mark of `kind`: the save's rule. */
const typeHolds = (kind: 'languages' | 'quantity', type: PropertySchema['type']): boolean =>
  kind === 'languages' ? type === undefined || type === 'string' : type === 'number';

/** Per choice: null when it can be chosen, else why not. A stored mark fixes the other two; else the type decides. */
export function carriesAllowed(entry: PropEntry): Record<CarriesChoice, CarriesBlock | null> {
  const stored = entry._storedCarries?.kind;
  if (stored) return { value: 'fixed', languages: stored === 'languages' ? null : 'fixed', quantity: stored === 'quantity' ? null : 'fixed' };
  return {
    value: null,
    languages: typeHolds('languages', entry.s.type) ? null : 'languagesNeedsString',
    quantity: typeHolds('quantity', entry.s.type) ? null : 'quantityNeedsNumber',
  };
}

/** Whether the type select may offer `type` to a property: on a stored mark, only the types that mark can be held by. */
export function typeAllowedByMark(entry: PropEntry, type: PropertySchema['type']): boolean {
  const stored = entry._storedCarries?.kind;
  return !stored || typeHolds(stored, type);
}

/** After a type change: a drafted mark the new type cannot hold is cleared, as a merge function the type cannot hold is. */
export function carriesAfterTypeChange(entry: PropEntry): void {
  const kind = entry.s.carries?.kind;
  if (kind && !typeHolds(kind, entry.s.type)) delete entry.s.carries;
}

// ── D-75 declarations (Q-775): an edge label's reading from its other end, and a type's place among its kind's types ─────────────────────

/**
 * How an edge label reads from its other end: not at all, as itself (`symmetric`), or under another name (`inverseOf`). One value, because
 * the server refuses an inverse name beside `symmetric` (`inverse-and-symmetric`) and the owner asked for the two to exclude each other.
 */
export type EdgeReading = 'none' | 'symmetric' | 'inverseOf';

/** The reading a label's draft holds. An inverse name being typed (still empty) is "another name", so its field stays shown. */
export function readingOf(state: TypeSchemaState): EdgeReading {
  if (state.inverseOf !== undefined) return 'inverseOf';
  return state.symmetric === true ? 'symmetric' : 'none';
}

/**
 * Set the reading, clearing the one it excludes. A `symmetric` the label stated stays a statement (`false`), one it never stated stays
 * unstated, so choosing "not read" on an untouched label sends nothing new.
 */
export function setReading(state: TypeSchemaState, reading: EdgeReading): void {
  const unsaid = state.symmetric === undefined;
  if (reading === 'symmetric') { state.symmetric = true; state.inverseOf = undefined; return; }
  state.symmetric = unsaid ? undefined : false;
  if (reading === 'inverseOf') state.inverseOf ??= '';
  else state.inverseOf = undefined;
}

/** The type-relation fields, in the order the hierarchy pickers show them. */
export const RELATION_FIELDS = ['subTypeOf', 'equivalentTo', 'disjointWith'] as const;
export type RelationField = (typeof RELATION_FIELDS)[number];

/**
 * The types a relation picker offers to add: the kind's own types (a relation joins types of one kind, `other-kind`), never the type itself
 * (`self`) nor one already in the list, sorted.
 */
export function relationChoicesFor(sameKind: readonly string[], self: string, picked: readonly string[] | undefined): string[] {
  const have = new Set(picked ?? []);
  return sameKind.filter(n => n !== self && !have.has(n)).sort((a, b) => a.localeCompare(b));
}

/** A picked target the kind no longer declares: kept in its list and marked, so the declaration can be seen and removed (as B-16 for ends). */
export function isStaleRelationTarget(sameKind: readonly string[], name: string): boolean {
  return !sameKind.includes(name);
}

/** Add a target to a relation list (a type's, or an edge label's hierarchy list, Q-778), once. */
export function addRelation(state: TypeSchemaState, field: RelationField | LabelHierarchyField, name: string): void {
  if (!name) return;
  const list = state[field] ?? [];
  if (!list.includes(name)) state[field] = [...list, name];
}

/** Remove a target; an emptied list is dropped, so the save sends no empty list. */
export function removeRelation(state: TypeSchemaState, field: RelationField | LabelHierarchyField, name: string): void {
  const rest = (state[field] ?? []).filter(n => n !== name);
  state[field] = rest.length ? rest : undefined;
}
