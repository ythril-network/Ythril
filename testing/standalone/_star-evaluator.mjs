/**
 * What the star evaluator's specs share (Q-961, slice S4): one BSBM-shaped space seeded through the records stream and indexed, its star
 * snapshot, Comunica's answer over the SPARQL door, the evaluator's answer over the snapshot, and the comparison of the two.
 *
 * ## The space
 *
 * A seeded generator (mulberry32) lands BSBM's shapes as Ythril records: products of three types with a label drawn from a small pool (so
 * ORDER BY meets ties), two to six features each (edges `productFeature`), numeric properties `productPropertyNumeric1..3` (the third left
 * out of some products, for `!bound`) and `productPropertyTextual1`; reviews with a title, a text, a day, ratings left out of some, an edge
 * `reviewFor` to a product and an edge `reviewer` to a person; persons with a name (one label each) and edges `knows` (none, one or two:
 * the leaf hop with one and with two objects); files (statements only file records state). A record states no language-tagged literal, so
 * a few review texts tagged `en` and `de` are written straight into the index (its dictionary and `rdf_quads`, beside what the follower
 * wrote), as an import of foreign RDF would hold them; both engines read the same rows.
 *
 * Predicate and class addresses are read from the index (an address ending in the property key or type name), never typed here.
 *
 * ## The comparison
 *
 * `sameAnswer` compares as bags; for an ordered query it compares tie-aware against Comunica's whole ordered answer without its slice: the
 * order key at every position of the evaluator's answer must be the key Comunica's whole answer has at that position after OFFSET, and
 * the rows of each key must be a sub-bag of Comunica's rows of that key. Any answer Comunica could give passes; no other does.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { openSparqlDoors, rdfMeta } from './_sparql-doors.mjs';
import { landAll, followUntilReady, entityDoc, edgeDoc } from './_triple-index-read.mjs';
import { rebuildModule } from './_triple-index-rebuild.mjs';

const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
const { Binary } = requireServer('mongodb');

export const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
export const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
const WORDS = ['amber', 'basil', 'cedar', 'delta', 'ember', 'fjord', 'grove', 'harbor', 'iris', 'juniper', 'kelp', 'lumen', 'maple', 'nectar',
  'onyx', 'pearl', 'quartz', 'raven', 'sage', 'tundra'];

/** A seeded generator (mulberry32). */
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
const pick = (rnd, xs) => xs[Math.floor(rnd() * xs.length)];

const file = (space, path, size) => ({ _id: path, spaceId: space, path, sizeBytes: size, sha256: 'cd'.repeat(32), createdAt: '2026-03-04T05:06:07.000Z',
  updatedAt: '2026-03-04T05:06:07.000Z', tags: [], seq: 1 });

/** The records of the space: products, features, persons, reviews, files. */
function recordsOf(space) {
  const rnd = seeded(961_004);
  const docs = [];
  const products = [];
  for (let i = 0; i < 18; i++) docs.push(['entities', entityDoc(space, `feat-${i}`, `Feature ${i}`, 'feature')]);
  // BSBM's product types are classes; a record's own type is one class per property address, so the product type is an edge here.
  for (let i = 0; i < 3; i++) docs.push(['entities', entityDoc(space, `ptype-${i}`, `Type ${i}`, 'producttype')]);
  for (let i = 0; i < 90; i++) {
    const props = { productPropertyNumeric1: 1 + Math.floor(rnd() * 500), productPropertyNumeric2: 1 + Math.floor(rnd() * 500),
      productPropertyTextual1: `${pick(rnd, WORDS)} text` };
    if (rnd() < 0.7) props.productPropertyNumeric3 = 1 + Math.floor(rnd() * 500);
    const id = `prod-${i}`;
    products.push(id);
    docs.push(['entities', entityDoc(space, id, `${pick(rnd, WORDS)} ${pick(rnd, WORDS.slice(0, 4))}`, 'product', props)]);
    docs.push(['edges', edgeDoc(space, `pt-${i}`, id, `ptype-${i % 3}`, 'productType')]);
    const n = 2 + Math.floor(rnd() * 5);
    const feats = new Set();
    while (feats.size < n) feats.add(Math.floor(rnd() * 18));
    for (const f of feats) docs.push(['edges', edgeDoc(space, `pf-${i}-${f}`, id, `feat-${f}`, 'productFeature')]);
  }
  for (let i = 0; i < 24; i++) {
    docs.push(['entities', entityDoc(space, `person-${i}`, `${pick(rnd, WORDS)} person`, 'person')]);
    const knows = i % 3;
    for (let k = 0; k < knows; k++) docs.push(['edges', edgeDoc(space, `kn-${i}-${k}`, `person-${i}`, `person-${(i + 1 + k * 5) % 24}`, 'knows')]);
  }
  for (let i = 0; i < 160; i++) {
    const props = { title: `${pick(rnd, WORDS)} title`, text: `${pick(rnd, WORDS)} words`, reviewDay: 1 + Math.floor(rnd() * 60) };
    for (const r of [1, 2, 3, 4]) if (rnd() < 0.6) props[`rating${r}`] = 1 + Math.floor(rnd() * 10);
    docs.push(['entities', entityDoc(space, `rev-${i}`, `Review ${i}`, 'review', props)]);
    docs.push(['edges', edgeDoc(space, `rf-${i}`, `rev-${i}`, pick(rnd, products.slice(0, 30)), 'reviewFor')]);
    docs.push(['edges', edgeDoc(space, `rr-${i}`, `rev-${i}`, `person-${Math.floor(rnd() * 24)}`, 'reviewer')]);
  }
  for (let i = 0; i < 6; i++) docs.push(['files', file(space, `docs/f${i}.txt`, 100 + i * 10)]);
  return docs;
}

/**
 * Open the doors, seed and index the space `space`, add the language-tagged texts, and answer what the specs read: the doors `d`, the
 * tokens `readKey` (knowledge) and `filesKey` (knowledge and files), the addresses `iri`, the subject addresses by record id `at`, and
 * `keyOf` over the dictionary. `monitorCommands`: the doors count the store's commands (`d.door.commandsDuring`).
 */
export async function openStarSpace(suite, space, { monitorCommands = false, meta = {}, extraDocs = [] } = {}) {
  const d = await openSparqlDoors({ suite, spaces: [{ id: space, meta: rdfMeta(space, meta) }], monitorCommands });
  await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: space }]);
  await landAll(d, space, [...recordsOf(space), ...extraDocs]);
  await followUntilReady(d, space);
  const { beginTripleIndexBuild, fillTripleIndexBuild, swapTripleIndexBuild } = await rebuildModule();
  const build = await beginTripleIndexBuild(space);
  assert.ok(build, 'the build row was free');
  await fillTripleIndexBuild(build);
  await swapTripleIndexBuild(build);
  await followUntilReady(d, space);

  const quads = () => d.col(`${space}_rdf_quads`);
  const termsCol = () => d.col(`${space}_rdf_terms`);
  const terms = await termsCol().find({ _id: { $gte: 0 } }).toArray();
  const keys = new Map(terms.map(t => [t._id, t.v ?? t.k]));
  const idOfKey = new Map(terms.map(t => [t.v ?? t.k, t._id]));
  const rows = await quads().find({}).toArray();
  const predicates = [...new Set(rows.map(r => r.p))].map(p => keys.get(p).slice(1));
  const predicate = (suffix) => {
    const hits = predicates.filter(p => p.endsWith(`#${suffix}`) || p.endsWith(`/${suffix}`));
    assert.equal(hits.length, 1, `exactly one predicate ends in ${suffix}: ${hits.join(', ')}`);
    return hits[0];
  };
  const subjects = [...new Set(rows.map(r => r.s))].map(s => keys.get(s).slice(1));
  const at = (id) => {
    const hits = subjects.filter(s => s.endsWith(`/${id}`));
    assert.equal(hits.length, 1, `exactly one subject address ends in /${id}: ${hits.join(', ')}`);
    return hits[0];
  };
  const iri = {
    label: RDFS_LABEL, type: RDF_TYPE, productType: predicate('productType'), feature: predicate('productFeature'), num1: predicate('productPropertyNumeric1'),
    num2: predicate('productPropertyNumeric2'), num3: predicate('productPropertyNumeric3'), textual1: predicate('productPropertyTextual1'),
    reviewFor: predicate('reviewFor'), reviewer: predicate('reviewer'), title: predicate('title'), text: predicate('text'),
    reviewDay: predicate('reviewDay'), rating1: predicate('rating1'), rating2: predicate('rating2'), rating3: predicate('rating3'),
    rating4: predicate('rating4'), knows: predicate('knows'), types: [0, 1, 2].map(t => at(`ptype-${t}`)),
  };
  assert.ok(predicates.includes(RDFS_LABEL), 'a record name is an rdfs:label');

  // Language-tagged texts on the first reviews, written into the dictionary and the index as foreign RDF holds them.
  const counter = await termsCol().findOne({ _id: -1 });
  let top = counter.top;
  const store = await import('../../server/dist/rdf/triple-index/store.js');
  const textP = idOfKey.get(`I${iri.text}`);
  for (let i = 0; i < 40; i++) {
    const key = `L${JSON.stringify([`${WORDS[i % WORDS.length]} ${i} ${i % 2 ? 'tagged' : 'getaggt'}`, '', i % 2 ? 'en' : 'de'])}`;
    const id = ++top;
    await termsCol().insertOne({ _id: id, k: key });
    keys.set(id, key);
    const s = idOfKey.get(`I${at(`rev-${i * 3}`)}`);
    await quads().insertOne({ _id: new Binary(store.packStatement(s, textP, id)), s, p: textP, o: id, nK: 1, nF: 0 });
  }
  await termsCol().updateOne({ _id: -1 }, { $set: { top } });

  const readKey = (await d.mint(`${suite}-read`, { [space]: d.row({ knowledge: 'read' }) })).key;
  const filesKey = (await d.mint(`${suite}-files`, { [space]: d.row({ knowledge: 'read', files: 'read' }) })).key;
  const keyOf = (id) => keys.get(id) ?? assert.fail(`term ${id} is in no dictionary row`);
  // The statements of predicates only file records state: a reader without the files right reads none of them.
  const knowledgePredicates = new Set(rows.filter(r => r.nK > 0).map(r => r.p));
  const fileRows = rows.filter(r => r.nK === 0 && r.nF > 0 && !knowledgePredicates.has(r.p));
  return { d, space, iri, at, keyOf, readKey, filesKey, fileRows, products: [...Array(90).keys()].map(i => `prod-${i}`) };
}

/** The string `text` stated in the plain form on the textual side and the typed form on the label side, and the other way round. */
export const STRING_TWINS = Object.freeze([
  // [subject, predicate, text, form]
  ['prod-0', 'textual1', 's4c one', 'plain'], ['prod-1', 'label', 's4c one', 'typed'],
  ['prod-2', 'textual1', 's4c two', 'typed'], ['prod-3', 'label', 's4c two', 'plain'],
  ['prod-4', 'textual1', 's4c three', 'plain'], ['prod-4', 'textual1', 's4c three', 'typed'], ['prod-5', 'label', 's4c three', 'plain'],
  ['prod-6', 'label', 's4c three', 'plain'], ['prod-6', 'label', 's4c three', 'typed'],
  // One subject states the string in the plain form under one predicate and the typed form under the other.
  ['prod-7', 'textual1', 's4c four', 'plain'], ['prod-7', 'label', 's4c four', 'typed'],
  ['prod-8', 'textual1', 's4c five', 'typed'], ['prod-8', 'label', 's4c five', 'plain'],
]);

/**
 * Write plain-string and `xsd:string` statements straight into the index, as an import of foreign RDF would hold them: each of
 * `statements` is `[record id, predicate name in iri, text, 'plain' | 'typed']`. The index's write counter stays as it is, so a snapshot
 * loaded after this holds them and one loaded before does not.
 */
export async function plantStringTwins(sp, statements) {
  const terms = sp.d.col(`${sp.space}_rdf_terms`);
  const quads = sp.d.col(`${sp.space}_rdf_quads`);
  const store = await import('../../server/dist/rdf/triple-index/store.js');
  let top = (await terms.findOne({ _id: -1 })).top;
  const idOfKey = async (key) => {
    const have = await terms.findOne({ k: key });
    if (have) return have._id;
    await terms.insertOne({ _id: ++top, k: key });
    return top;
  };
  for (const [subject, predicate, text, form] of statements) {
    const s = await idOfKey(`I${sp.at(subject)}`);
    const p = await idOfKey(`I${sp.iri[predicate]}`);
    const o = await idOfKey(`L${JSON.stringify([text, form === 'typed' ? XSD_STRING : '', ''])}`);
    await quads.insertOne({ _id: new Binary(store.packStatement(s, p, o)), s, p, o, nK: 1, nF: 0 });
  }
  await terms.updateOne({ _id: -1 }, { $set: { top } });
}

/** The predicate the odd terms are stated under (S11b1): no record states it, so a generated corpus can leave it out by its address. */
export const ODD_NOTE = 'http://example.org/q961/s11b1#note';
const XSD_INTEGER = 'http://www.w3.org/2001/XMLSchema#integer';
/** U+2028, which JSON writes as it is (built from its code, as no source file holds it raw). */
export const LINE_SEPARATOR = String.fromCharCode(0x2028);

/**
 * Terms a door writes with care (S11b1), each `[record id, object key]` as `termKey` writes it: a plain, a typed and a tagged literal, a
 * tag with a region, a quote and a backslash, control characters, non-ASCII text, a lone surrogate, a custom datatype with a comma, an IRI
 * every TSV escape meets, and twins: one value plain and typed `xsd:string`, one value plain and typed `xsd:integer`. Since S11b3 also the
 * cells the byte writer copies or escapes (the comment above them).
 */
export const ODD_TERMS = Object.freeze([
  ['prod-20', `L${JSON.stringify(['plain words', '', ''])}`],
  ['prod-21', `L${JSON.stringify(['42', XSD_INTEGER, ''])}`],
  ['prod-22', `L${JSON.stringify(['tagged words', '', 'en'])}`],
  ['prod-23', `L${JSON.stringify(['tagged with a region', '', 'en-gb'])}`],
  ['prod-24', `L${JSON.stringify(['say "hi", then a back\\slash', '', ''])}`],
  ['prod-25', `L${JSON.stringify(['tab\there, a line\nbreak, a bell\u0007 and a nul\u0000', '', ''])}`],
  ['prod-26', `L${JSON.stringify(['grüße, 日本, 😀', '', 'de'])}`],
  ['prod-27', `L${JSON.stringify(['a lone \ud800 surrogate', '', ''])}`],
  ['prod-28', `L${JSON.stringify(['comma, and "quote"', 'http://example.org/dt#custom', ''])}`],
  ['prod-29', 'Ihttp://example.org/odd#a{b}|c^d`e'],
  ['prod-30', `L${JSON.stringify(['plain words', XSD_STRING, ''])}`],
  ['prod-31', `L${JSON.stringify(['7', '', ''])}`],
  ['prod-32', `L${JSON.stringify(['7', XSD_INTEGER, ''])}`],
  // Over a MiB of UTF-8 in 600 000 characters: the least `sparql.maxResultBytes` (1 MiB) is met by bytes, never by characters; its key
  // is stored by its hash and held whole in `v`.
  ['prod-33', `L${JSON.stringify(['é'.repeat(600_000), '', 'fr'])}`],
  // S11b3, the cells the byte writer copies or escapes: characters of two, three and four UTF-8 bytes, a comma and U+2028 (which JSON
  // writes as it is) in a plain and a typed literal; an IRI with a quote, a backslash and a tab; an IRI with a comma and non-ASCII text;
  // a value with a comma, a quote and a line break; a tag n3 rewrites (`en-GB`), so its term is decoded.
  ['prod-34', `L${JSON.stringify([`ß, 日 and 😀${LINE_SEPARATOR}apart`, '', ''])}`],
  ['prod-35', `L${JSON.stringify(['x, ß 日 😀', 'http://example.org/dt#custom', ''])}`],
  ['prod-36', 'Ihttp://example.org/odd#q"b\\s\tt'],
  ['prod-37', 'Ihttp://example.org/odd#é,日😀'],
  ['prod-38', `L${JSON.stringify(['one, "two"\r\nthree', '', ''])}`],
  ['prod-39', `L${JSON.stringify(['an upper region', '', 'en-GB'])}`],
]);

/**
 * Write `statements` (`[record id, object key]`, as {@link ODD_TERMS}) under {@link ODD_NOTE} straight into the index, as an import of
 * foreign RDF would hold them. The write counter stays as it is: call it before a snapshot loads, as {@link plantStringTwins}.
 */
export async function plantOddTerms(sp, statements) {
  const terms = sp.d.col(`${sp.space}_rdf_terms`);
  const quads = sp.d.col(`${sp.space}_rdf_quads`);
  const store = await import('../../server/dist/rdf/triple-index/store.js');
  const { storedKeyOf } = await import('../../server/dist/rdf/triple-index/terms.js');
  let top = (await terms.findOne({ _id: -1 })).top;
  const idOfKey = async (key) => {
    const stored = storedKeyOf(key);
    const have = await terms.findOne({ k: stored });
    if (have) return have._id;
    await terms.insertOne(stored === key ? { _id: ++top, k: key } : { _id: ++top, k: stored, v: key });
    return top;
  };
  const p = await idOfKey(`I${ODD_NOTE}`);
  for (const [subject, key] of statements) {
    const s = await idOfKey(`I${sp.at(subject)}`);
    const o = await idOfKey(key);
    await quads.insertOne({ _id: new Binary(store.packStatement(s, p, o)), s, p, o, nK: 1, nF: 0 });
  }
  await terms.updateOne({ _id: -1 }, { $set: { top } });
}

/**
 * The bytes `answer-size.ts` meters for a SPARQL results JSON answer, counted from its bindings as the RDF/JS terms behind them hold
 * them: a value's UTF-8 bytes; a literal's language and `rdf:langString`, or its datatype (`xsd:string` when the JSON names none).
 */
export function bindingBytes(body) {
  let bytes = 0;
  for (const b of body.results.bindings) {
    for (const t of Object.values(b)) {
      bytes += Buffer.byteLength(t.value, 'utf8');
      if (t.type !== 'literal') continue;
      bytes += t['xml:lang'] ? t['xml:lang'].length + LANG_STRING.length : (t.datatype ?? XSD_STRING).length;
    }
  }
  return bytes;
}

/** The star snapshot of `space`, loaded under limits that admit it. */
export async function snapshotOf(space) {
  const { SnapshotCache } = await import('../../server/dist/rdf/star/limits.js');
  const cache = new SnapshotCache(() => ({ spaceBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 }));
  return cache.load(space);
}

/** The evaluator module (S4): `evaluateStar`, `FILTERS_KEPT`, `YIELD_EVERY`. */
export const evaluatorModule = () => import('../../server/dist/rdf/star/evaluate.js');

/** A term as one string: kind, value, language or datatype (a plain string and an xsd:string are one term). */
export function termText(t) {
  if (t === undefined || t === null) return '-';
  if (t.type !== undefined) { // a SPARQL results JSON binding
    if (t.type === 'uri') return `I:${t.value}`;
    if (t.type === 'bnode') return `B:${t.value}`;
    const dt = t.datatype && t.datatype !== XSD_STRING && t.datatype !== LANG_STRING ? `^^${t.datatype}` : '';
    return `L:${t.value}${t['xml:lang'] ? `@${t['xml:lang']}` : ''}${dt}`;
  }
  if (t.termType === 'NamedNode') return `I:${t.value}`;
  if (t.termType === 'BlankNode') return `B:${t.value}`;
  const dt = t.datatype && t.datatype.value !== XSD_STRING && t.datatype.value !== LANG_STRING ? `^^${t.datatype.value}` : '';
  return `L:${t.value}${t.language ? `@${t.language}` : ''}${dt}`;
}

/** Comunica's answer over the SPARQL door: the variables and the rows, each row its terms as text in the variables' order. */
export async function comunica(d, key, space, text) {
  const r = await d.sparqlPost(key, space, text);
  assert.equal(r.status, 200, `the SPARQL door answered ${r.status}: ${r.text.slice(0, 300)}`);
  if (typeof r.body?.boolean === 'boolean') return { variables: [], rows: [], boolean: r.body.boolean };
  const variables = r.body.head.vars;
  return { variables, rows: r.body.results.bindings.map(b => variables.map(v => termText(b[v]))) };
}

/** The star plan of `text` (the router of S3), which must accept it. */
export async function planOf(text) {
  // Imported here, after the doors set the configuration's path: the router's module loads the engine, which reads it.
  const { algebraOf, starPlanOf, ONE_MEMBER } = await import('./_star-router.mjs');
  const decided = starPlanOf(await algebraOf(text), ONE_MEMBER);
  assert.ok('plan' in decided, `the router refused the query: ${decided.refused}`);
  return decided.plan;
}

/**
 * The evaluator's answer to `text` over `snap`: variables and rows as `comunica` gives them, and the answer's own counts. `opts` passes to
 * `evaluateStar` (files, dictionary, deadline, cap, now); without a dictionary the evaluator reads the snapshot's own (S4b).
 */
export async function evaluated(snap, text, opts = {}) {
  const { evaluateStar } = await evaluatorModule();
  const deadline = opts.deadline ?? Date.now() + 60_000;
  const answer = await evaluateStar(await planOf(text), snap, { files: false, cap: 1_000_000, ...opts, deadline });
  return { ...answer, rows: answer.rows.map(r => r.map(termText)) };
}

/**
 * `text` with `FILTER (bound(?variable))` added at the end of its group (S11b2): a filter that keeps every row and reads no decoded term,
 * so the plan leaves the columnar loop's shape and the general loop answers the same rows, in the same order, with the same reads.
 */
export const generalTwin = (text, variable) => text.replace(/\}(?=[^}]*$)/, ` FILTER (bound(?${variable})) }`);

const sortedRows = (rows) => rows.map(r => JSON.stringify(r)).sort();

/** The query text without its LIMIT and OFFSET: Comunica's whole ordered answer, which a tie-aware comparison reads. */
export const unsliced = (text) => text.replace(/\bLIMIT\s+\d+/gi, '').replace(/\bOFFSET\s+\d+/gi, '');

/**
 * Assert the evaluator's answer `ours` is one Comunica could give: as bags for an unordered query; for an ordered one (`order`: the key
 * column's index and the OFFSET and LIMIT), tie-aware against `whole`, Comunica's answer without the slice.
 */
export function sameAnswer(ours, theirs, label, order = null, whole = null) {
  assert.deepEqual(ours.variables, theirs.variables, `${label}: the variables`);
  if (order === null) {
    assert.deepEqual(sortedRows(ours.rows), sortedRows(theirs.rows), `${label}: the rows as bags`);
    return;
  }
  const { key, offset, limit } = order;
  const want = whole.rows.slice(offset, limit === null ? undefined : offset + limit);
  assert.equal(ours.rows.length, want.length, `${label}: the number of rows`);
  assert.deepEqual(ours.rows.map(r => r[key]), want.map(r => r[key]), `${label}: the order key at each position`);
  const byKey = (rows) => {
    const m = new Map();
    for (const r of rows) m.set(r[key], [...(m.get(r[key]) ?? []), JSON.stringify(r)]);
    return m;
  };
  const all = byKey(whole.rows);
  for (const [k, rows] of byKey(ours.rows)) {
    const pool = [...all.get(k)];
    for (const r of rows) {
      const i = pool.indexOf(r);
      assert.ok(i >= 0, `${label}: the row ${r} is one Comunica gives with the key ${k}`);
      pool.splice(i, 1);
    }
  }
  // Comunica's own sliced answer is held to the same rule, so the rule cannot pass an answer Comunica would not give.
  assert.deepEqual(theirs.rows.map(r => r[key]), want.map(r => r[key]), `${label}: Comunica's own slice keeps the key order`);
}

/** The names of the BSBM star queries {@link bsbmTemplates} writes, in the order the specs run them. */
export const BSBM_STAR_QUERIES = Object.freeze(['Q1', 'Q3', 'Q4', 'Q5', 'Q8', 'Q8 without langMatches']);

/**
 * The BSBM star queries in the space's addresses (`iri`, {@link openStarSpace}), each a function of its parameters: `key` is the ORDER BY
 * column, `offset` and `limit` the slice. Q8 is written twice: as BSBM writes it, and without its `langMatches` filter.
 */
export function bsbmTemplates(iri) {
  const q1 = (p) => `SELECT DISTINCT ?product ?label WHERE {
  ?product <${iri.label}> ?label .
  ?product <${iri.productType}> <${p.type}> .
  ?product <${iri.feature}> <${p.f1}> .
  ?product <${iri.feature}> <${p.f2}> .
  ?product <${iri.num1}> ?value1 .
  FILTER (?value1 > ${p.x})
} ORDER BY ?label LIMIT 10`;
  const q3 = (p) => `SELECT ?product ?label WHERE {
  ?product <${iri.label}> ?label .
  ?product <${iri.productType}> <${p.type}> .
  ?product <${iri.feature}> <${p.f1}> .
  ?product <${iri.num1}> ?p1 .
  FILTER ( ?p1 > ${p.x} )
  ?product <${iri.num3}> ?p3 .
  FILTER (?p3 < ${p.y} )
  OPTIONAL { ?product <${iri.feature}> <${p.f2}> . ?product <${iri.label}> ?testVar }
  FILTER (!bound(?testVar))
} ORDER BY ?label LIMIT 10`;
  const q4 = (p) => `SELECT DISTINCT ?product ?label ?propertyTextual WHERE {
  { ?product <${iri.label}> ?label . ?product <${iri.productType}> <${p.type}> . ?product <${iri.feature}> <${p.f1}> . ?product <${iri.feature}> <${p.f2}> .
    ?product <${iri.textual1}> ?propertyTextual . ?product <${iri.num1}> ?p1 . FILTER ( ?p1 > ${p.x} ) }
  UNION
  { ?product <${iri.label}> ?label . ?product <${iri.productType}> <${p.type}> . ?product <${iri.feature}> <${p.f1}> . ?product <${iri.feature}> <${p.f3}> .
    ?product <${iri.textual1}> ?propertyTextual . ?product <${iri.num2}> ?p2 . FILTER ( ?p2 > ${p.y} ) }
} ORDER BY ?label OFFSET 5 LIMIT 10`;
  const q5 = (p) => `SELECT DISTINCT ?product ?productLabel WHERE {
  ?product <${iri.label}> ?productLabel .
  FILTER (<${p.product}> != ?product)
  <${p.product}> <${iri.feature}> ?prodFeature .
  ?product <${iri.feature}> ?prodFeature .
  <${p.product}> <${iri.num1}> ?origProperty1 .
  ?product <${iri.num1}> ?simProperty1 .
  FILTER (?simProperty1 < (?origProperty1 + 120) && ?simProperty1 > (?origProperty1 - 120))
  <${p.product}> <${iri.num2}> ?origProperty2 .
  ?product <${iri.num2}> ?simProperty2 .
  FILTER (?simProperty2 < (?origProperty2 + 170) && ?simProperty2 > (?origProperty2 - 170))
} ORDER BY ?productLabel LIMIT 5`;
  const q8 = (lang) => (p) => `SELECT ?title ?text ?reviewDate ?reviewer ?reviewerName ?rating1 ?rating2 ?rating3 ?rating4 WHERE {
  ?review <${iri.reviewFor}> <${p.product}> .
  ?review <${iri.title}> ?title .
  ?review <${iri.text}> ?text .
  ${lang ? 'FILTER langMatches( lang(?text), "EN" )' : ''}
  ?review <${iri.reviewDay}> ?reviewDate .
  ?review <${iri.reviewer}> ?reviewer .
  ?reviewer <${iri.label}> ?reviewerName .
  OPTIONAL { ?review <${iri.rating1}> ?rating1 . }
  OPTIONAL { ?review <${iri.rating2}> ?rating2 . }
  OPTIONAL { ?review <${iri.rating3}> ?rating3 . }
  OPTIONAL { ?review <${iri.rating4}> ?rating4 . }
} ORDER BY DESC(?reviewDate) LIMIT 20`;
  return {
    Q1: { text: q1, key: 1, offset: 0, limit: 10 },
    Q3: { text: q3, key: 1, offset: 0, limit: 10 },
    Q4: { text: q4, key: 1, offset: 5, limit: 10 },
    Q5: { text: q5, key: 1, offset: 0, limit: 5 },
    Q8: { text: q8(true), key: 2, offset: 0, limit: 20 },
    'Q8 without langMatches': { text: q8(false), key: 2, offset: 0, limit: 20 },
  };
}

/** What the BSBM draws read, from Comunica's answer over the door: each product's type and features, every feature, the products with features. */
export async function bsbmFacts(sp, space) {
  const all = await comunica(sp.d, sp.readKey, space, `SELECT ?p ?t ?f WHERE { ?p <${sp.iri.productType}> ?t . ?p <${sp.iri.feature}> ?f }`);
  const facts = { type: new Map(), features: new Map(), allFeatures: new Set(), products: [] };
  for (const [p, t, f] of all.rows) {
    const [product, type, feature] = [p, t, f].map(x => x.slice(2));
    if (!sp.iri.types.includes(type)) continue;
    facts.type.set(product, type);
    facts.features.set(product, [...(facts.features.get(product) ?? []), feature]);
    facts.allFeatures.add(feature);
  }
  facts.products = sp.products.map(sp.at).filter(p => facts.features.has(p));
  assert.ok(facts.products.length >= 60, 'the space holds the products the draws read');
  return facts;
}

/** One draw of every placeholder from `facts` ({@link bsbmFacts}): a type (else one of `types`) and features of one product, so most draws find rows. */
export function bsbmDraw(rnd, facts, types) {
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const product = pick(facts.products.slice(0, 30));
  const own = facts.features.get(product);
  const anyFeature = () => pick([...facts.allFeatures]);
  return {
    product, type: rnd() < 0.85 ? facts.type.get(product) : pick(types),
    f1: pick(own), f2: rnd() < 0.7 ? pick(own) : anyFeature(), f3: rnd() < 0.7 ? pick(own) : anyFeature(),
    x: Math.floor(rnd() * 400), y: 100 + Math.floor(rnd() * 400),
  };
}
