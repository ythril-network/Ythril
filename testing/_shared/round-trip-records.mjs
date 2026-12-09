/**
 * What a round trip promises of a space's records, and where two snapshots of a space differ in it: the ONE place an export imported
 * elsewhere is compared with the space it came from (bundle-277, Q-777; extracted from
 * `testing/integration/an-rdf-export-imports-back-into-an-empty-strict-space.test.js`, whose plan section 6 wrote the promise).
 *
 * ## What this prevents
 *
 * A round trip mints new ids, so two snapshots can only be compared under an id map, and the map is the text a record is known by. A
 * second copy of that comparison drifts in exactly the places that make it pass on a loss: a field list that is quietly shorter, an
 * absent tag list read differently from an empty one, an edge keyed by its ids (never equal across spaces, so a loop over the matches
 * finds nothing to compare) or a kind left out of the loop. The test and `scripts/owl-round-trip.mjs` both read the promise from here.
 *
 * ## What it answers
 *
 * - {@link PROMISED}: the fields a round trip promises per kind (kinds, types, names, texts, titles, properties, tags, descriptions,
 *   chrono fields, an edge's details). The ends of an edge and the rows of a link are compared under the id map, never by id.
 * - {@link promised}: a record's promised fields, read the way the comparison reads them (an absent tag list, property bag or text is one
 *   thing).
 * - {@link labelsOf}, {@link edgeKey}, {@link linkKey}: the id map, and an edge's or a link's key as the labels of its ends say it.
 * - {@link recordDifferences}: every difference between two snapshots, as texts, an empty list when they are equal. It never throws on
 *   a difference: an assertion is the test's, a verdict is the script's. Two snapshots that are both empty are equal here; a caller that
 *   must not compare nothing guards the count itself (the test asserts its fixture's counts, the script refuses an empty source).
 */

/** The record kinds a snapshot holds, and the collection each is read from. Files are not in RDF and never round-trip. */
export const RECORD_COLLECTIONS = Object.freeze({ entity: 'entities', fact: 'facts', chrono: 'chrono', edge: 'edges', link: 'links' });

/** The fields a round trip promises per kind, written out: never read from the product, which is what is being checked. */
export const PROMISED = Object.freeze({
  entity: ['name', 'type', 'description', 'tags', 'properties'],
  fact: ['fact', 'type', 'description', 'tags', 'properties'],
  chrono: ['title', 'type', 'startsAt', 'endsAt', 'status', 'confidence', 'recurrence', 'description', 'tags', 'properties'],
  edge: ['label', 'type', 'weight', 'description', 'tags', 'properties'],
});

/** The kinds a record is known by its own text: the id map's keys. */
const LABELLED = Object.freeze(['entity', 'fact', 'chrono']);

/** The text a record of `kind` is known by. */
export const labelOf = (kind, d) => (kind === 'entity' ? d.name : kind === 'fact' ? d.fact : d.title);

/** The kind at an end of an edge or a link: absent means an entity. */
export const endKind = (k) => k ?? 'entity';

/** A value as the promised comparison reads it: an absent tag list, property bag or text is one thing. */
function normal(field, value) {
  if (field === 'tags') return [...new Set(value ?? [])].sort();
  if (field === 'properties') return value ?? {};
  return value ?? null;
}

/** The promised fields of a record of `kind`. */
export const promised = (kind, d) => Object.fromEntries(PROMISED[kind].map(f => [f, normal(f, d[f])]));

/** `kind:id` to `kind:label`, over every labelled record of a snapshot. */
export function labelsOf(snap) {
  const m = new Map();
  for (const kind of LABELLED) for (const d of snap[kind] ?? []) m.set(`${kind}:${d._id}`, `${kind}:${labelOf(kind, d)}`);
  return m;
}

/** The key of an edge as the labels of its ends say it. */
export const edgeKey = (d, m) => `${m.get(`${endKind(d.fromKind)}:${d.from}`)} -${d.label}-> ${m.get(`${endKind(d.toKind)}:${d.to}`)}`;

/** The key of a link row as the labels of its ends say it. */
export const linkKey = (d, m) => `${m.get(`${endKind(d.fromKind)}:${d.from}`)} => ${m.get(`${endKind(d.toKind)}:${d.to}`)}`;

/** A value in a difference's text, cut so one long record cannot bury the rest. */
const shown = (v) => {
  const s = JSON.stringify(v);
  return s.length > 300 ? `${s.slice(0, 300)}...` : s;
};

/** `items` grouped by `keyOf`, each group a sorted list of the canonical texts `valueOf` gives. */
function groups(items, keyOf, valueOf) {
  const g = new Map();
  for (const d of items) {
    const k = keyOf(d);
    if (!g.has(k)) g.set(k, []);
    g.get(k).push(JSON.stringify(valueOf(d)));
  }
  for (const list of g.values()) list.sort();
  return g;
}

/** The differences between two groupings of one kind: a key only one side holds, a count that differs, a member that differs. */
function groupDifferences(what, source, target) {
  const out = [];
  const keys = [...new Set([...source.keys(), ...target.keys()])].sort();
  for (const k of keys) {
    const s = source.get(k) ?? [];
    const t = target.get(k) ?? [];
    if (s.length !== t.length) {
      out.push(`${what} ${shown(k)}: the source holds ${s.length}, the target ${t.length}`);
      continue;
    }
    for (let i = 0; i < s.length; i++) {
      if (s[i] !== t[i]) out.push(`${what} ${shown(k)} differs: source ${s[i].slice(0, 300)}, target ${t[i].slice(0, 300)}`);
    }
  }
  return out;
}

/**
 * Every difference between two snapshots of a space (`{ entity, fact, chrono, edge, link }`, each a list of records as the read door
 * answers them) in what a round trip promises: a labelled record by its text, an edge by the labels of its ends with its promised
 * fields and the kinds of its ends, a link row by the labels of its ends. An end the id map cannot name is itself a difference.
 *
 * @returns {string[]} empty when the snapshots are equal in the promise
 */
export function recordDifferences(source, target) {
  const out = [];
  for (const kind of LABELLED) {
    out.push(...groupDifferences(kind, groups(source[kind] ?? [], d => labelOf(kind, d), d => promised(kind, d)),
      groups(target[kind] ?? [], d => labelOf(kind, d), d => promised(kind, d))));
  }
  const sm = labelsOf(source);
  const tm = labelsOf(target);
  const edgeValue = (d) => ({ ...promised('edge', d), fromKind: endKind(d.fromKind), toKind: endKind(d.toKind) });
  for (const [side, snap, m] of [['source', source, sm], ['target', target, tm]]) {
    for (const d of snap.edge ?? []) if (edgeKey(d, m).includes('undefined')) out.push(`edge ${d._id} of the ${side}: an end is no record of the ${side}`);
    for (const d of snap.link ?? []) if (linkKey(d, m).includes('undefined')) out.push(`link ${d._id} of the ${side}: an end is no record of the ${side}`);
  }
  out.push(...groupDifferences('edge', groups(source.edge ?? [], d => edgeKey(d, sm), edgeValue), groups(target.edge ?? [], d => edgeKey(d, tm), edgeValue)));
  out.push(...groupDifferences('link', groups(source.link ?? [], d => linkKey(d, sm), () => 1), groups(target.link ?? [], d => linkKey(d, tm), () => 1)));
  return out;
}
