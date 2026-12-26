/**
 * The schema a type is held to (Q-772): its own definition and every ancestor's and equivalent's, as a conjunction.
 *
 * ## What it prevents
 *
 * A record of a subtype is a record of every type above it, so it has to meet what each of them asks. Read by every validator for itself, that is a walk
 * and a combination in each of them, and two that differ in one field would store what the other refuses. One fold makes the schema all of them read.
 *
 * ## What it costs
 *
 * One step for each definition a type inherits, which is what `HIERARCHY_SIZE_MAX` bounds. A definition that nothing narrows is one object for all types
 * that take it: the type's own is handed on as it is, an inherited one is copied once, frozen, for everybody below. A type gets a property object of its own
 * only where two definitions of one property are combined. Where each constraint came from is worked out when somebody asks ({@link inheritedFromOf}).
 *
 * A leaf like the closure it reads.
 */
import { type Hierarchy } from './hierarchy.js';
import { addOwn, objectOf } from './plain-object.js';
import { isFolded, noteStoredForm, RELATION_KINDS, TypeRelations } from './type-closure.js';

type Definition = Readonly<Record<string, unknown>>;

/** What each folded type took from another, by the folded object, made on the first ask: see {@link inheritedFromOf}. */
const INHERITED = new WeakMap<object, () => Readonly<Record<string, string>>>();

/**
 * Where each inherited constraint of a folded type came from, by place: `<property>` for a property the type does not declare itself,
 * `<property>.<field>` for a field of a property it declares (`legs.required`), `namingPattern`. `undefined` for a type that inherits
 * nothing (it is handed back as its own object). A refusal names the ancestor from it ("required by Animal").
 */
export function inheritedFromOf(schema: unknown): Readonly<Record<string, string>> | undefined {
  return typeof schema === 'object' && schema !== null ? INHERITED.get(schema)?.() : undefined;
}

/** The patterns of a folded property beyond the one it carries as `pattern`: a pattern is a conjunction, every declarer's must match. */
const ALSO_PATTERNS = new WeakMap<object, readonly string[]>();

/**
 * The patterns a folded property schema must ALSO match, beside its own `pattern` (the nearest declarer's): those of the other ancestors and
 * equivalents that declare one, nearest first. `[]` for a property with one pattern or none, and for anything not made by the fold.
 */
export function alsoPatternsOf(propertySchema: unknown): readonly string[] {
  return typeof propertySchema === 'object' && propertySchema !== null ? ALSO_PATTERNS.get(propertySchema) ?? [] : [];
}

/** The property fields a fold combines: each other field is the nearest declarer's. */
const COMBINED = new Set(['required', 'enum', 'minimum', 'maximum', 'pattern']);
/** The property fields a fold never takes: what a property says about itself to readers and to the storage's history, not what a record must meet. */
const NOT_INHERITED = new Set(['description', 'renamedFrom']);

/** One property as one type declares it. */
class Declared {
  private forOthers: Definition | undefined;
  private values: ReadonlySet<unknown> | undefined;

  constructor(readonly name: string, readonly definition: Definition) {}

  /** What a type below takes of it: everything but what it says of itself. One object for all of them, frozen, since they share it. */
  get inherited(): Definition {
    if (!this.forOthers) {
      const taken: Record<string, unknown> = {};
      for (const [field, v] of Object.entries(this.definition)) if (!NOT_INHERITED.has(field)) addOwn(taken, field, v);
      this.forOthers = Object.freeze(taken);
    }
    return this.forOthers;
  }

  allows(value: unknown): boolean {
    return (this.values ??= new Set(this.definition['enum'] as unknown[])).has(value);
  }
}

/** A property of a type while it is folded: somebody's object, until something narrows it. */
class Folding {
  private own = false;
  patterns: Set<string> | undefined;

  constructor(private now: Definition, readonly isDeclared: boolean) {
    if (typeof now['pattern'] === 'string') this.patterns = new Set([now['pattern']]);
  }

  get value(): Definition { return this.now; }

  set(field: string, v: unknown): void {
    if (!this.own) { this.now = { ...this.now }; this.own = true; }
    addOwn(this.now as Record<string, unknown>, field, v);
  }

  /** The property as the folded type holds it. Patterns beside the first belong to an object of its own. */
  finished(): Definition {
    if (this.patterns !== undefined && this.patterns.size > 1) {
      if (!this.own) this.now = { ...this.now };
      ALSO_PATTERNS.set(this.now, Object.freeze([...this.patterns].slice(1)));
    }
    return this.now;
  }
}

/** Told what a folded type took from `owner`, by place. */
type Took = (place: string, owner: string) => void;

/** Combines `held`, a property of the folded type, with what `owner` declares for it. */
function combine(held: Folding, theirs: Declared, owner: string, took: Took): void {
  const { name, definition } = theirs, before = held.value;
  // Named per constraint: the type that contributed it, not the first declarer of the property. `required` is named for an inherited property too, since a
  // row "required by" names it.
  const take = (field: string, v: unknown): void => { held.set(field, v); if (held.isDeclared || field === 'required') took(`${name}.${field}`, owner); };
  if (definition['required'] === true && before['required'] !== true) take('required', true);
  const pattern = definition['pattern'], list = definition['enum'], minimum = definition['minimum'], maximum = definition['maximum'];
  if (typeof pattern === 'string') {
    (held.patterns ??= new Set()).add(pattern);
    if (typeof before['pattern'] !== 'string') take('pattern', pattern);
  }
  if (Array.isArray(list)) {
    const mine = Array.isArray(before['enum']) ? before['enum'] as unknown[] : undefined;
    const narrowed = mine ? mine.filter(v => theirs.allows(v)) : [...list as unknown[]];
    if (!mine || narrowed.length < mine.length) take('enum', narrowed);
  }
  if (typeof minimum === 'number' && !(typeof before['minimum'] === 'number' && before['minimum'] >= minimum)) take('minimum', minimum);
  if (typeof maximum === 'number' && !(typeof before['maximum'] === 'number' && before['maximum'] <= maximum)) take('maximum', maximum);
  for (const field of Object.keys(definition)) {
    if (!COMBINED.has(field) && !NOT_INHERITED.has(field) && before[field] === undefined) take(field, definition[field]);
  }
}

/** The types of one kind as they are stored, with the hierarchy they are folded by. */
class KindFold {
  /** Of each type, by its number: its schema and the properties it declares. */
  private readonly schemas: Definition[] = [];
  private readonly declared: Array<readonly Declared[] | undefined> = [];

  constructor(map: Definition, private readonly hierarchy: Hierarchy) {
    for (const name of hierarchy.names) this.schemas.push(objectOf(map[name]));
  }

  private propertiesOf(type: number): readonly Declared[] {
    return this.declared[type] ??= Object.entries(objectOf(this.schemas[type]!['propertySchemas'])).map(([name, ps]) => new Declared(name, objectOf(ps)));
  }

  /** The type `type` with everything it inherits; `undefined` when it inherits nothing, or when its own `$ref` does not resolve. */
  folded(type: number): Definition | undefined {
    const own = this.schemas[type]!, chain = this.hierarchy.nearestFirst(type);
    if (chain.length === 0 || typeof own['_unresolvedRef'] === 'string') return undefined;
    // An ancestor whose `$ref` does not resolve says nothing a record could be held to, and is never skipped: the type is an unresolved one
    // itself, as the ancestor is, naming the ancestor, so no record of it is judged by its own schema alone.
    const broken = chain.find(o => typeof this.schemas[o]!['_unresolvedRef'] === 'string');
    if (broken !== undefined) {
      const unresolved = { ...own, _unresolvedRef: this.schemas[broken]!['_unresolvedRef'] };
      const from = Object.freeze({ _unresolvedRef: this.hierarchy.names[broken]! });
      INHERITED.set(unresolved, () => from);
      return unresolved;
    }
    const out = this.fold(type, chain, () => undefined);
    let from: Readonly<Record<string, string>> | undefined;
    INHERITED.set(out, () => (from ??= this.sourcesOf(type)));
    return out;
  }

  /** The same fold once more, for what it took from where. */
  private sourcesOf(type: number): Readonly<Record<string, string>> {
    const from = new Map<string, string>(), out: Record<string, string> = {};
    this.fold(type, this.hierarchy.nearestFirst(type), (place, owner) => { if (!from.has(place)) from.set(place, owner); });
    for (const [place, owner] of from) addOwn(out, place, owner);
    return Object.freeze(out);
  }

  /** `type` with `chain`, nearest first: see {@link effectiveTypeSchemas}. */
  private fold(type: number, chain: readonly number[], took: Took): Record<string, unknown> {
    const own = this.schemas[type]!, out: Record<string, unknown> = { ...own };
    const properties = new Map<string, Folding>(), rules: Record<string, unknown> = { ...objectOf(own['rules']) };
    let takesProperties = false, takesRules = false, pattern = own['namingPattern'], patternFrom: string | undefined;
    for (const d of this.propertiesOf(type)) properties.set(d.name, new Folding(d.definition, true));
    for (const o of chain) {
      const schema = this.schemas[o]!, owner = this.hierarchy.names[o]!;
      for (const theirs of this.propertiesOf(o)) {
        takesProperties = true;
        const held = properties.get(theirs.name);
        if (held) { combine(held, theirs, owner, took); continue; }
        properties.set(theirs.name, new Folding(theirs.inherited, false));
        took(theirs.name, owner);
        // A requirement is recorded by the type that makes it, whichever of the type's own properties or inherited ones it sits on.
        if (theirs.definition['required'] === true) took(`${theirs.name}.required`, owner);
      }
      // Under `<owner>.<rule>`: a rule name holds no dot (`RULE_NAME_PATTERN`), so an inherited rule never meets an own one.
      for (const [name, rule] of Object.entries(objectOf(schema['rules']))) { takesRules = true; addOwn(rules, `${owner}.${name}`, rule); }
      if (typeof pattern !== 'string' && typeof schema['namingPattern'] === 'string') {
        pattern = schema['namingPattern'];
        patternFrom = owner;
      }
    }
    if (takesProperties) {
      const held: Record<string, unknown> = {};
      for (const [name, property] of properties) addOwn(held, name, property.finished());
      out['propertySchemas'] = held;
    }
    if (takesRules) out['rules'] = rules;
    if (patternFrom !== undefined) {
      out['namingPattern'] = pattern;
      took('namingPattern', patternFrom);
    }
    return out;
  }
}

/**
 * The type schemas of a space as its records are held to them (Q-772): under each entity, fact and chrono type that has ancestors or
 * equivalents in `typeClosure` (refs resolved, RDF `rdfEnabled`), its own definition folded with theirs, nearest first, as a
 * conjunction:
 * - `propertySchemas`: every property of every one of them; `required` united, `enum` intersected, `minimum` and `maximum` tightened,
 *   `pattern` a conjunction (the nearest declarer's is `pattern`, the others are {@link alsoPatternsOf}), every other field (`type`,
 *   `default`, `mergeFn`, `iri`, `carries`) the nearest declarer's. Never taken: a property's `description` and `renamedFrom`, what it says of
 *   itself and of the storage's history. Declarers that disagree where no fold can be right (a type, a unit, an enum nothing satisfies) are
 *   refused at save (`typeRelationIssues`) and fold nothing, so the effective schema holds no empty enum;
 * - `rules`: its own, and each one's under `<Type>.<rule>`;
 * - `namingPattern`: its own, else the nearest declarer's.
 *
 * Not inherited, as OWL subclassing constrains membership only: `retention`, `whenDuePasses`, `suppressEmbeddings`, `description`, the type's
 * `iri` and `renamedFrom` (its storage and presentation policy). An ancestor's own schema is unchanged by its subtypes. What each folded type
 * took from where is {@link inheritedFromOf}.
 *
 * Pure and in memory. A relation the closure ignores (a cycle, a missing target, RDF off, a hierarchy past the limit) folds nothing, so a space with RDF
 * off, or with no relation, gets `typeSchemas` itself back; a type with nothing to inherit keeps its own object. The answer is to be read, never written:
 * its parts are shared between types and with `typeSchemas`.
 */
export function effectiveTypeSchemas<T extends Readonly<Record<string, unknown>> | undefined>(typeSchemas: T, rdfEnabled: boolean): T {
  // What was folded holds everything already.
  if (!rdfEnabled || typeSchemas === undefined || isFolded(typeSchemas)) return typeSchemas;
  const relations = new TypeRelations(typeSchemas, rdfEnabled);
  let out: Record<string, unknown> | undefined;
  for (const kind of RELATION_KINDS) {
    const hierarchy = relations.of(kind)?.settled;
    if (!hierarchy) continue;
    const map = objectOf(typeSchemas[kind]), fold = new KindFold(map, hierarchy);
    let folded: Record<string, unknown> | undefined;
    for (const [type, schema] of Object.entries(map)) {
      const made = fold.folded(hierarchy.ids.get(type)!);
      if (made && made !== schema) addOwn(folded ??= { ...map }, type, made);
    }
    if (folded) (out ??= { ...typeSchemas })[kind] = folded;
  }
  if (!out) return typeSchemas;
  noteStoredForm(out, typeSchemas);
  return out as T;
}
