/**
 * What the type relations of a space mean (`subTypeOf`, `equivalentTo`, `disjointWith`: Q-770), which of them contradict, and the closure the rest make
 * (Q-771). (The schema a type is held to once it takes its ancestors' is `type-fold.ts`.)
 *
 * ## What it prevents
 *
 * A relation must read one way. A cycle, a missing or other-kind target, a disjointness the hierarchy contradicts and a property the hierarchy gives two
 * meanings each make a type mean two things, and every read that walks the hierarchy would pick one by accident (key order, the first one read). One table,
 * {@link TypeRelations}, decides the contradictions: the save doors refuse what it finds. A schema that arrives or is merged from layers is not refused: it
 * loses the fields that contradict, from the top down ({@link withoutContradictoryRelations} takes them out, {@link typeClosure} ignores and names them),
 * so a relation below a contradiction stays when the contradiction is settled above it. None of it depends on the order keys arrived in.
 *
 * ## What it costs
 *
 * One kind's hierarchy is calculated once for one content (`keptByContent`), whoever asks, group by group (`hierarchy.ts`), and past `HIERARCHY_SIZE_MAX`
 * it is not read: a save is refused, and what is stored keeps its fields and reads no hierarchy of that kind (Q-1256). The contradictions are given one at
 * a time and their sentences are made when somebody asks, since a schema can hold far more of them than an answer says.
 *
 * Property names and type names are a peer's: every index this module builds from them is a `Map`, never a plain object, so a type called `toString` is a
 * type and nothing else.
 *
 * A leaf: pure, imports the calculation, the vocabulary and the naming of a refusal, and reads no library and no instance. A caller resolves a `$ref`
 * before handing a map in; what a `$ref` left unresolved would define is not judged.
 */
import { ascending, Hierarchy, keptByContent, numbered, numbersOf, tooLargeSentence, type Links } from './hierarchy.js';
import { byCodePoint, q, quoteAll, quoteOthers } from './names-in-a-refusal.js';
import { addOwn, objectOf } from './plain-object.js';
import { PropertyConflicts, type PropertyReason } from './property-conflicts.js';
import { RDF_TYPE_RELATION_FIELDS } from './rdf-fixed-definitions.js';
import { KNOWLEDGE_TYPES } from './vocabulary.js';

/** The two fields a type hierarchy is made of (Q-770), and the one that keeps two types apart. */
const PARENT = RDF_TYPE_RELATION_FIELDS[0], EQUIVALENT = RDF_TYPE_RELATION_FIELDS[1], APART = RDF_TYPE_RELATION_FIELDS[2];

/** The kinds whose types may declare a relation: every kind but the edge, whose labels read by their own declarations (`labelReadings`). */
export const RELATION_KINDS: readonly string[] = Object.freeze(KNOWLEDGE_TYPES.filter(k => k !== 'edge'));

/** Why a relation contradicts. */
export type TypeRelationReason =
  | 'edge-scoped' | 'rdf-off' | 'self' | 'missing' | 'other-kind' | 'cycle' | 'disjoint-with-equivalent' | 'disjoint-with-related'
  | 'shared-subtype' | 'redefined-pattern' | 'hierarchy-too-large' | PropertyReason;

/**
 * One contradicting relation: the type that makes it, the field (a relation field, or `propertySchemas.<p>` for a property the hierarchy
 * gives two meanings), why, the other type it names when it names one, and the sentence a refusal says (naming both).
 */
export interface TypeRelationIssue {
  readonly kind: string;
  readonly type: string;
  readonly field: string;
  readonly reason: TypeRelationReason;
  readonly name?: string;
  readonly message: string;
}

/** A {@link TypeRelationIssue} whose sentence is made when somebody asks for it; rows that say one sentence together follow one another with the same `say`. */
export interface TypeRelationRow extends Omit<TypeRelationIssue, 'message'> {
  readonly say: () => string;
}

/**
 * The reasons that are found only by reading what a type lies below: past the limit nobody can say them, so a schema can hold one unseen (Q-1256). Every
 * other reason is found whatever the size is.
 */
export const REASONS_IN_THE_LINES: ReadonlySet<TypeRelationReason> = new Set<TypeRelationReason>([
  'disjoint-with-equivalent', 'disjoint-with-related', 'shared-subtype', 'redefined-type', 'redefined-carries', 'enum-widens', 'enum-empty', 'parents-disagree']);

type Visit = (row: TypeRelationRow) => void;

/** How the field of a contradiction in a property begins; the property's name follows. */
export const PROPERTY_PLACE = 'propertySchemas.';

/** The name an issue drops or ignores: `<kind>:<type>.<field>`. */
export const relationPlace = (issue: Pick<TypeRelationIssue, 'kind' | 'type' | 'field'>): string => `${issue.kind}:${issue.type}.${issue.field}`;

type Defs = Readonly<Record<string, unknown>>;
/** The distinct strings a list holds, in order (a value that is no list names none): how every closure reads a declared list of names. */
export const namesIn = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string'))] : []);
const relationOf = (schema: unknown, field: string): string[] => namesIn(objectOf(schema)[field]);
/** A type whose `$ref` nobody resolved: what it would define is not known, so what it lists beside it is not judged. */
const isUnresolved = (schema: unknown): boolean => typeof objectOf(schema)['$ref'] === 'string';
/**
 * The names a type's relation `field` lists, as a sorted set: how the closure reads a list, so two orders of one list are one relation.
 * `undefined` when the type declares no such list at all (a field that is not a list is not a relation here).
 */
export const relationTargetsOf = (schema: unknown, field: string): string[] | undefined => (Array.isArray(objectOf(schema)[field]) ? relationOf(schema, field).sort() : undefined);

/**
 * The relation fields (of `among`: all three by default) a type schema declares, each a non-empty list. THE one reading of "does this type
 * declare a relation": the switch-off warning's list, the arrival check, a rule's "inherits" and an extraction's proposal all ask it, so
 * none can read a list that is not empty differently.
 */
export function declaredRelationFields(schema: unknown, among: readonly string[] = RDF_TYPE_RELATION_FIELDS): string[] {
  const o = objectOf(schema);
  return among.filter(f => Array.isArray(o[f]) && (o[f] as unknown[]).length > 0);
}

// ── One kind ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const NO_NUMBERS: readonly number[] = Object.freeze([]);
const NONE: readonly string[] = Object.freeze([]);

/** For each number the numbers that list it, in order: the lists turned round. */
function turnedRound(lists: ReadonlyArray<readonly number[]>): ReadonlyArray<readonly number[]> {
  const out: Array<readonly number[]> = lists.map(() => NO_NUMBERS), made = new Map<number, number[]>();
  lists.forEach((targets, i) => targets.forEach(t => { const held = made.get(t); if (held) held.push(i); else made.set(t, [i]); }));
  for (const [t, from] of made) out[t] = from;
  return out;
}

/** What the types of one kind say of one another, calculated from a copy of its own: the part of every answer that depends on one kind alone. */
export class KindRelations {
  /** The hierarchy with every relation read as it is stated: what a save is judged by. */
  readonly stated: Hierarchy;
  readonly weight: number;
  /** For each type the types it says it shares no member with, as far as they are read. */
  readonly apart: ReadonlyArray<readonly number[]>;
  readonly conflicts: PropertyConflicts;
  private readonly links: Links;
  private withoutContradictions: Hierarchy | undefined;
  private readonly onRing = new Map<number, { readonly ring: readonly number[]; readonly others: (self: string) => string }>();
  private ringMembers: ReadonlySet<number> | undefined;
  private children: ReadonlyArray<readonly number[]> | undefined;
  private keptApart: { readonly by: ReadonlyArray<readonly number[]>; readonly from: ReadonlyArray<readonly number[]> } | undefined;

  constructor(copy: unknown) {
    const defs = objectOf(copy), { names, ids } = numbered(Object.keys(defs)), schemas = names.map(name => objectOf(defs[name]));
    // A field with an entry that cannot be one (the type itself, a type the kind does not hold) is refused whole, so it is not read at all.
    const read = (field: string): Array<readonly number[]> => schemas.map((schema, i) => {
      const listed = relationOf(schema, field);
      return isUnresolved(schema) || listed.every(name => name !== names[i] && ids.has(name)) ? numbersOf(ids, listed, i) : NO_NUMBERS;
    });
    this.links = { names, ids, parents: read(PARENT), equivalents: read(EQUIVALENT) };
    this.apart = read(APART);
    this.conflicts = new PropertyConflicts(schemas);
    this.stated = new Hierarchy(this.links, { passing: this.conflicts, apart: this.apart });
    for (const ring of this.stated.rings) {
      const about = { ring, others: quoteOthers(ring.map(i => names[i]!)) };
      for (const i of ring) this.onRing.set(i, about);
    }
    const hierarchiesKept = this.isSettled ? 1 : 2;
    this.weight = this.stated.size * hierarchiesKept;
  }

  /** Nothing in the hierarchy contradicts, or it is not read at all. */
  private get isSettled(): boolean {
    return this.stated.tooLarge || (this.stated.rings.length === 0 && this.stated.contradicting.size === 0);
  }

  /** The hierarchy with its contradictions taken out from the top down: what a space reads. */
  get settled(): Hierarchy {
    return this.withoutContradictions ??= this.isSettled ? this.stated : new Hierarchy(this.links, { passing: this.conflicts, settle: true, apart: this.apart });
  }

  get tooLarge(): boolean { return this.stated.tooLarge || this.settled.tooLarge; }

  /** The ring `type` is on: another member of it, and what a sentence says of all the others. */
  ringOf(type: number): { readonly other: number; readonly others: (self: string) => string } | undefined {
    const about = this.onRing.get(type);
    return about && { other: about.ring[0] === type ? about.ring[1]! : about.ring[0]!, others: about.others };
  }

  /** What the links of `type` say that is read as stated: a parent, or only an equivalent. */
  linksOf(type: number): { readonly parents: boolean; readonly equivalents: boolean } {
    return { parents: this.links.parents[type]!.length > 0, equivalents: this.links.equivalents[type]!.length > 0 };
  }

  /** The types that list `type` as their parent. */
  childrenOf(type: number): readonly number[] {
    return (this.children ??= turnedRound(this.settled.parents))[type]!;
  }

  /** The types `type` is kept apart from by its own word, and those that say so of it. */
  apartFrom(type: number): readonly [readonly number[], readonly number[]] {
    if (!this.keptApart) {
      const by = this.apart.map((targets, i) => (targets.some(d => sharesMembers(this.settled, i, d)) ? NO_NUMBERS : targets));
      this.keptApart = { by, from: turnedRound(by) };
    }
    return [this.keptApart.by[type]!, this.keptApart.from[type]!];
  }

  /**
   * Whether a space does not read `field` of `type` for what the hierarchy says: a ring takes the parents of its members, a contradiction both links, and past
   * the limit no link is read. `alone`: only what the schema contradicts by itself, not what the limit of this release leaves out.
   */
  isTakenOut(type: number, field: string, alone: boolean): boolean {
    if (field === APART) return this.apart[type]!.length > 0 && this.apartFrom(type)[0].length === 0;
    // Also a ring that stands only since equivalents were told apart: until then its types were one group.
    this.ringMembers ??= new Set(this.settled.rings.flat());
    if (field === PARENT && this.ringMembers.has(type)) return true;
    return this.tooLarge ? !alone : this.settled.contradicting.has(type);
  }
}

/** Whether the hierarchy gives `type` and `other` members in common: they are one group, one lies above the other, or a type lies below both. */
const sharesMembers = (h: Hierarchy, type: number, other: number): boolean =>
  h.inLineOf(type, other) || h.inLineOf(other, type) || h.sharedBelow(type, other).length > 0;

/** The relations of the types `defs` of `kind`, calculated once for one content; `undefined` for a kind in which no type declares one. */
function relationsOf(kind: string, defs: Defs): KindRelations | undefined {
  for (const name in defs) if (Object.hasOwn(defs, name) && declaredRelationFields(defs[name]).length > 0) return keptByContent(kind, defs, copy => new KindRelations(copy));
  return undefined;
}

// ── Every contradiction ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const itself = (kind: string, type: string, field: string): string => `${kind} ${q(type)} declares ${field} ${q(type)}, itself: remove it`;
/** For each kind the one sentence that all its types past the limit say together. */
const TOO_MANY: ReadonlyMap<string, () => string> = new Map(RELATION_KINDS.map(kind => [kind, () => tooLargeSentence(`${kind} types`, 'inherited types and definitions',
  'Put fewer properties on types that many others lie below, shorten long lines of subtypes, or split the types over two spaces')] as const));

/**
 * The relation fields in which a type names itself: the one contradiction a type decides alone, so the type body asks it for each type by itself.
 */
export function selfRelationIssues(kind: string, type: string, schema: unknown): Array<{ readonly field: string; readonly message: string }> {
  if (!RELATION_KINDS.includes(kind) || isUnresolved(schema)) return [];
  return declaredRelationFields(schema).filter(field => relationOf(schema, field).includes(type)).map(field => ({ field, message: itself(kind, type, field) }));
}

/**
 * Every contradiction of the type relations in `typeSchemas` (every kind; a caller resolves each `$ref` first, or it declares nothing), with
 * RDF `rdfEnabled`. Decided from the map alone and free of key order: every type on a cycle is named, and a property conflict is named at
 * the type that declares the property or, declaring none, at the type whose parents first disagree. The save doors refuse what it finds
 * (`typeSchemasRefusal`).
 */
export class TypeRelations {
  readonly maps: Defs;
  private readonly kinds = new Map<string, KindRelations | undefined>();

  constructor(typeSchemas: Readonly<Record<string, unknown>> | undefined, private readonly rdfEnabled: boolean) {
    this.maps = objectOf(typeSchemas);
  }

  /** The relations of `kind`, calculated on the first ask; `undefined` when it has none to read: no type declares one, or RDF is off. */
  of(kind: string): KindRelations | undefined {
    if (!this.rdfEnabled || !RELATION_KINDS.includes(kind)) return undefined;
    if (!this.kinds.has(kind)) this.kinds.set(kind, relationsOf(kind, objectOf(this.maps[kind])));
    return this.kinds.get(kind);
  }

  /**
   * Every contradiction, one after another: the fields as written, then kind by kind the rings, the limit, the types kept apart and the properties.
   * `isPassedOver`: a type whose properties the caller need not hear about. It is asked only of a type that contradicts something in them.
   */
  each(visit: Visit, isPassedOver: (kind: string, type: string) => boolean = () => false): void {
    for (const [kind, defs] of Object.entries(this.maps)) for (const [type, schema] of Object.entries(objectOf(defs))) this.asWritten(kind, type, schema, visit);
    for (const kind of RELATION_KINDS) {
      const relations = this.of(kind);
      if (!relations) continue;
      const { names, contradicting } = relations.stated;
      for (const part of [this.onRing, this.pastTheLimit, this.notApart]) for (let i = 0; i < names.length; i++) part.call(this, kind, relations, i, visit);
      for (const i of ascending([...contradicting])) if (!isPassedOver(kind, names[i]!)) this.byProperty(kind, relations, i, visit);
    }
  }

  /** The contradictions of one type: those in its relation fields, or (`inProperties`) those in the properties the hierarchy gives it. */
  eachOf(kind: string, type: string, inProperties: boolean, visit: Visit): void {
    const defs = objectOf(this.maps[kind]);
    if (!Object.hasOwn(defs, type)) return;
    if (!inProperties) this.asWritten(kind, type, defs[type], visit);
    const relations = this.of(kind), i = relations?.stated.ids.get(type);
    if (!relations || i === undefined) return;
    for (const part of inProperties ? [this.byProperty] : [this.onRing, this.pastTheLimit, this.notApart]) part.call(this, kind, relations, i, visit);
  }

  /**
   * Each relation field that says something and is not read, once, in the order of the map. `alone`: only what a LAYER contradicts by itself. It cannot judge a
   * missing or other-kind target, which may come with another layer or the own definitions, nor the limit, which is this release's and not the schema's.
   */
  eachUnread(alone: boolean, visit: (kind: string, type: string, field: string) => void): void {
    for (const [kind, defs] of Object.entries(this.maps)) {
      const relations = this.of(kind);
      for (const [type, schema] of Object.entries(objectOf(defs))) {
        for (const field of declaredRelationFields(schema)) {
          const listed = relationOf(schema, field);
          if (listed.length === 0) continue;
          const i = relations?.stated.ids.get(type);
          if (this.isMalformed(kind, type, schema, listed, alone) || (relations !== undefined && i !== undefined && relations.isTakenOut(i, field, alone))) visit(kind, type, field);
        }
      }
    }
  }

  private isMalformed(kind: string, type: string, schema: unknown, listed: readonly string[], alone: boolean): boolean {
    if (isUnresolved(schema)) return false;
    if (!RELATION_KINDS.includes(kind) || listed.includes(type)) return true;
    return !alone && (!this.rdfEnabled || listed.some(target => !this.holds(kind, target)));
  }

  private holds(kind: string, type: string): boolean { return Object.hasOwn(objectOf(this.maps[kind]), type); }

  /** The refusals of the relation fields as written: on an edge type, while RDF is off, a type naming itself, a target the kind does not hold. */
  private asWritten(kind: string, type: string, schema: unknown, visit: Visit): void {
    const declared = declaredRelationFields(schema);
    if (declared.length === 0 || isUnresolved(schema)) return;
    const where = `${kind} ${q(type)}`;
    for (const field of declared) {
      const targets = relationOf(schema, field);
      if (targets.length === 0) continue;
      if (!RELATION_KINDS.includes(kind)) {
        visit({ kind, type, field, reason: 'edge-scoped',
          say: () => `${where} declares ${field}: an edge label's hierarchy is not declared this way, only an entity, fact or chrono type's` });
        continue;
      }
      if (!this.rdfEnabled) {
        visit({ kind, type, field, reason: 'rdf-off',
          say: () => `${where} declares ${field} ${quoteAll(targets)} while the space has RDF off: a type relation is an RDF declaration, so switch RDF on first or remove it` });
        continue;
      }
      for (const t of targets.sort()) {
        if (t === type) visit({ kind, type, field, reason: 'self', name: t, say: () => itself(kind, type, field) });
        else if (!this.holds(kind, t)) {
          const other = RELATION_KINDS.find(k => k !== kind && this.holds(k, t));
          visit(other
            ? { kind, type, field, reason: 'other-kind', name: t,
              say: () => `${where} declares ${field} ${q(t)}, which is a ${other} type, not a ${kind} type: a relation joins types of one kind` }
            : { kind, type, field, reason: 'missing', name: t, say: () => `${where} declares ${field} ${q(t)}, which this space has no ${kind} type of` });
        }
      }
    }
  }

  /** A type on a cycle, named with the ring it is on. */
  private onRing(kind: string, relations: KindRelations, i: number, visit: Visit): void {
    const about = relations.ringOf(i);
    if (!about) return;
    const { names } = relations.stated, type = names[i]!;
    visit({ kind, type, field: PARENT, reason: 'cycle', name: names[about.other]!, say: () =>
      `${kind} ${q(type)} is on a ${PARENT} cycle with ${about.others(type)}: types that are each other's subtypes are one type, so declare ${EQUIVALENT} instead` });
  }

  /**
   * The types of a kind of which nothing is read once its contradictions are taken out, although it can be read as it is stated. {@link each} does not tell
   * it: it is no contradiction of what is written, and only a save that switches the reading off is answerable for it.
   */
  eachPastTheLimitWhenSettled(kind: string, visit: Visit): void {
    const relations = this.of(kind);
    if (!relations || relations.stated.tooLarge || !relations.tooLarge) return;
    for (let i = 0; i < relations.stated.names.length; i++) this.joining(kind, relations, i, visit);
  }

  /** A type that joins a hierarchy past the limit: each of them, since each is part of what is too much. */
  private pastTheLimit(kind: string, relations: KindRelations, i: number, visit: Visit): void {
    if (relations.stated.tooLarge) this.joining(kind, relations, i, visit);
  }

  /** Whether `type` joins a hierarchy of which nothing is read, since it is past the limit as it is stated or once its contradictions are taken out. */
  joinsUnread(kind: string, type: string): boolean {
    const relations = this.of(kind), i = relations?.stated.ids.get(type);
    if (!relations?.tooLarge || i === undefined) return false;
    const { parents, equivalents } = relations.linksOf(i);
    return parents || equivalents;
  }

  private joining(kind: string, relations: KindRelations, i: number, visit: Visit): void {
    const { parents, equivalents } = relations.linksOf(i);
    if (parents || equivalents) visit({ kind, type: relations.stated.names[i]!, field: parents ? PARENT : EQUIVALENT, reason: 'hierarchy-too-large', say: TOO_MANY.get(kind)! });
  }

  /** The disjointness the hierarchy contradicts: with an equivalent, with an ancestor or subtype, or beside a type below both. */
  private notApart(kind: string, relations: KindRelations, i: number, visit: Visit): void {
    const h = relations.stated, type = h.names[i]!;
    for (const d of relations.apart[i]!) {
      if (!sharesMembers(h, i, d)) continue;
      const name = h.names[d]!, said = `${kind} ${q(type)} declares ${APART} ${q(name)}`, at = { kind, type, field: APART, name };
      if (h.groupOf[i] === h.groupOf[d]) {
        visit({ ...at, reason: 'disjoint-with-equivalent', say: () => `${said}, which it is equivalent to: a type cannot share no member with itself` });
      } else if (h.inLineOf(i, d) || h.inLineOf(d, i)) {
        const [sub, sup] = h.inLineOf(i, d) ? [type, name] : [name, type];
        visit({ ...at, reason: 'disjoint-with-related',
          say: () => `${said}, but ${q(sub)} is a subtype of ${q(sup)}: every ${q(sub)} is a ${q(sup)}, so the two cannot be disjoint` });
      } else {
        visit({ ...at, reason: 'shared-subtype', say: () => {
          const shared = h.sharedBelow(i, d).map(x => h.names[x]!);
          return `${said}, but ${quoteAll(shared)} ${shared.length === 1 ? 'is a subtype' : 'are subtypes'} of both: disjoint types share no member`;
        } });
      }
    }
  }

  /** The properties the hierarchy gives two meanings, named where the conflict begins. */
  private byProperty(kind: string, relations: KindRelations, i: number, visit: Visit): void {
    if (!relations.stated.contradicting.has(i)) return;
    const type = relations.stated.names[i]!;
    // The contradictions of one property follow one another, and there can be far more of them than properties: its field is written once.
    let about: string | undefined, field = '';
    relations.conflicts.eachOf(relations.stated, i, ({ property, reason, name, say }) => {
      if (property !== about) { about = property; field = `${PROPERTY_PLACE}${property}`; }
      visit({ kind, type, field, reason, name, say: () => say(`${kind} ${q(type)}`) });
    });
  }
}

/** An issue with its sentence, as a refusal carries it. */
const issueOf = ({ kind, type, field, reason, name, say }: TypeRelationRow): TypeRelationIssue =>
  ({ kind, type, field, reason, ...(name === undefined ? {} : { name }), message: say() });

/** Every contradiction of `typeSchemas` ({@link TypeRelations}), each with its sentence: for a reader that shows them all. */
export function typeRelationIssues(typeSchemas: Readonly<Record<string, unknown>> | undefined, rdfEnabled: boolean): TypeRelationIssue[] {
  const issues: TypeRelationIssue[] = [];
  new TypeRelations(typeSchemas, rdfEnabled).each(row => { issues.push(issueOf(row)); });
  return issues;
}

/**
 * `typeSchemas` without the relation fields a LAYER contradicts alone, for the arrival reader before its strict parse, and their names, sorted. Judged with
 * RDF on, so the switch of the space it lands in decides nothing here. A type that contradicts what it inherits loses both of its links, so it stands with
 * its own properties; every other field, type and kind stays the object it was.
 */
export function withoutContradictoryRelations(typeSchemas: Readonly<Record<string, unknown>> | undefined): { typeSchemas: Record<string, unknown>; dropped: string[] } {
  const relations = new TypeRelations(typeSchemas, true), dropped: string[] = [], gone = new Map<string, Map<string, Set<string>>>();
  relations.eachUnread(true, (kind, type, field) => {
    dropped.push(relationPlace({ kind, type, field }));
    const types = gone.get(kind) ?? new Map<string, Set<string>>();
    gone.set(kind, types.set(type, (types.get(type) ?? new Set<string>()).add(field)));
  });
  const maps: Record<string, unknown> = { ...relations.maps };
  for (const [kind, types] of gone) {
    const defs: Record<string, unknown> = { ...objectOf(maps[kind]) };
    for (const [type, fields] of types) {
      const def: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(objectOf(defs[type]))) if (!fields.has(k)) addOwn(def, k, v);
      addOwn(defs, type, def);
    }
    addOwn(maps, kind, defs);
  }
  return { typeSchemas: maps, dropped: dropped.sort() };
}

// ── What a space reads ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the type relations of one meta read as. Every list is sorted, so no answer depends on key order. */
export interface TypeClosure {
  /** Every ancestor of `t` (through equivalents too); `[]` for a type with none, or one the space does not declare. */
  ancestorsOf(kind: string, t: string): readonly string[];
  /** Every type `t` is an ancestor of. */
  subtypesOf(kind: string, t: string): readonly string[];
  /** The types `t` itself declares `subTypeOf`: its direct parents, which the closure's ancestors are made of. */
  parentsOf(kind: string, t: string): readonly string[];
  /** The types that declare `subTypeOf` `t`: its direct children. */
  childrenOf(kind: string, t: string): readonly string[];
  /** Every type equivalent to `t`, declared on either side. */
  equivalentsOf(kind: string, t: string): readonly string[];
  /** What "a `t`" selects: `t`, its equivalents and every subtype of either; `[t]` for a type the space does not declare. */
  readingOf(kind: string, t: string): readonly string[];
  /**
   * The types `t` inherits from, nearest first: the fewest links away, and by name among those as far away. Every reader that asks "the nearest that
   * declares it" (a property's address, bundle-277 H2) takes this order, so no reader keeps a second walk that could name another declarer than the fold.
   */
  inheritanceOrder(kind: string, t: string): readonly string[];
  /** Whether a declared disjointness holds between `a` and `b` (either side, through equivalents and ancestors). */
  disjoint(kind: string, a: string, b: string): boolean;
  /** The types `t` is declared disjoint with on either side (`t` declares it, or it declares `t`): direct links, never through the closure. */
  disjointsOf(kind: string, t: string): readonly string[];
  /** Each relation the closure ignores, as `kind:Type.field`, sorted: what contradicts, with what lacks its target and what the limit leaves out. */
  readonly ignored: readonly string[];
  /** The kinds whose hierarchy is past `HIERARCHY_SIZE_MAX` and is not read (Q-1256). */
  readonly tooLarge: readonly string[];
  /** Whether `kind` is one of them. */
  isTooLarge(kind: string): boolean;
  /** How much the types of `kind` inherit from one another, as the limit counts it; 0 for a kind without a relation. */
  sizeOf(kind: string): number;
  /** How many answers the closure holds. Only a declared type is ever held, so it is bounded by the schema, never by what a caller asks. */
  memoSize(): number;
}

/**
 * For the types of a space as its records are held to them (`effectiveTypeSchemas`), the types as they are stored. A folded type repeats what it inherits, so
 * judged by itself it would seem to say a contradiction that only an ancestor says: every closure is read from the stored form (Q-1256).
 */
const STORED_FORM = new WeakMap<object, Readonly<Record<string, unknown>>>();
export const noteStoredForm = (folded: object, stored: Readonly<Record<string, unknown>>): void => { STORED_FORM.set(folded, stored); };
export const isFolded = (typeSchemas: object): boolean => STORED_FORM.has(typeSchemas);
/** The types as they are stored: what `typeSchemas` was folded from, or `typeSchemas` itself. */
export const storedFormOf = (typeSchemas: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => STORED_FORM.get(typeSchemas) ?? typeSchemas;

/**
 * The type closure of `typeSchemas` (refs resolved) with RDF `rdfEnabled`. TOLERANT: a relation the table flags (a cycle two layers made
 * together, a missing target, RDF off) is ignored and named, never thrown, and comes back to life when what it lacked arrives.
 */
export function typeClosure(typeSchemas: Readonly<Record<string, unknown>> | undefined, rdfEnabled: boolean): TypeClosure {
  const all = new TypeRelations(typeSchemas && storedFormOf(typeSchemas), rdfEnabled);
  const memo = new Map<string, readonly string[]>();
  let ignored: readonly string[] | undefined, tooLarge: readonly string[] | undefined;
  /** An answer about a type the space declares, made once; an answer for a type it does not declare is made and held by no one. */
  const answer = (ask: string, kind: string, t: string, make: (relations: KindRelations, id: number) => readonly number[], without: () => readonly string[] = () => NONE): readonly string[] => {
    if (!RELATION_KINDS.includes(kind) || !Object.hasOwn(objectOf(all.maps[kind]), t)) return without();
    const key = `${ask}\u0000${kind}\u0000${t}`, held = memo.get(key);
    if (held) return held;
    const relations = all.of(kind), id = relations?.settled.ids.get(t);
    const out = relations === undefined || id === undefined ? without() : Object.freeze(make(relations, id).map(i => relations.settled.names[i]!));
    memo.set(key, out);
    return out;
  };
  const isTooLarge = (kind: string): boolean => all.of(kind)?.tooLarge === true;
  const inOrder = (...lists: ReadonlyArray<readonly number[]>): readonly number[] => [...new Set(lists.flat())].sort((a, b) => a - b);
  return {
    ancestorsOf: (kind, t) => answer('a', kind, t, ({ settled }, i) => settled.above(i)),
    subtypesOf: (kind, t) => answer('s', kind, t, ({ settled }, i) => settled.under(i)),
    parentsOf: (kind, t) => answer('p', kind, t, ({ settled }, i) => settled.parents[i]!),
    childrenOf: (kind, t) => answer('c', kind, t, (relations, i) => relations.childrenOf(i)),
    equivalentsOf: (kind, t) => answer('e', kind, t, ({ settled }, i) => settled.alike(i).filter(x => x !== i)),
    readingOf: (kind, t) => answer('r', kind, t, ({ settled }, i) => inOrder(settled.alike(i), settled.under(i)), () => Object.freeze([t])),
    inheritanceOrder: (kind, t) => answer('o', kind, t, ({ settled }, i) => settled.nearestFirst(i)),
    disjointsOf: (kind, t) => answer('d', kind, t, (relations, i) => inOrder(...relations.apartFrom(i))),
    disjoint: (kind, a, b) => {
      const relations = all.of(kind), h = relations?.settled, i = h?.ids.get(a), j = h?.ids.get(b);
      if (!relations || !h || i === undefined || j === undefined) return false;
      const says = (of: number, meets: number): boolean => [...h.alike(of), ...h.above(of)].some(x => relations.apartFrom(x)[0].some(d => h.inLineOf(meets, d)));
      return says(i, j) || says(j, i);
    },
    get ignored() {
      if (!ignored) {
        const places: string[] = [];
        all.eachUnread(false, (kind, type, field) => { places.push(relationPlace({ kind, type, field })); });
        ignored = Object.freeze(places.sort());
      }
      return ignored;
    },
    get tooLarge() { return tooLarge ??= Object.freeze(RELATION_KINDS.filter(isTooLarge)); },
    isTooLarge,
    sizeOf: (kind) => all.of(kind)?.settled.size ?? 0,
    memoSize: () => memo.size,
  };
}

/** What an entity type lies below, for the reader of an edge label's ends. */
export interface EntityAncestors {
  (type: string): readonly string[];
  /** The entity types inherit too much to be read, so whether a type lies below another cannot be said (Q-1256); absent, it can. */
  readonly areTooLarge?: () => boolean;
}

/**
 * The entity ancestors of a type of `typeSchemas` (the space's type closure, RDF `rdfEnabled`): what a sub-label's endpoint is read against its
 * parent's endpoints (`endpoints-outside-parent`, Q-778). The closure is made on the first ask, since only a sub-label under a parent with
 * endpoints asks; without type schemas there is none to make and every type has no ancestors. THE one getter: the save doors, the readings
 * memo and the RDF reader each ask it, so none can read a type's ancestors from another closure.
 */
export function entityAncestorsIn(typeSchemas: Readonly<Record<string, unknown>> | undefined, rdfEnabled: boolean): EntityAncestors {
  if (typeSchemas === undefined) return () => NONE;
  let closure: TypeClosure | undefined;
  const made = (): TypeClosure => (closure ??= typeClosure(typeSchemas, rdfEnabled));
  return Object.assign((type: string) => made().ancestorsOf('entity', type), { areTooLarge: () => made().isTooLarge('entity') });
}
