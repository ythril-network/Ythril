/**
 * Every RDF address of a space: its types and properties, its records, files and agents, its graph and its schema (Q-748, design r4 §4.3).
 *
 * ## What it prevents
 *
 * A second builder. The record mapper, the schema export and the export doors (slices B to D) all need names; one that wrote
 * `base + 'entity/' + id` would break on the first id holding a space, a `/` or a `>`, and two builders would give one record two addresses.
 * So this module is the ONLY one that joins a base or a vocab to a name, and it encodes every name through the schema package's two
 * encoders (`iriSegment` for a path segment, `iriFragment` for a fragment). `a-term-iri-is-one-rule-for-every-type-and-property.test.js`
 * refuses any other module that does either.
 *
 * ## The rules, inside, so no caller can drop them
 *
 * - **RDF is off until switched on.** Every function throws {@link RdfNotEnabled} for a meta with no `rdf`, `enabled: false` or no base:
 *   nothing is named for a space that did not ask to be.
 * - **An explicit `iri` wins** (a type's or a property's), else the W3C Direct Mapping's shape (owner, 2026-11-19): a type is the document
 *   `<vocab><kind>/<seg(type)>` and its property the fragment `<vocab><kind>/<seg(type)>#<frag(prop)>`. An untyped entity is the class
 *   `ythril:Untyped` and its properties are fragments of the kind's own document (`<vocab>entity#<frag(prop)>`); a file has no type:
 *   `<vocab>file#<frag(prop)>`. A library group's namespace names a type `<ns><seg(type)>` and its property `<ns><seg(type)>#<frag(prop)>`;
 *   a shape is `<base>schema/shape/<kind>/<seg(type)>[#<frag(prop)>]`. An empty name has no address: the encoders throw.
 * - The meta handed in is the RESOLVED one (library `$ref`s inlined), as the fingerprint reads it, so an entry's `iri` is seen.
 *
 * Pure: it reads only what it is handed.
 */
import { KNOWLEDGE_TYPES, RDF_FIXED_LABELS, RESERVED_PREFIXES, iriFragment, iriSegment, isFixedDefinition, type KnowledgeType, type SpaceMeta } from '@ythril-network/schema';
import { byCodePoint, canonicalJson, firstOf, storedFormOf } from '@ythril-network/schema/internal';
import { RDF_RESERVED_PREDICATES, STANDARD_PREFIXES, YTHRIL_NS } from './ythril-vocabulary.js';
import { CDT_NS, typeSchemaOf, typeSchemasOf } from './literals.js';
import { addressesOfProperty, namesPropertyAddress, ownIriOfProperty, primaryAddressOfProperty } from './property-home.js';

/** Thrown when a space has RDF off: nothing of it may be named. `code` is the refusal every RDF door answers with (409). */
export class RdfNotEnabled extends Error {
  readonly code = 'rdf_not_enabled';
  constructor() {
    super('RDF is not enabled for this space: set meta.rdf.enabled to true first');
    this.name = 'RdfNotEnabled';
  }
}

/** What a term is named for: a knowledge type, or a file (files have no types, only properties). */
export type TermKind = KnowledgeType | 'file';
/** What a record address is built for. */
export type RecordKind = KnowledgeType | 'file';

/** The base and vocab of a space with RDF on, or a throw. The one reading of a meta's names: the reverse rule (`term-reverse.ts`) takes them from here. */
export function namesOf(meta: Pick<SpaceMeta, 'rdf'> | undefined): { base: string; vocab: string } {
  const rdf = meta?.rdf;
  if (!rdf || rdf.enabled !== true || typeof rdf.base !== 'string' || rdf.base === '') throw new RdfNotEnabled();
  return { base: rdf.base, vocab: rdf.vocab ?? defaultVocabFor(rdf.base) };
}

/** The vocab a base has when none is set: `<base>vocab/`. */
export function defaultVocabFor(base: string): string {
  return base.concat('vocab/');
}

/** The base a space takes at its first enable: `<publicUrl>/ld/<seg(spaceId)>/`, `publicUrl` without its trailing `/`. */
export function defaultBaseFor(publicUrl: string, spaceId: string): string {
  return `${publicUrl.replace(/\/+$/, '')}/ld/${iriSegment(spaceId)}/`;
}

type TypeDef = { iri?: unknown; propertySchemas?: Record<string, { iri?: unknown; type?: unknown } | undefined> };

/** The definition of `type` of `kind` in `meta`, own keys only, or undefined. */
function typeDefOf(meta: SpaceMeta, kind: string, type: string): TypeDef | undefined {
  return typeSchemaOf(meta, kind, type) as TypeDef | undefined;
}

/** The document of a type under the vocab: `<vocab><kind>/<type>`, and `<vocab><kind>` for an untyped record or a file, whose properties it holds. */
function documentOf(vocab: string, kind: TermKind, type: string | null): string {
  return kind === 'file' || type === null ? vocab.concat(kind) : [vocab.concat(kind), iriSegment(type)].join('/');
}

/**
 * The address of a type (no `prop`) or of a property of it. `type` is `null` for an untyped entity and for a file. An explicit `iri` on the
 * type or the property wins; otherwise the vocab names it.
 */
export function resolveTermIri(meta: SpaceMeta, kind: TermKind, type: string | null, prop?: string): string {
  const { vocab } = namesOf(meta);
  const def = kind !== 'file' && type !== null ? typeDefOf(meta, kind, type) : undefined;
  const document = documentOf(vocab, kind, type);
  if (prop === undefined) {
    if (typeof def?.iri === 'string') return def.iri;
    if (type === null) return YTHRIL_NS.concat('Untyped');
    return fixedTermIri(meta, kind, type, def) ?? document;
  }
  // A property's primary address: its first namer's along the hierarchy (`property-home.ts`), the path of the type's shape.
  return primaryAddressOfProperty(meta, kind, type, prop, ownPropertyIriSpelling(meta, kind, prop));
}

/**
 * Every address a record of `type` writes the property `prop` at, the primary first: one per type that names it along the hierarchy
 * (`property-home.ts`), so the record meets the shape of each. One address for a property no ancestor shares, an edge, a file, an untyped record.
 */
export function propertyTermIris(meta: SpaceMeta, kind: TermKind, type: string | null, prop: string): string[] {
  return addressesOfProperty(meta, kind, type, prop, ownPropertyIriSpelling(meta, kind, prop));
}

/** The address a type (`null`: an untyped record, a file) gives `prop` as its own: its `iri` on the property, else its derived fragment. */
function ownPropertyIriSpelling(meta: SpaceMeta, kind: TermKind, prop: string): (owner: string | null) => string {
  const { vocab } = namesOf(meta);
  return owner => (kind !== 'file' && owner !== null ? ownIriOfProperty(meta, kind, owner, prop) : undefined)
    ?? [documentOf(vocab, kind, owner), iriFragment(prop)].join('#');
}

const OWL_NS = STANDARD_PREFIXES['owl']!;
/**
 * The fixed-term row (Q-1098): the OWL property each fixed edge label (`RDF_FIXED_LABELS`) is, by label: derived from that list, so a label
 * added there has its row here and the two cannot name different labels. The fixed definitions carry no `iri` (an `iri` on them would change
 * what `isFixedDefinition` knows them by, and with it every stored version text's reading), so the address is answered here instead.
 */
export const FIXED_TERM_IRIS: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(RDF_FIXED_LABELS.map(label => [label, OWL_NS.concat(label)])));

/** The explicit addresses a resolved meta's own terms claim, types and properties alike; read once per meta object (A4), never per triple. */
const claimedByMeta = new WeakMap<object, ReadonlySet<string>>();
/** The explicit `iri` values of every type and property in `meta`, cached on the meta object: the meta handed in is the resolved one and is not mutated. */
function claimedTermIris(meta: SpaceMeta): ReadonlySet<string> {
  const cached = claimedByMeta.get(meta);
  if (cached) return cached;
  const out = new Set<string>();
  for (const map of Object.values((meta.typeSchemas ?? {}) as Record<string, Record<string, unknown> | undefined>)) {
    for (const raw of Object.values(map ?? {})) {
      const def = raw && typeof raw === 'object' ? raw as TypeDef : {};
      if (typeof def.iri === 'string') out.add(def.iri);
      for (const p of Object.values(def.propertySchemas ?? {})) if (typeof p?.iri === 'string') out.add(p.iri);
    }
  }
  claimedByMeta.set(meta, out);
  return out;
}

/**
 * The OWL property a fixed edge label is named by, or undefined: only for the fixed definition itself (an own definition of the label keeps its
 * vocab name), and only while no own term of the space claims that address (F4: the own term keeps it and the fixed label falls back to its
 * vocab name, so no two terms share one address).
 */
function fixedTermIri(meta: SpaceMeta, kind: TermKind, type: string, def: TypeDef | undefined): string | undefined {
  if (kind !== 'edge' || !Object.hasOwn(FIXED_TERM_IRIS, type) || !isFixedDefinition(kind, type, def)) return undefined;
  const iri = FIXED_TERM_IRIS[type]!;
  return claimedTermIris(meta).has(iri) ? undefined : iri;
}

/** A record's address: `<base><kind>/<seg(id)>`; a file's path is encoded segment by segment and joined by `/`. Throws for an id {@link recordAddressable} refuses. */
export function recordIri(meta: SpaceMeta, kind: RecordKind, id: string): string {
  const { base } = namesOf(meta);
  const tail = kind === 'file' ? id.split('/').map(iriSegment).join('/') : iriSegment(id);
  return [base.concat(kind), tail].join('/');
}

/**
 * Can a record of `kind` with `id` be given an address? Not when the id is empty, nor a file path with an empty segment (`a//b`, a leading or
 * trailing `/`): an empty name has no address. The record mapper asks this before {@link recordIri}, so a stored value never makes it throw.
 */
export function recordAddressable(kind: RecordKind, id: string): boolean {
  return kind === 'file' ? id.split('/').every(s => s !== '') : id !== '';
}

/**
 * The class of an edge label's reifiers: the label's own document in the space vocab, `<vocab>edge/<seg(label)>`, whose fragments are the
 * label's derived properties (the Direct Mapping's table and its columns). It ignores an explicit `iri` on the label, so a label mapped to an
 * outside property (`schema:knows`) still gets the space's own class, never a statement about the outside term; for a derived label it is the
 * label's predicate too (OWL 2 punning of a class and an object property). The shapes of the label's own properties target it.
 */
export function edgeClassIri(meta: SpaceMeta, label: string): string {
  return [namesOf(meta).vocab.concat('edge'), iriSegment(label)].join('/');
}

/** The SHACL shape of a type (no `prop`) or of a property of it: `<base>schema/shape/<kind>/<seg(type)>[#<frag(prop)>]`. */
export function shapeIri(meta: SpaceMeta, kind: KnowledgeType, type: string, prop?: string): string {
  const node = [ontologyIri(meta).concat('/shape/', kind), iriSegment(type)].join('/');
  return prop === undefined ? node : [node, iriFragment(prop)].join('#');
}

/** The address of the instance that wrote a record: `<base>agent/<seg(instanceId)>`. */
export function agentIri(meta: SpaceMeta, instanceId: string): string {
  return [namesOf(meta).base.concat('agent'), iriSegment(instanceId)].join('/');
}

/** The named graph a space's triples sit in: its base. */
export function graphIri(meta: SpaceMeta): string {
  return namesOf(meta).base;
}

/** The space's ontology: `<base>schema`. */
export function ontologyIri(meta: SpaceMeta): string {
  return namesOf(meta).base.concat('schema');
}

/** One version of the space's schema: `<base>schema/<seg(fingerprint)>`. */
export function versionIri(meta: SpaceMeta, fingerprint: string): string {
  return [ontologyIri(meta), iriSegment(fingerprint)].join('/');
}

/**
 * The address a schema-library group's namespace gives one of its entries' terms (design r4 §4.2, in the Direct Mapping's shape): the type
 * `<ns><seg(type)>`, a property `<ns><seg(type)>#<frag(prop)>`. Needs no space: the namespace is the instance's, so every space linking the
 * entry names it alike. The kind is not part of it, as in any published vocabulary (`ex:Person`, `ex:knows`): an entity and an edge type
 * of one name in one group share an address, which the term-clash rule refuses in a space that links both.
 */
export function libraryTermIri(namespace: string, type: string, prop?: string): string {
  const typeIri = namespace.concat(iriSegment(type));
  return prop === undefined ? typeIri : [typeIri, iriFragment(prop)].join('#');
}

/** The names of a map in code-point order: the order every member visits a schema's types in (a visiting order, no canonical text). */
function namesInOrder(map: object): string[] {
  const names = Object.keys(map);
  return names.sort(byCodePoint);
}
/** The longest start of a type-named prefix: room for `-<kind>-<n>` within the 50 characters a prefix may have (`PrefixZ`). */
const PREFIX_STEM_MAX = 36;
const FIRST_NUMBERED_PREFIX = 2;
/** A character a prefix name cannot hold (`PrefixZ`, and Turtle's PN_PREFIX as the writer spells it). */
const NOT_A_PREFIX_CHARACTER = /[^A-Za-z0-9_-]/g;

/**
 * The prefix name a type's property document gets (`person:` for `.../Person#`): the type's name, every character a prefix cannot hold an
 * `_`, its first letter lower-case, `t-` before it when it does not start with a letter; if that name is taken, `<name>-<kind>`, then
 * `<name>-<kind>-2`, `-3`, ... A name is taken when it is a standard, reserved or already-declared prefix.
 */
/**
 * URI schemes a prefix must never be, beside those the document's own addresses use: the IANA-registered schemes an RDF address commonly
 * carries. A short list on purpose: the document's own schemes are read from it, this only keeps a common one free for the next record.
 */
export const WELL_KNOWN_SCHEMES: readonly string[] = Object.freeze([
  'http', 'https', 'urn', 'mailto', 'tel', 'tag', 'did', 'file', 'data', 'ftp', 'geo', 'info', 'ark', 'doi', 'isbn', 'uuid', 'oid', 'ldap',
  'news', 'sip', 'ws', 'wss', 'xmpp', 'ipfs', 'magnet', 'about', 'blob',
]);

/** The scheme of an absolute address, lower-cased (`''` for none). */
const schemeOf = (address: string): string => /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(address)?.[1]?.toLowerCase() ?? '';

function typePrefixName(type: string, kind: string, taken: ReadonlySet<string>): string {
  let stem = type.replace(NOT_A_PREFIX_CHARACTER, '_');
  stem = stem.charAt(0).toLowerCase().concat(stem.slice(1));
  if (!/^[A-Za-z]/.test(stem)) stem = 't-'.concat(stem);
  stem = stem.slice(0, PREFIX_STEM_MAX);
  if (!taken.has(stem)) return stem;
  const withKind = `${stem}-${kind}`;
  let name = withKind;
  for (let n = FIRST_NUMBERED_PREFIX; taken.has(name); n++) name = `${withKind}-${n}`;
  return name;
}

/**
 * The prefixes a writer declares for a space, so its own terms read as prefixed names: the standard ones; the space's own `vocab`; a prefix
 * per kind whose types the vocab names (`entity:` for `<vocab>entity/`, so `entity:Person`); the prefix of each library group namespace one
 * of the space's resolved terms lies under (`namespaces`, the instance's `schemaLibraryNamespaces` values); and a prefix per type whose
 * properties are fragments of a document the space owns (`person:` for `<vocab>entity/Person#`, so `person:name`), named by
 * {@link typePrefixName}. Types are visited kind by kind (`KNOWLEDGE_TYPES`), then by name in code-unit order, so one schema gives the same
 * prefixes on every member whatever order its keys were written in.
 */
export function prefixesFor(meta: SpaceMeta, namespaces: readonly { prefix: string; iri: string }[] = []): Record<string, string> {
  const { vocab } = namesOf(meta);
  const out: Record<string, string> = { ...STANDARD_PREFIXES, vocab };
  const kinds = (meta.typeSchemas ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const used: string[] = [];
  const documents: { document: string; kind: string; type: string }[] = [];
  for (const kind of KNOWLEDGE_TYPES) {
    const map = Object.hasOwn(kinds, kind) ? kinds[kind] ?? {} : {};
    for (const type of namesInOrder(map)) {
      const raw = map[type];
      const def = raw && typeof raw === 'object' ? raw as TypeDef : {};
      const typeIri = resolveTermIri(meta, kind, type);
      used.push(typeIri);
      if (typeIri.startsWith(vocab.concat(kind, '/')) && !Object.hasOwn(out, kind)) out[kind] = vocab.concat(kind, '/');
      for (const prop of namesInOrder(def.propertySchemas ?? {})) {
        const propIri = resolveTermIri(meta, kind, type, prop);
        used.push(propIri);
        const hash = propIri.indexOf('#');
        // The prefix is named for the type whose document it is, its namer: a redeclaration names no address, so it names no prefix either.
        if (hash > 0 && namesPropertyAddress(meta, kind, type, prop)) documents.push({ document: propIri.slice(0, hash + 1), kind, type });
      }
    }
  }
  // No prefix is a scheme an address of the document uses, nor a well-known one: a JSON-LD processor reads `geo:52.5,13.4` as a prefixed
  // name when `geo` is declared, and the writer refuses such a document (bundle-269 review, finding 7).
  const schemes = new Set([...WELL_KNOWN_SCHEMES, ...[...used, vocab].map(schemeOf)]);
  for (const ns of namespaces) if (!Object.hasOwn(out, ns.prefix) && !schemes.has(ns.prefix.toLowerCase()) && used.some(iri => iri.startsWith(ns.iri))) out[ns.prefix] = ns.iri;
  // The CDT namespace only where a quantity is marked (its values are `cdt:ucum` literals, Q-1000): a space with no mark declares what it did.
  if (marksOf(meta).quantity && !Object.hasOwn(out, 'cdt') && !schemes.has('cdt')) out['cdt'] = CDT_NS;
  const owned = [vocab, ...namespaces.map(ns => ns.iri)];
  const taken = new Set([...Object.keys(out), ...RESERVED_PREFIXES, ...schemes]);
  const declared = new Set(Object.values(out));
  for (const { document, kind, type } of documents) {
    if (declared.has(document) || !owned.some(ns => document.startsWith(ns))) continue;
    const name = typePrefixName(type, kind, taken);
    out[name] = document;
    taken.add(name);
    declared.add(document);
  }
  return out;
}

/**
 * Which marks (`carries`, Q-991) a space's types hold, own keys only: a property in several languages makes the space's export able to hold a
 * directional literal (its writer is opened `directional`, the document announced `1.2-basic`); a quantity makes it write `cdt:ucum` literals.
 */
export function marksOf(meta: SpaceMeta): { languages: boolean; quantity: boolean } {
  const out = { languages: false, quantity: false };
  for (const kind of KNOWLEDGE_TYPES) {
    for (const raw of Object.values(typeSchemasOf(meta, kind))) {
      const props = raw && typeof raw === 'object' ? (raw as TypeDef).propertySchemas ?? {} : {};
      for (const def of Object.values(props)) {
        const kindOfMark = (def as { carries?: { kind?: unknown } } | undefined)?.carries?.kind;
        if (kindOfMark === 'languages') out.languages = true;
        if (kindOfMark === 'quantity') out.quantity = true;
      }
    }
  }
  return out;
}

/** Who holds an address: a type, or a property of one. */
export interface TermOwner { kind: TermKind; type: string | null; prop?: string }

/** Two terms of one space that would share an address, or one term whose explicit address is not its to take. */
export interface TermClash {
  iri: string;
  owners: TermOwner[];
  reason: 'same-iri' | 'property-types-differ' | 'same-type-property' | 'definitions-differ' | 'under-vocab' | 'under-base' | 'reserved-predicate';
  /** One sentence naming both owners and the address. */
  message: string;
}

/** A term's owner as a language-neutral name a client words itself: `kind:type`, or `kind:type.property`. */
export const termOwnerName = (o: TermOwner): string => (o.prop === undefined ? `${o.kind}:${o.type}` : `${o.kind}:${o.type}.${o.prop}`);

const ownerText = (o: TermOwner): string => (o.prop === undefined ? `${o.kind} type '${o.type}'` : `property '${o.prop}' of ${o.kind} type '${o.type}'`);

/**
 * Every clash in `meta` (resolved): two types, or a type and a property, with one address; two properties with one address and differing
 * declared types; two properties of ONE type with one address (bundle-269 review, finding 6: a record holding both breaks its single-value
 * shape); an own property (under one of `namespaces`, the instance's library group namespaces) shared by types that define it differently
 * (types of agreeing definitions, and outside addresses with agreeing types, may share one); an explicit `iri` under the space's own vocab, where the derived names live, or under its
 * base, where its records' addresses live; an explicit `iri` equal to a predicate the mapper writes. Properties are compared by their namers only
 * (`property-home.ts`): a sub-type's redeclaration names no address, so it clashes with nothing. Empty when there is none. Throws {@link RdfNotEnabled} for a space with RDF off.
 *
 * At most {@link TERM_CLASHES_MAX}, in the order the schema declares the terms: a group of terms with one address has as many clashes as it has pairs. A
 * term is compared with those that have its address and with no other, so a save costs one step for each term and each clash named (Q-1256).
 */
export function termClashes(meta: SpaceMeta, namespaces: readonly { iri: string }[] = []): TermClash[] {
  const names = namesOf(meta);
  const out: TermClash[] = [];
  const types: NamedTerm[] = [];
  const props: NamedProperty[] = [];
  const isFull = (): boolean => out.length >= TERM_CLASHES_MAX;
  const checkExplicit = (iri: unknown, owner: TermOwner): void => { if (typeof iri === 'string' && !isFull()) explicitChecks(out, iri, owner, names); };
  // What a type says itself: a folded type repeats what it inherits, and would be told a clash that another type makes.
  const stored = storedFormOf((meta.typeSchemas ?? {}) as Readonly<Record<string, unknown>>) as Readonly<Record<string, Record<string, unknown> | undefined>>;
  for (const [kind, map] of Object.entries(stored)) {
    for (const [type, raw] of Object.entries(map ?? {})) {
      const def = raw && typeof raw === 'object' ? raw as TypeDef : {};
      const k = kind as KnowledgeType;
      checkExplicit(def.iri, { kind: k, type });
      types.push({ iri: resolveTermIri(meta, k, type), owner: { kind: k, type } });
      for (const [prop, p] of Object.entries(def.propertySchemas ?? {})) {
        checkExplicit(p?.iri, { kind: k, type, prop });
        // Only a namer gives its property an address: a redeclaration along one hierarchy narrows the ancestor's property and is never a clash (D1).
        if (!namesPropertyAddress(meta, k, type, prop)) continue;
        props.push({ iri: resolveTermIri(meta, k, type, prop), owner: { kind: k, type, prop }, declared: p?.type, def: p });
      }
    }
  }
  const pair =(a: NamedTerm, b: NamedTerm, reason: TermClash['reason'], why: string): void => {
    out.push({ iri: a.iri, owners: [a.owner, b.owner], reason, message: `${ownerText(a.owner)} and ${ownerText(b.owner)} ${why} ${a.iri}` });
  };
  const propsAt = byAddress(props);
  for (const { term, all, at } of amongTheirAddress(types, byAddress(types))) {
    for (let j = at + 1; j < all.length && !isFull(); j++) pair(term, all[j]!, 'same-iri', 'both resolve to');
    const there = propsAt.get(term.iri) ?? [];
    for (let j = 0; j < there.length && !isFull(); j++) pair(term, there[j]!, 'same-iri', 'both resolve to');
  }
  const comparePair = (a: NamedProperty, b: NamedProperty): void => {
    if (a.declared !== b.declared) pair(a, b, 'property-types-differ', `declare different types (${String(a.declared ?? 'none')}, ${String(b.declared ?? 'none')}) and both resolve to`);
    // Two keys of ONE type on one address: a record holding both holds two values on a path its shapes allow once (review finding 6).
    else if (isOfOneType(a, b)) pair(a, b, 'same-type-property', 'are two properties of one type and both resolve to');
    // An own property shared by two types is one property: its definitions must agree, or the exported axioms contradict each other.
    else pair(a, b, 'definitions-differ', 'define one own property differently and both resolve to');
  };
  const sayings = new Map<string, Sayings>();
  for (const { term, all, at } of amongTheirAddress(props, propsAt)) {
    if (all.length === 1) continue;
    if (isFull()) break;
    if (!sayings.has(term.iri)) sayings.set(term.iri, sayingsOf(all, namespaces.some(ns => term.iri.startsWith(ns.iri))));
    const { says, nextUnlike } = sayings.get(term.iri)!;
    let j = at + 1;
    // Those of its own type clash with it whatever they say. They stand right behind it, since the properties of a type are read together.
    for (; j < all.length && isOfOneType(term, all[j]!) && !isFull(); j++) comparePair(term, all[j]!);
    // Of the others those that say something else; what says the same is passed over at once.
    for (; j < all.length && !isFull(); j++) {
      if (says[j] === says[at]) j = nextUnlike[j]!;
      if (j < all.length) comparePair(term, all[j]!);
    }
  }
  return out.slice(0, TERM_CLASHES_MAX);
}

/** How many clashes are answered at most. */
const TERM_CLASHES_MAX = 1_000;
const WRITTEN_BY_THE_MAPPER: ReadonlySet<string> = new Set(RDF_RESERVED_PREDICATES);

/** The sentences of `clashes` as a refusal says them: the first ten and how many more there are, at least that many when the list was cut. The one text of every door. */
export function termClashesText(clashes: readonly TermClash[]): string {
  const text = firstOf(clashes.map(c => c.message), '; ');
  return clashes.length >= TERM_CLASHES_MAX ? text.replace(/\)$/, ' at least)') : text;
}

interface NamedTerm { readonly iri: string; readonly owner: TermOwner }
interface NamedProperty extends NamedTerm { readonly declared: unknown; readonly def: unknown }

const isOfOneType = (a: NamedTerm, b: NamedTerm): boolean => a.owner.kind === b.owner.kind && a.owner.type === b.owner.type;

/** The terms at each address, in the order they are declared. */
function byAddress<T extends NamedTerm>(terms: readonly T[]): ReadonlyMap<string, readonly T[]> {
  const out = new Map<string, T[]>();
  for (const term of terms) { const held = out.get(term.iri); if (held) held.push(term); else out.set(term.iri, [term]); }
  return out;
}

/** Each of `terms` in turn, with all at its address and its place among them. */
function* amongTheirAddress<T extends NamedTerm>(terms: readonly T[], groups: ReadonlyMap<string, readonly T[]>): Generator<{ term: T; all: readonly T[]; at: number }> {
  const seen = new Map<string, number>();
  for (const term of terms) {
    const at = seen.get(term.iri) ?? 0;
    seen.set(term.iri, at + 1);
    yield { term, all: groups.get(term.iri)!, at };
  }
}

/** What each of the properties at one address says, two with one number saying the same, and for each where the next one stands that says something else. */
interface Sayings { readonly says: readonly number[]; readonly nextUnlike: readonly number[] }

/** An own property (`isOwn`) says its whole definition; one at an outside address says its type alone. */
function sayingsOf(all: readonly NamedProperty[], isOwn: boolean): Sayings {
  const numbers = new Map<string, number>();
  const says = all.map(({ declared, def }) => {
    const text = canonicalJson(isOwn ? definitionOf(def) : declared) ?? '';
    const known = numbers.get(text) ?? numbers.size;
    numbers.set(text, known);
    return known;
  });
  const nextUnlike = says.map((_, i) => i + 1);
  for (let i = says.length - 1; i > 0; i--) if (says[i - 1] === says[i]) nextUnlike[i - 1] = nextUnlike[i]!;
  return { says, nextUnlike };
}

/**
 * What a property definition says, apart from its words (a description may differ between the types that share a property) and its earlier
 * names (`renamedFrom`, Q-1009: one type's copy renamed is the same property; review of bundle-397, which found a rename refused as a clash).
 */
const definitionOf = (def: unknown): unknown => {
  if (!def || typeof def !== 'object') return def;
  const { description: _description, renamedFrom: _renamedFrom, ...rest } = def as Record<string, unknown>;
  return rest;
};

/**
 * The checks of an explicit address: not under the space's own vocab, where the derived names live; not under its base, where every record,
 * agent and schema address lives (review finding 11: `<base>entity/Person` would be the address of the record with id `Person`); and not a
 * predicate the mapper writes.
 */
function explicitChecks(out: TermClash[], iri: string, owner: TermOwner, names: { base: string; vocab: string }): void {
  const { base, vocab } = names;
  if (iri.startsWith(vocab)) {
    out.push({ iri, owners: [owner], reason: 'under-vocab', message: `${ownerText(owner)} sets the iri ${iri}, which lies under the space's own vocab ${vocab}, where the derived names live: choose an address outside it, or remove the iri` });
  } else if (iri.startsWith(base)) {
    out.push({ iri, owners: [owner], reason: 'under-base', message: `${ownerText(owner)} sets the iri ${iri}, which lies under the space's base ${base}, where its records' own addresses live: choose an address outside it, or remove the iri` });
  }
  if (WRITTEN_BY_THE_MAPPER.has(iri)) {
    out.push({ iri, owners: [owner], reason: 'reserved-predicate', message: `${ownerText(owner)} sets the iri ${iri}, which the record mapper writes on its own account on every record: choose another address` });
  }
}
