/**
 * A seeded generator of star-shaped SPARQL queries over a dataset's own vocabulary (Q-961, LUBM arm): queries no slice of the star engine
 * was tuned on, to measure how much of a query mix the engine takes and whether its answers stay exact.
 *
 * ## The question it answers
 *
 * "Given a dataset and a seed, which star queries does the benchmark ask?" `vocabularyOf(triples)` reads the dataset once (RDF/JS quads in
 * file order) into a small profile: per class a sample of subjects with their statements, and per predicate the kind of its objects. Then
 * `starQueries({ seed, count, vocabulary })` writes `count` queries from a mulberry32 generator, each one star on one subject variable:
 *
 * - 1 to 6 required star patterns on the star variable (`features.patterns` counts them), taken from one sampled subject's own statements,
 *   so most queries find rows; an object is that subject's own value (a constant) or a variable;
 * - a numeric or temporal range (`FILTER (?v > lit)`, one- or two-sided) on a variable object whose values are numbers or dates;
 * - an OPTIONAL group of one pattern on the star variable;
 * - ORDER BY one projected variable (ascending or descending) with a LIMIT, sometimes an OFFSET;
 * - an anchored pattern (`<s> <p> ?a . ?x <p> ?a`, the sampled subject's own link shared by others);
 * - a leaf hop (`?x <p> ?o . ?o <q> ?h`, `q` a literal predicate of `?o`'s class);
 * - DISTINCT.
 *
 * Each query carries the features it was built with (`FEATURES`); the spec reads them back from the router's plan, so the claim is checked.
 *
 * ## What it prevents
 *
 * - **A corpus nobody can reproduce.** The profile is a pure function of the file's statements in order (the sample is the first subjects of
 *   each class, and every subject whose address hashes into a fixed bucket), and the queries a pure function of the profile and the seed.
 * - **A non-star in the corpus.** Every rule above writes only forms the star router accepts (`server/src/rdf/star/plan.ts`): OPTIONAL groups
 *   on the star variable with no filter, an anchored variable used only by star objects and never projected or ordered by, a hop object fresh.
 */

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const NUMERIC = new Set(['integer', 'decimal', 'double', 'float', 'int', 'long', 'short', 'nonNegativeInteger', 'positiveInteger',
  'negativeInteger', 'nonPositiveInteger', 'unsignedInt', 'unsignedLong', 'byte', 'unsignedShort', 'unsignedByte'].map(t => `${XSD}${t}`));
const TEMPORAL = new Set(['date', 'dateTime'].map(t => `${XSD}${t}`));

/** The features a query is built with, each a boolean but `patterns` (the count of required star patterns). */
export const FEATURES = ['constantObject', 'variableObject', 'range', 'optional', 'orderLimit', 'anchored', 'hop', 'distinct'];

/** Subjects kept per class from the start of the file, and the hash bucket that keeps one subject in `SAMPLE_EVERY` more. */
const FIRST_PER_CLASS = 40;
const SAMPLE_EVERY = 64;
/** The longest string a query states as a constant; a longer value is a variable. */
const CONSTANT_MAX = 80;

/** A seeded generator (mulberry32), as the star specs use. */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a of a string: the fixed bucket a subject's address falls in. */
function fnv(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** The kind of an object term: 'iri', 'numeric', 'temporal', 'string' (plain or tagged), or 'other' (a blank node, another datatype). */
function kindOf(o) {
  if (o.termType === 'NamedNode') return 'iri';
  if (o.termType !== 'Literal') return 'other';
  const dt = o.datatype?.value ?? `${XSD}string`;
  if (NUMERIC.has(dt)) return 'numeric';
  if (TEMPORAL.has(dt)) return 'temporal';
  if (dt === `${XSD}string` || dt === 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString') return 'string';
  return 'other';
}

/**
 * The profile of a dataset: `classes` (each `{ iri, count, subjects: [{ iri, statements: [[p, o]] }], predicates }`, in order of first
 * appearance) and `predicates` (`Map` predicate -> `{ kinds: Set, objectClasses: Set }`). A subject's class is its first `rdf:type`.
 * A sampled subject keeps the statements stated from its type on (and every statement when its address is in the hash bucket).
 */
export function vocabularyOf(triples) {
  const classOf = new Map();
  const classes = new Map();
  const kept = new Map();
  const predicates = new Map();
  const iriObjects = [];
  for (const q of triples) {
    if (q.subject.termType !== 'NamedNode') continue;
    const s = q.subject.value;
    const p = q.predicate.value;
    const o = q.object;
    if (p === RDF_TYPE && o.termType === 'NamedNode' && !classOf.has(s)) {
      classOf.set(s, o.value);
      let c = classes.get(o.value);
      if (c === undefined) { c = { iri: o.value, count: 0, subjects: [], predicates: new Set() }; classes.set(o.value, c); }
      c.count++;
      if (c.subjects.length < FIRST_PER_CLASS && !kept.has(s)) {
        const entry = { iri: s, statements: [] };
        kept.set(s, entry);
        c.subjects.push(entry);
      }
      continue;
    }
    if (p === RDF_TYPE) continue;
    if (!kept.has(s) && fnv(s) % SAMPLE_EVERY === 0) kept.set(s, { iri: s, statements: [] });
    kept.get(s)?.statements.push([p, o]);
    const kind = kindOf(o);
    let pr = predicates.get(p);
    if (pr === undefined) { pr = { kinds: new Set(), objectClasses: new Set(), subjectClasses: new Set() }; predicates.set(p, pr); }
    pr.kinds.add(kind);
    const sc = classOf.get(s);
    if (sc !== undefined) pr.subjectClasses.add(sc);
    if (kind === 'iri' && iriObjects.length < 200_000) iriObjects.push([p, o.value]);
  }
  // A hash-sampled subject joins its class once the class is known; the classes' predicates are read from every statement seen.
  for (const [s, entry] of kept) {
    const c = classes.get(classOf.get(s));
    if (c !== undefined && !c.subjects.includes(entry)) c.subjects.push(entry);
  }
  for (const [p, pr] of predicates) for (const c of pr.subjectClasses) classes.get(c)?.predicates.add(p);
  for (const [p, o] of iriObjects) {
    const c = classOf.get(o);
    if (c !== undefined) predicates.get(p).objectClasses.add(c);
  }
  return { classes: [...classes.values()].filter(c => c.subjects.length > 0), predicates };
}

const iriText = (v) => `<${v}>`;
const escapeString = (s) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
function literalText(o) {
  const dt = o.datatype?.value ?? `${XSD}string`;
  if (o.language) return `"${escapeString(o.value)}"@${o.language}`;
  if (dt === `${XSD}string`) return `"${escapeString(o.value)}"`;
  return `"${escapeString(o.value)}"^^<${dt}>`;
}
const termText = (o) => (o.termType === 'NamedNode' ? iriText(o.value) : literalText(o));

/** Only one kind of object, and not 'other': a predicate the generator can write a pattern for. */
const singleKind = (pr) => (pr !== undefined && pr.kinds.size === 1 && !pr.kinds.has('other') ? [...pr.kinds][0] : null);

/** One query from `rnd` over `vocabulary`; `null` when the drawn subject cannot carry the drawn shape (the caller draws again). */
function oneQuery(rnd, vocabulary) {
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const chance = (p) => rnd() < p;
  const cls = pick(vocabulary.classes);
  const subject = pick(cls.subjects);
  // The subject's statements, one per predicate (the first), predicates in a seeded order.
  const byPredicate = new Map();
  for (const [p, o] of subject.statements) if (!byPredicate.has(p) && singleKind(vocabulary.predicates.get(p)) !== null) byPredicate.set(p, o);
  const own = [...byPredicate.entries()];
  for (let i = own.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [own[i], own[j]] = [own[j], own[i]]; }

  const want = 1 + Math.floor(rnd() * 6);
  const lines = [];
  const filters = [];
  const vars = [];
  const star = 'x';
  let n = 0;
  let constantObject = false;
  let variableObject = false;
  let range = false;
  const rangeVars = [];
  if (chance(0.75)) { lines.push(`?${star} ${iriText(RDF_TYPE)} ${iriText(cls.iri)} .`); n++; constantObject = true; }
  const iriPatterns = [];
  for (const [p, o] of own) {
    if (n >= want) break;
    const kind = singleKind(vocabulary.predicates.get(p));
    const constant = (kind === 'iri' || (kind === 'string' && o.value.length <= CONSTANT_MAX)) ? chance(0.35) : chance(0.08);
    if (constant && (kind !== 'string' || o.value.length <= CONSTANT_MAX)) {
      lines.push(`?${star} ${iriText(p)} ${termText(o)} .`);
      constantObject = true;
    } else {
      const v = `v${n}`;
      lines.push(`?${star} ${iriText(p)} ?${v} .`);
      vars.push(v);
      variableObject = true;
      if (kind === 'iri') iriPatterns.push({ p, v });
      if ((kind === 'numeric' || kind === 'temporal') && chance(0.6)) {
        const lit = literalText(o);
        const ops = ['<', '<=', '>', '>='];
        const op = pick(ops);
        filters.push(`FILTER (?${v} ${op} ${lit})`);
        if (chance(0.3)) filters.push(`FILTER (?${v} ${op.startsWith('<') ? '>' : '<'} ${lit})`);
        range = true;
        rangeVars.push(v);
      }
    }
    n++;
  }
  if (n !== want) return null;

  // An anchored pattern: the subject's own link, shared by the star's subjects (never projected, never ordered by).
  let anchored = false;
  const links = own.filter(([p]) => singleKind(vocabulary.predicates.get(p)) === 'iri');
  if (links.length > 0 && chance(0.2)) {
    const [p] = pick(links);
    lines.push(`${iriText(subject.iri)} ${iriText(p)} ?a .`, `?${star} ${iriText(p)} ?a .`);
    anchored = true;
    n++;
    if (n > 6) return null;
  }

  // A leaf hop from a variable link to a literal of the linked class.
  let hop = false;
  if (iriPatterns.length > 0 && chance(0.25)) {
    const { p, v } = pick(iriPatterns);
    const targets = [...vocabulary.predicates.get(p).objectClasses];
    const leafPredicates = targets.flatMap(c => [...(vocabulary.classes.find(k => k.iri === c)?.predicates ?? [])])
      .filter(q => ['string', 'numeric', 'temporal'].includes(singleKind(vocabulary.predicates.get(q))));
    if (leafPredicates.length > 0) {
      lines.push(`?${v} ${iriText(pick([...new Set(leafPredicates)].sort()))} ?h .`);
      vars.push('h');
      hop = true;
    }
  }

  // An OPTIONAL group of one pattern on the star variable, a predicate of the class.
  let optional = false;
  const classPredicates = [...cls.predicates].filter(p => singleKind(vocabulary.predicates.get(p)) !== null).sort();
  if (classPredicates.length > 0 && chance(0.3)) {
    lines.push(`OPTIONAL { ?${star} ${iriText(pick(classPredicates))} ?opt . }`);
    vars.push('opt');
    optional = true;
  }

  const projected = [star, ...vars.filter(() => chance(0.6))];
  const distinct = chance(0.3);
  let order = null;
  let orderLimit = false;
  if (chance(0.35)) {
    const keys = [star, ...vars.filter(v => v !== 'opt' && projected.includes(v))];
    const key = pick(keys);
    const limit = 1 + Math.floor(rnd() * 20);
    const offset = chance(0.25) ? Math.floor(rnd() * 10) : 0;
    order = { key: projected.indexOf(key), descending: chance(0.4), offset, limit };
    orderLimit = true;
  }
  const head = `SELECT ${distinct ? 'DISTINCT ' : ''}${projected.map(v => `?${v}`).join(' ')} WHERE {`;
  const tail = order === null ? '}'
    : `} ORDER BY ${order.descending ? `DESC(?${projected[order.key]})` : `?${projected[order.key]}`}${order.offset ? ` OFFSET ${order.offset}` : ''} LIMIT ${order.limit}`;
  const text = [head, ...lines.map(l => `  ${l}`), ...filters.map(f => `  ${f}`), tail].join('\n');
  return {
    text, order,
    features: { patterns: want + (anchored ? 1 : 0), constantObject, variableObject: variableObject || anchored, range, optional, orderLimit, anchored, hop, distinct },
    rangeVars,
  };
}

/**
 * `count` star queries over `vocabulary` (from `vocabularyOf`), from `seed`: `[{ id, text, features, order }]`, `order` the ORDER BY key's
 * column, descending, OFFSET and LIMIT (or null). A draw the subject cannot carry is drawn again, at most 50 times per query.
 */
export function starQueries({ seed, count, vocabulary }) {
  if (vocabulary.classes.length === 0) throw new Error('the vocabulary has no class with a sampled subject');
  const rnd = seeded(seed);
  const out = [];
  while (out.length < count) {
    let q = null;
    for (let tries = 0; q === null; tries++) {
      if (tries >= 50) throw new Error(`no star query after 50 draws (query ${out.length})`);
      q = oneQuery(rnd, vocabulary);
    }
    out.push({ id: `s${seed}-${out.length}`, text: q.text, features: q.features, order: q.order });
  }
  return out;
}
