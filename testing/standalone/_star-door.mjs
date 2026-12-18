/**
 * What the specs that hold the star path to the door's answers share (Q-961, slice S5 and after): one seeded space, every query asked of
 * the real door with `sparql.starPath` `on` and `off`, and the cases themselves. The rule they hold is in
 * `the-star-path-never-changes-an-answer-through-the-door-db.test.js`; this module holds what the files that split it share.
 *
 * ## What it prevents
 *
 * The one spec ran its cases and then ran them all again after each of four kinds of write, 978 s in one file, and CI's job limit
 * (30 minutes) cut the shard that held it. The cases are defined here once, so each file that answers them again after its writes
 * (`...-after-writes-over-held-subjects-for-the-bsbm-q1-draws-db`, `...-for-the-bsbm-q3-and-q4-draws-db`, `...-for-the-bsbm-q5-and-q8-draws-db`,
 * `...-for-the-seeded-corpus-and-the-named-cases-db`, `...-after-writes-of-new-terms-db`, `...-after-a-load-under-writes-db`,
 * `...-after-a-fold-for-the-refusals-edge-cases-and-first-q1-draws-db`, `...-after-a-fold-for-q1-draws-50-to-99-db`, `...-after-a-fold-for-q1-draws-100-to-149-db`,
 * `...-after-a-fold-for-q1-draws-150-to-199-db`, `...-after-a-fold-for-the-first-q5-draws-db`, `...-after-a-fold-for-the-last-q5-draws-db`; the names of the files after a fold and
 * after writes over held subjects carry `at-the-door`, which is what puts each on a shard with room: a database file's shard is a function of its name) runs its own share and no case is left out or written twice. A file runs in one process, so the space, the
 * facts and the overlay below are that file's own.
 */
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, plantStringTwins, STRING_TWINS, plantOddTerms, ODD_TERMS, ODD_NOTE, LINE_SEPARATOR, bindingBytes, RDFS_LABEL, RDF_TYPE, termText, sameAnswer, unsliced, seeded, bsbmTemplates, bsbmDraw, bsbmFacts } from './_star-evaluator.mjs';
import { setStarPath, setSparql, answeredByStar, readFromIndex, untilSnapshotCurrent, refusalCases, starEngine, writesOf, applyRecords, rewriteRecord, recordStatements } from './_star-path.mjs';
import { starQueries, vocabularyOf } from '../../benchmarks/rdf/star-queries.mjs';

/** Why the files that use this module skip, or `undefined` (no Mongo the harness accepts). */
export const skip = await mongoSkipReason();
export const S = 'q961-differential';
const DRAWS = 200;
const CORPUS = 300;
const CORPUS_SEED = 961_005;
export const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
/** The star templates the specs draw from (Q8 as BSBM writes it, with its `langMatches` filter). */
const TEMPLATES = ['Q1', 'Q3', 'Q4', 'Q5', 'Q8'];
export let sp;
let facts;
/** S13b1: while the cases run again after the writes, the snapshot loaded before them (`base`); else `null`. */
let overlay = null;
/** Every case, by its name, so a file can run them again after its writes. */
export const cases = [];
/** Set (or clear, with `null`) the snapshot the cases are answered from after writes: `{ base }`. */
export const setOverlay = (o) => { overlay = o; };

/**
 * Open the space the cases read, in the describe that holds them; closed again after. `suite` names the harness database and is the
 * calling file's own, required: CI runs the files of a shard side by side, and files that open one database write into each other's space
 * (Full run 48961249207; `a-db-harness-name-is-unique` holds it).
 */
export function openDoorSpace(suite) {
  if (typeof suite !== 'string' || suite === '') throw new Error('openDoorSpace needs the harness suite name of the calling file');
  before(async () => {
    sp = await openStarSpace(suite, S);
    // Planted before any snapshot loads, so the snapshot holds them as the existing engine reads them.
    await plantStringTwins(sp, STRING_TWINS);
    await plantOddTerms(sp, ODD_TERMS);
    facts = await bsbmFacts(sp, S);
  });
  after(async () => { await sp?.d.close(); });
}

/** The seeded draws of a template the cases ask: `[from, to)` of its `DRAWS` by template name; a template not named asks all (set by {@link rerunCases} alone). */
let drawWindows = {};

/**
 * Run `cases` again (those `keep` takes) from the snapshot `base` and its overlay; a failure names `label`. `draws`: `[from, to)`, the
 * draws of a template to ask, by its name (`{ Q1: [0, 100] }`); a template not named asks all of them. Files that split a template's draws
 * between them name windows that meet and leave none out.
 */
export async function rerunCases(base, label, keep = () => true, draws = {}) {
  overlay = { base };
  drawWindows = draws;
  try {
    for (const [name, fn] of cases.filter(([n]) => keep(n))) {
      try { await fn(); } catch (e) { e.message = `${label}, ${name}: ${e.message}`; throw e; }
    }
  } finally { overlay = null; drawWindows = {}; }
}

export const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);

/**
 * The snapshot the cases read: one current at the index's write counter; after the S13b1 writes, the one loaded before them, still held
 * (no load ran) while the index stands past its counter, so its answers come from it and its overlay of the writes.
 */
export async function current() {
  if (overlay === null) return untilSnapshotCurrent(sp.d, S, ask);
  await ask();
  const { heldStarSnapshot } = await starEngine();
  assert.equal(heldStarSnapshot(S) === overlay.base, true, 'the snapshot loaded before the writes is still the one held: no load ran');
  assert.ok(await writesOf(sp.d, S) > overlay.base.seq, 'the index stands past the snapshot\'s write counter');
  return overlay.base;
}
/** An answer as `sameAnswer` reads one: the variables, and each row's terms as text. */
export const asRows = (r) => (typeof r.body.boolean === 'boolean' ? { variables: [], rows: [[String(r.body.boolean)]] }
  : { variables: r.body.head.vars, rows: r.body.results.bindings.map(b => r.body.head.vars.map(v => termText(b[v]))) });
/** Whether an answer holds a row (an ASK: whether it is true). */
export const hasRows = (r) => (typeof r.body.boolean === 'boolean' ? r.body.boolean : r.body.results.bindings.length > 0);

/**
 * Ask each query of `items` (`{ label, text, order, key, opts }`; `order` is `{ key, offset, limit }` of an ordered, sliced query, `key` the
 * reader's token, default the knowledge reader, `opts` the request's options) of the door with the star path `on`, then `off`, and compare.
 * Answers `{ star, refused, rows, on }`: how many the star path answered, how many were refused (the same either way), how many answered
 * rows, and the answers under `on`.
 */
export async function differential(items) {
  const key = (it) => it.key ?? sp.readKey;
  const indexStateOf = async () => { const row = await sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' }); return { buildId: row?.buildId ?? null, status: row?.status ?? null }; };
  setStarPath(sp.d, 'on');
  await current();
  const stateBefore = await indexStateOf();
  // Every apply between the two phases: one that changed a statement or a term makes the comparison one of two states. The write counter alone
  // is no such sign: every follower run for "now" (a lagging verdict's catch-up, the drift verify) raises it with no change, moving `appliedPos`
  // to the space's position cap, which grows with the clock on an idle space (`follow.ts` `markPositionReached`; three runs, three raises, in a
  // probe of fix r14). r13's check of the counter read that as a moved index (Full run 48982774239, shards 0, 3 and 6: 7 to 10, no write).
  const changes = [];
  const stopListening = (await import('../../server/dist/rdf/triple-index/applied.js')).onTripleIndexApplied((a) => {
    if (a.spaceId === S && (a.quads.length > 0 || a.terms.length > 0)) changes.push(`at counter ${a.writes}: ${a.quads.length} quad row(s), ${a.terms.length} term(s)`);
  });
  const counted = overlay === null ? null : (await starEngine()).starOverlayAnswers;
  const on = [];
  const off = [];
  const whole = [];
  // The existing engine's answer is read from the index, pinned (`readFromIndex`): after writes into the index alone, the records it falls back
  // to on a loaded host (a verdict of `lagging`) hold the state before them (Full run 48971537772, the S13d files).
  const fromIndex = (it, text) => readFromIndex(S, () => sp.d.sparqlPost(key(it), S, text, it.opts));
  try {
    for (const it of items) {
      const before = counted?.() ?? NaN;
      const r = await sp.d.sparqlPost(key(it), S, it.text, it.opts);
      assert.ok(answeredByStar(r), `${it.label}: the star path answers (${r.status}): ${r.headers['server-timing']}\n${it.text}`);
      if (overlay !== null) assert.equal((counted?.() ?? NaN) - before, 1, `${it.label}: answered from the snapshot and its overlay (starOverlayAnswers)`);
      on.push(r);
    }
    setStarPath(sp.d, 'off');
    for (const it of items) {
      off.push(await fromIndex(it, it.text));
      whole.push(it.order ? await fromIndex({ key: it.key }, unsliced(it.text)) : null);
    }
  } finally { stopListening(); }
  // The two phases ran minutes apart: an index that changed between them (an apply of a statement or a term, a swap, a stale mark) makes the
  // comparison one of two states.
  const stateAfter = await indexStateOf();
  assert.deepEqual(stateAfter, stateBefore, `the index was swapped or marked between the star path's answers and the existing engine's (before ${JSON.stringify(stateBefore)}, after ${JSON.stringify(stateAfter)})`);
  assert.deepEqual(changes, [], 'an apply changed the index between the star path\'s answers and the existing engine\'s');
  let refused = 0;
  let rows = 0;
  items.forEach((it, i) => {
    const [a, b] = [on[i], off[i]];
    assert.equal(a.status, b.status, `${it.label}: the status (on ${a.status}, off ${b.status})\n${it.text}`);
    if (b.status !== 200) {
      assert.deepEqual(a.body, b.body, `${it.label}: the refusal's body\n${it.text}`);
      assert.equal(a.headers['retry-after'], b.headers['retry-after'], `${it.label}: Retry-After`);
      refused++;
      return;
    }
    assert.equal(a.headers['content-type'], b.headers['content-type'], `${it.label}: the Content-Type`);
    if (it.order) assert.equal(whole[i].status, 200, `${it.label}: off answers the query without its slice (${whole[i].status})\n${it.text}`);
    try {
      sameAnswer(asRows(a), asRows(b), it.label, it.order ?? null, it.order ? asRows(whole[i]) : null);
    } catch (e) {
      e.message = `${e.message}\n${it.text}`;
      throw e;
    }
    if (hasRows(b)) rows++;
  });
  return { star: items.length, refused, rows, on };
}

/** The statements of the space as RDF/JS quads, in the order of the index, read as the benchmark's loader reads a file. */
async function statementsOf() {
  const terms = new Map();
  for (const t of await sp.d.col(`${S}_rdf_terms`).find({ _id: { $gte: 0 } }).toArray()) terms.set(t._id, t.v ?? t.k);
  const named = (value) => ({ termType: 'NamedNode', value });
  const termOf = (id) => {
    const key = terms.get(id);
    if (key === undefined || key[0] === 'T') return null;
    if (key[0] === 'I') return named(key.slice(1));
    if (key[0] === 'B') return { termType: 'BlankNode', value: key.slice(1) };
    const [value, datatype, language] = JSON.parse(key.slice(1));
    return { termType: 'Literal', value, language, datatype: named(language ? LANG_STRING : datatype || XSD_STRING) };
  };
  const out = [];
  for (const q of await sp.d.col(`${S}_rdf_quads`).find({}).sort({ _id: 1 }).toArray()) {
    const [subject, predicate, object] = [q.s, q.p, q.o].map(termOf);
    // The odd terms (S11b1) stay out of the generated corpus: it is drawn as it was before they were planted.
    if (subject && predicate && object && predicate.value !== ODD_NOTE) out.push({ subject, predicate, object });
  }
  return out;
}

/**
 * Define the cases: each is kept in `cases` as `[name, fn]`. A file that runs them as tests declares each itself with `it`, since node
 * records a test under the file that calls `it` (`a-test-is-declared-where-it-runs`); a file that only runs them again after its writes
 * reads them through `rerunCases`.
 */
export function defineCases() {
  const kase = (name, fn) => { cases.push([name, fn]); };
  for (const name of TEMPLATES) {
    kase(`${name}: ${DRAWS} seeded draws answer alike with the star path on and off`, async () => {
      const t = bsbmTemplates(sp.iri)[name];
      const rnd = seeded(CORPUS_SEED + name.charCodeAt(1));
      // All draws are made, so a window takes the draws it names of the same seeded sequence.
      const all = Array.from({ length: DRAWS }, (_, i) => ({
        label: `${name} draw ${i}`, text: t.text(bsbmDraw(rnd, facts, sp.iri.types)), order: { key: t.key, offset: t.offset, limit: t.limit },
      }));
      const items = drawWindows[name] === undefined ? all : all.slice(...drawWindows[name]);
      const res = await differential(items);
      assert.equal(res.star, items.length, `${name}: every draw answered by the star path`);
      // Q4's OFFSET 5 leaves rows to fewer draws than the other templates.
      assert.ok(res.rows >= items.length / 8, `${name}: at least an eighth of the draws have rows (${res.rows})`);
    });
  }

  kase(`the seeded corpus of ${CORPUS} generated stars answers alike with the star path on and off`, async () => {
    const vocabulary = vocabularyOf(await statementsOf());
    const corpus = starQueries({ seed: CORPUS_SEED, count: CORPUS, vocabulary });
    const items = corpus.map(q => ({ label: q.id, text: q.text, order: q.order === null ? null : { key: q.order.key, offset: q.order.offset, limit: q.order.limit } }));
    const res = await differential(items);
    assert.equal(res.star, CORPUS, 'every generated query answered by the star path');
    assert.ok(res.rows >= CORPUS / 4, `a quarter of the generated queries have rows (${res.rows}, ${res.refused} refused)`);
    for (const f of ['optional', 'orderLimit', 'anchored', 'hop', 'distinct', 'range']) {
      assert.ok(corpus.some(q => q.features[f]), `the corpus holds a query with ${f}`);
    }
  });

  kase('the edge cases answer alike: OPTIONAL, UNION, leaf hops, ties under a slice', async () => {
    const i = sp.iri;
    const ordered = (label, text, key, offset, limit) => ({ label, text, order: { key, offset, limit } });
    const items = [
      { label: 'optional', text: `SELECT ?review ?d ?r1 WHERE { ?review <${i.reviewDay}> ?d . OPTIONAL { ?review <${i.rating1}> ?r1 } }` },
      { label: 'two optional groups', text: `SELECT ?review ?r1 ?r2 ?d WHERE { ?review <${i.reviewDay}> ?d .
        OPTIONAL { ?review <${i.rating1}> ?r1 } OPTIONAL { ?review <${i.rating2}> ?r2 . ?review <${i.rating3}> ?r3 } }` },
      { label: '!bound over an optional', text: `SELECT ?product ?n1 WHERE { ?product <${i.num1}> ?n1 . OPTIONAL { ?product <${i.num3}> ?n3 } FILTER (!bound(?n3)) }` },
      { label: 'union', text: `SELECT ?product WHERE { { ?product <${i.productType}> <${i.types[0]}> . ?product <${i.num1}> ?a . FILTER (?a > 100) }
        UNION { ?product <${i.productType}> <${i.types[0]}> . ?product <${i.num2}> ?b . FILTER (?b > 100) } }` },
      { label: 'leaf hop, one object', text: `SELECT ?review ?name WHERE { ?review <${i.reviewer}> ?who . ?who <${i.label}> ?name }` },
      { label: 'leaf hop, two objects', text: `SELECT ?review ?friend WHERE { ?review <${i.reviewer}> ?who . ?who <${i.knows}> ?friend }` },
      { label: 'langMatches', text: `SELECT ?review ?text WHERE { ?review <${i.text}> ?text . FILTER langMatches(lang(?text), "EN") }` },
      ordered('ties, ascending, slice with an offset', `SELECT ?product ?label WHERE { ?product <${i.label}> ?label . ?product <${i.productType}> <${i.types[0]}> } ORDER BY ?label OFFSET 3 LIMIT 7`, 1, 3, 7),
      ordered('ties, descending, slice with an offset', `SELECT ?product ?label WHERE { ?product <${i.label}> ?label . ?product <${i.productType}> <${i.types[1]}> } ORDER BY DESC(?label) OFFSET 2 LIMIT 5`, 1, 2, 5),
      ordered('ties on a number, no offset', `SELECT ?product ?d WHERE { ?review <${i.reviewFor}> ?product . ?review <${i.reviewDay}> ?d } ORDER BY ?d LIMIT 9`, 1, 0, 9),
      ordered('ties, a slice past the end', `SELECT ?product ?label WHERE { ?product <${i.label}> ?label . ?product <${i.productType}> <${i.types[2]}> } ORDER BY ?label OFFSET 25 LIMIT 40`, 1, 25, 40),
    ];
    const res = await differential(items);
    assert.ok(res.rows >= items.length - 2, `the edge cases answer rows (${res.rows} of ${items.length})`);
  });

  kase('a plain literal and an xsd:string literal of the same text answer alike in FILTERs, constants and joins', async () => {
    const i = sp.iri;
    const typed = (text) => `"${text}"^^<${XSD_STRING}>`;
    const items = [];
    for (const text of ['s4c one', 's4c two', 's4c three', 's4c four', 's4c five']) {
      for (const [form, literal] of [['plain', `"${text}"`], ['typed', typed(text)]]) {
        items.push({ label: `${text}: FILTER = ${form}`, text: `SELECT ?s ?v WHERE { ?s <${i.textual1}> ?v . FILTER (?v = ${literal}) }` });
        items.push({ label: `${text}: FILTER = ${form} on the label`, text: `SELECT ?s ?v WHERE { ?s <${i.label}> ?v . FILTER (?v = ${literal}) }` });
        items.push({ label: `${text}: constant ${form}`, text: `SELECT ?s WHERE { ?s <${i.textual1}> ${literal} }` });
        items.push({ label: `${text}: constant ${form} on the label`, text: `SELECT ?s WHERE { ?s <${i.label}> ${literal} }` });
        items.push({ label: `${text}: constant ${form} and a variable`, text: `SELECT ?s ?v WHERE { ?s <${i.label}> ${literal} . ?s <${i.textual1}> ?v }` });
      }
    }
    items.push(
      { label: 'twin join', text: `SELECT ?s ?v WHERE { ?s <${i.textual1}> ?v . ?s <${i.label}> ?v }` },
      { label: 'twin FILTER of two variables', text: `SELECT ?s ?v ?w WHERE { ?s <${i.textual1}> ?v . ?s <${i.label}> ?w . FILTER (?v = ?w) }` },
      { label: 'twin sameTerm', text: `SELECT ?s ?v ?w WHERE { ?s <${i.textual1}> ?v . ?s <${i.label}> ?w . FILTER (sameTerm(?v, ?w)) }` },
      { label: 'twin anchored, a subject stating both forms', text: `SELECT ?s WHERE { <${sp.at('prod-6')}> <${i.label}> ?v . ?s <${i.label}> ?v }` },
      { label: 'twin anchored, a subject stating the plain form', text: `SELECT ?s WHERE { <${sp.at('prod-5')}> <${i.label}> ?v . ?s <${i.label}> ?v }` },
      { label: 'twin in an OPTIONAL group', text: `SELECT ?s ?v ?w WHERE { ?s <${i.textual1}> ?v . OPTIONAL { ?s <${i.label}> ?v . ?s <${i.label}> ?w } }` },
    );
    const res = await differential(items);
    assert.ok(res.rows >= 20, `the twin cases answer rows (${res.rows} of ${items.length})`);
  });

  kase('the S10 shapes answer alike: constant hop objects, gates, anchored variables projected or the star, the LUBM Q7, Q8, Q12 and Q13 shapes', async () => {
    const i = sp.iri;
    setStarPath(sp.d, 'off');
    const one = async (text) => asRows(await sp.d.sparqlPost(sp.readKey, S, text)).rows.map(r => r[0].slice(2));
    // A record states its kind's class and one every record has: a kind's own class is the one a record of another kind does not state.
    const classes = (id) => one(`SELECT ?c WHERE { <${sp.at(id)}> <${RDF_TYPE}> ?c }`);
    const classOf = async (id, otherId) => {
      const other = await classes(otherId);
      const c = (await classes(id)).filter(x => !other.includes(x));
      assert.equal(c.length, 1, `${id} has one class of its own`);
      return c[0];
    };
    const [review, product, feature] = [await classOf('rev-0', 'prod-0'), await classOf('prod-0', 'rev-0'), await classOf('feat-0', 'prod-0')];
    const own = await one(`SELECT ?f WHERE { <${sp.at('prod-0')}> <${i.feature}> ?f }`);
    const other = [...Array(18).keys()].map(n => sp.at(`feat-${n}`)).find(f => !own.includes(f));
    const P0 = `<${sp.at('prod-0')}>`;
    const [t0, t1] = i.types;
    const items = [
      { label: 'hop-constant IRI', text: `SELECT ?review ?p WHERE { ?review <${i.reviewFor}> ?p . ?p <${i.productType}> <${t0}> }` },
      { label: 'hop-constant twin, plain', text: `SELECT ?review WHERE { ?review <${i.reviewFor}> ?p . ?p <${i.textual1}> "s4c three" }` },
      { label: 'hop-constant twin, typed', text: `SELECT ?review WHERE { ?review <${i.reviewFor}> ?p . ?p <${i.textual1}> "s4c three"^^<${XSD_STRING}> }` },
      { label: 'gate open', text: `SELECT ?p WHERE { ?p <${i.productType}> <${t0}> . ${P0} <${i.feature}> <${own[0]}> }` },
      { label: 'gate closed', text: `SELECT ?p WHERE { ?p <${i.productType}> <${t0}> . ${P0} <${i.feature}> <${other}> }` },
      { label: 'gate closed, ASK', text: `ASK { ?p <${i.productType}> <${t0}> . ${P0} <${i.feature}> <${other}> }` },
      { label: 'gates in a UNION', text: `SELECT ?p WHERE { { ?p <${i.productType}> <${t0}> . ${P0} <${i.feature}> <${own[0]}> } UNION { ?p <${i.productType}> <${t1}> . ${P0} <${i.feature}> <${other}> } }` },
      { label: 'anchored projected', text: `SELECT ?s ?f WHERE { ?s <${i.feature}> ?f . ${P0} <${i.feature}> ?f }` },
      { label: 'anchored hop subject', text: `SELECT ?s ?n WHERE { ?s <${i.feature}> ?f . ${P0} <${i.feature}> ?f . ?f <${i.label}> ?n }` },
      { label: 'anchored star, projected', text: `SELECT ?f ?n WHERE { ?f <${i.label}> ?n . ${P0} <${i.feature}> ?f }` },
      { label: 'anchored star, not projected', text: `SELECT ?n WHERE { ?f <${i.label}> ?n . ${P0} <${i.feature}> ?f }` },
      { label: 'anchored star, ASK false', text: `ASK { ?f <${i.num1}> ?v . ${P0} <${i.feature}> ?f }` },
      { label: 'the Q13 shape', text: `SELECT ?X WHERE { ?X <${RDF_TYPE}> <${feature}> . ${P0} <${i.feature}> ?X }` },
      { label: 'the Q7 shape', text: `SELECT ?X ?Y WHERE { ?X <${RDF_TYPE}> <${review}> . ?Y <${RDF_TYPE}> <${product}> . ?X <${i.reviewFor}> ?Y . <${sp.at('rev-5')}> <${i.reviewFor}> ?Y }` },
      { label: 'the Q8 shape', text: `SELECT ?X ?Y ?Z WHERE { ?X <${RDF_TYPE}> <${review}> . ?Y <${RDF_TYPE}> <${product}> . ?X <${i.reviewFor}> ?Y . ?Y <${i.productType}> <${t0}> . ?X <${i.title}> ?Z }` },
      { label: 'the Q12 shape', text: `SELECT ?X ?Y WHERE { ?X <${RDF_TYPE}> <${review}> . ?Y <${RDF_TYPE}> <${product}> . ?X <${i.reviewFor}> ?Y . ?Y <${i.productType}> <${t1}> }` },
    ];
    const res = await differential(items);
    assert.ok(res.rows >= items.length - 3, `the S10 cases answer rows (${res.rows} of ${items.length}; the closed gates have none)`);
  });

  kase('a reader without the files right and one with it are answered alike by both paths', async () => {
    assert.ok(sp.fileRows.length > 0, 'the space has statements only file records state');
    const p = sp.keyOf(sp.fileRows[0].p).slice(1);
    const text = `SELECT ?f ?v WHERE { ?f <${p}> ?v }`;
    const without = { label: 'without the files right', text, key: sp.readKey };
    const withFiles = { label: 'with the files right', text, key: sp.filesKey };
    await differential([without]);
    await differential([withFiles]);
    setStarPath(sp.d, 'on');
    const [a, b] = [await sp.d.sparqlPost(sp.readKey, S, text), await sp.d.sparqlPost(sp.filesKey, S, text)];
    assert.equal(a.body.results.bindings.length, 0, 'a reader without the files right reads none of it');
    assert.ok(b.body.results.bindings.length > 0, 'a reader with the files right reads it');
  });

  kase('S11a: the row bound stops the walk without changing an answer or a refusal: plain, DISTINCT, OFFSET, ORDER BY', async () => {
    const i = sp.iri;
    const days = `SELECT ?r ?d WHERE { ?r <${i.reviewDay}> ?d }`;
    const shapes = [['plain', days], ['DISTINCT', `SELECT DISTINCT ?d WHERE { ?r <${i.reviewDay}> ?d }`], ['ORDER BY', `${days} ORDER BY ?d`], ['OFFSET', `${days} OFFSET 5`]];
    setStarPath(sp.d, 'off');
    const items = [];
    for (const [label, text] of shapes) {
      const size = (await sp.d.sparqlPost(sp.readKey, S, text)).body.results.bindings.length;
      assert.ok(size > 20, `${label}: the answer holds over 20 rows (${size})`);
      items.push({ label: `${label} at bound ${size - 1}`, text, opts: { params: { limit: size - 1 } }, refused: true });
      items.push({ label: `${label} at bound ${size}`, text, opts: { params: { limit: size } }, refused: false });
    }
    // OFFSET without ORDER BY skips rows of the engine's own order, which two engines need not share: those two are compared by status,
    // refusal body and row count, the others row by row.
    const offset = items.filter(it => it.label.startsWith('OFFSET'));
    const res = await differential(items.filter(it => !offset.includes(it)));
    const on = [...res.on];
    for (const it of offset) {
      setStarPath(sp.d, 'on');
      const a = await sp.d.sparqlPost(sp.readKey, S, it.text, it.opts);
      assert.ok(answeredByStar(a), `${it.label}: the star path answers (${a.status}): ${a.headers['server-timing']}`);
      setStarPath(sp.d, 'off');
      const b = await sp.d.sparqlPost(sp.readKey, S, it.text, it.opts);
      assert.equal(a.status, b.status, `${it.label}: the status (on ${a.status}, off ${b.status})`);
      if (b.status === 200) assert.equal(a.body.results.bindings.length, b.body.results.bindings.length, `${it.label}: the row count`);
      else assert.deepEqual(a.body, b.body, `${it.label}: the refusal's body`);
      on.push(a);
    }
    [...items.filter(it => !offset.includes(it)), ...offset].forEach((it, n) => {
      const r = on[n];
      if (it.refused) {
        assert.equal(r.status, 413, `${it.label}: refused 413 (${r.status})`);
        assert.equal(r.body.code, 'sparql_too_many_results', `${it.label}: the code`);
        assert.equal(r.body.results, undefined, `${it.label}: no row of it answered`);
      } else {
        assert.equal(r.status, 200, `${it.label}: answered whole (${r.status})`);
        assert.equal(r.body.results.bindings.length, it.opts.params.limit, `${it.label}: every row`);
      }
    });
  });

  kase('S11a: an answer over both the row bound and the index read cap is refused sparql_too_many_results on both paths', async () => {
    const typed = await sp.d.col(`${S}_rdf_terms`).findOne({ $or: [{ k: `I${RDF_TYPE}` }, { v: `I${RDF_TYPE}` }] });
    const statements = await sp.d.col(`${S}_rdf_quads`).countDocuments({ p: typed._id });
    assert.ok(statements > 1_000, `the space states rdf:type more than a thousand times (${statements})`);
    const text = `SELECT ?s ?t WHERE { ?s <${RDF_TYPE}> ?t }`;
    // The least cap the setting takes; the star path's whole answer reads every rdf:type statement, more than it.
    const cap = 1_000;
    try {
      setStarPath(sp.d, 'on');
      await current();
      setSparql(sp.d, { maxIndexRowsRead: cap });
      const on = await sp.d.sparqlPost(sp.readKey, S, text, { params: { limit: 3 } });
      assert.ok(answeredByStar(on), `the star path took the query: ${on.status} ${on.headers['server-timing']}`);
      setStarPath(sp.d, 'off');
      const off = await sp.d.sparqlPost(sp.readKey, S, text, { params: { limit: 3 } });
      assert.equal(off.body?.code, 'sparql_too_many_results', `off refuses for the row bound: ${off.status} ${off.text.slice(0, 300)}`);
      assert.equal(on.body?.code, 'sparql_too_many_results', `on refuses for the row bound, as off does: ${on.status} ${on.text.slice(0, 300)}`);
      assert.deepEqual(on.body, off.body, 'the refusal\'s body');
    } finally {
      setSparql(sp.d, { maxIndexRowsRead: undefined });
    }
  });

  kase('S11b1: answers metered and written from term ids answer alike: odd terms, an unbound cell, the byte meter and the row bound', async () => {
    const i = sp.iri;
    const { sparqlStarIdCounts } = await import('../../server/dist/rdf/sparql-answer.js');
    assert.equal(typeof sparqlStarIdCounts, 'function', 'the door counts the answers it metered and wrote from term ids (sparqlStarIdCounts)');
    const notes = `SELECT ?s ?v WHERE { ?s <${ODD_NOTE}> ?v }`;
    const distinct = `SELECT DISTINCT ?v WHERE { ?s <${ODD_NOTE}> ?v }`;
    setStarPath(sp.d, 'off');
    const bytes = bindingBytes((await sp.d.sparqlPost(sp.readKey, S, notes)).body);
    const n = (await sp.d.sparqlPost(sp.readKey, S, notes)).body.results.bindings.length;
    const d = (await sp.d.sparqlPost(sp.readKey, S, distinct)).body.results.bindings.length;
    assert.ok(d < n, `DISTINCT counts a twin once (${d} of ${n})`);
    const before = sparqlStarIdCounts();
    const res = await differential([
      { label: 'odd terms', text: notes },
      { label: 'an unbound cell', text: `SELECT ?s ?t ?v WHERE { ?s <${i.productType}> ?t . OPTIONAL { ?s <${ODD_NOTE}> ?v } }` },
      { label: `row bound ${n}`, text: notes, opts: { params: { limit: n } } },
      { label: `row bound ${n - 1}`, text: notes, opts: { params: { limit: n - 1 } } },
      { label: `DISTINCT, row bound ${d}`, text: distinct, opts: { params: { limit: d } } },
      { label: `DISTINCT, row bound ${d - 1}`, text: distinct, opts: { params: { limit: d - 1 } } },
    ]);
    assert.equal(res.refused, 2, `the two answers past their bound refused alike (${res.refused})`);
    let refused = 0;
    for (const max of [bytes, bytes - 1]) {
      try {
        setSparql(sp.d, { maxResultBytes: max });
        refused += (await differential([{ label: `the byte meter at ${max} of ${bytes} bytes`, text: notes }])).refused;
      } finally {
        setSparql(sp.d, { maxResultBytes: undefined });
      }
    }
    assert.equal(refused, 1, 'one byte under the answer refused alike, at its bytes answered alike');
    const after = sparqlStarIdCounts();
    // The wait for a current snapshot asks star queries of its own, so these are at least the cases' eight answers and five bodies.
    assert.ok(after.metered - before.metered >= 8, `every answer of the star path was metered on term ids (${after.metered - before.metered})`);
    assert.ok(after.written - before.written >= 5, `every body the star path answered was written from term ids (${after.written - before.written})`);
  });

  kase('S11b3: escaped and multi-byte values written as bytes from term ids answer alike', async () => {
    const { sparqlStarIdCounts } = await import('../../server/dist/rdf/sparql-answer.js');
    const before = sparqlStarIdCounts().bytes;
    const res = await differential([{ label: 'escaped and multi-byte values', text: `SELECT ?v WHERE { ?s <${ODD_NOTE}> ?v }` }]);
    assert.equal(res.rows, 1, 'the answer has rows');
    const values = res.on[0].body.results.bindings.map(b => b.v.value);
    // The odd terms JSON escapes, CSV quotes or that hold characters of two, three and four UTF-8 bytes (S11b1 and S11b3).
    for (const [what, test] of [['a quote and a backslash', v => v.includes('"') && v.includes('\\')], ['a lone surrogate', v => v.includes('lone')],
      ['U+2028 beside four-byte text', v => v.includes(`😀${LINE_SEPARATOR}`)], ['an IRI with a tab', v => v.includes('\t') && v.startsWith('http')],
      ['non-ASCII text with a comma', v => v.includes('é,日😀')]]) {
      assert.ok(values.some(test), `the answer holds ${what}`);
    }
    const sent = sparqlStarIdCounts().bytes - before;
    assert.ok(sent >= 1, `the star path's body was sent as the bytes the id writer built (${sent})`);
  });

  kase('S11b2: the columnar loop answers plain stars through the door as the existing engine does; every other shape stays off it', async () => {
    const i = sp.iri;
    const columnar = await import('../../server/dist/rdf/star/columnar.js').catch(() => null);
    assert.equal(typeof columnar?.columnarAnswers, 'function', 'the evaluator counts the answers its columnar loop gave (columnarAnswers)');
    const pairs = `SELECT ?p ?f WHERE { ?p <${i.feature}> ?f }`;
    setStarPath(sp.d, 'off');
    const size = (await sp.d.sparqlPost(sp.readKey, S, pairs)).body.results.bindings.length;
    assert.ok(size > 20, `the answer holds over 20 rows (${size})`);
    assert.ok(sp.fileRows.length > 0, 'the space has statements only file records state');
    const fileOnly = `SELECT ?f ?v WHERE { ?f <${sp.keyOf(sp.fileRows[0].p).slice(1)}> ?v }`;
    const plain = [
      { label: 'a bag', text: `SELECT ?p WHERE { ?p <${i.feature}> ?f }` },
      { label: 'DISTINCT over two columns', text: `SELECT DISTINCT ?t ?f WHERE { ?p <${i.productType}> ?t . ?p <${i.feature}> ?f }` },
      { label: `row bound ${size}`, text: pairs, opts: { params: { limit: size } } },
      { label: `row bound ${size - 1}`, text: pairs, opts: { params: { limit: size - 1 } } },
      { label: 'without the files right', text: fileOnly, key: sp.readKey },
      { label: 'with the files right', text: fileOnly, key: sp.filesKey },
    ];
    const outside = [
      { label: 'a filter', text: `SELECT ?r ?d WHERE { ?r <${i.reviewDay}> ?d FILTER (?d > 10) }` },
      { label: 'OPTIONAL', text: `SELECT ?r ?d ?x WHERE { ?r <${i.reviewDay}> ?d OPTIONAL { ?r <${i.rating1}> ?x } }` },
      { label: 'UNION', text: `SELECT ?p ?v WHERE { { ?p <${i.num1}> ?v } UNION { ?p <${i.num2}> ?v } }` },
      { label: 'ORDER BY', text: `SELECT ?r ?d WHERE { ?r <${i.reviewDay}> ?d } ORDER BY ?d` },
      { label: 'a hop', text: `SELECT ?r ?who ?friend WHERE { ?r <${i.reviewer}> ?who . ?who <${i.knows}> ?friend }` },
    ];
    // The counter is read around each request alone, after the wait for a current snapshot (which asks star queries of its own).
    setStarPath(sp.d, 'on');
    await current();
    for (const [items, want] of [[plain, 1], [outside, 0]]) {
      for (const it of items) {
        const before = columnar.columnarAnswers();
        const r = await sp.d.sparqlPost(it.key ?? sp.readKey, S, it.text, it.opts);
        assert.ok(answeredByStar(r), `${it.label}: the star path answers (${r.status}): ${r.headers['server-timing']}`);
        assert.equal(columnar.columnarAnswers() - before, want, `${it.label}: answers of the columnar loop`);
      }
    }
    const res = await differential([...plain, ...outside]);
    assert.equal(res.refused, 1, `the answer past its row bound refused alike (${res.refused})`);
    const capped = refusalCases(i).find(c => c.code === 'sparql_too_much_read');
    try {
      setStarPath(sp.d, 'on');
      await current();
      setSparql(sp.d, capped.sparql);
      const before = columnar.columnarAnswers();
      const on = await sp.d.sparqlPost(sp.readKey, S, capped.text, capped.opts);
      assert.ok(answeredByStar(on), `the read cap: the star path took the query: ${on.status} ${on.headers['server-timing']}`);
      assert.equal(columnar.columnarAnswers(), before, 'a refused answer is no answer of the loop');
      setStarPath(sp.d, 'off');
      const off = await sp.d.sparqlPost(sp.readKey, S, capped.text, capped.opts);
      assert.equal(on.body?.code, 'sparql_too_much_read', `the read cap: refused ${on.status} ${on.text.slice(0, 200)}`);
      assert.deepEqual(on.body, off.body, 'the read cap: the refusal\'s body');
    } finally {
      setSparql(sp.d, Object.fromEntries(Object.keys(capped.sparql).map(k => [k, undefined])));
    }
  });

  kase('a row cap, the index read cap and the deadline refuse with the same status, body and Retry-After', async () => {
    const typed = await sp.d.col(`${S}_rdf_terms`).findOne({ $or: [{ k: `I${RDF_TYPE}` }, { v: `I${RDF_TYPE}` }] });
    assert.ok(await sp.d.col(`${S}_rdf_quads`).countDocuments({ p: typed._id }) > 1_000, 'the space states rdf:type more than a thousand times');
    for (const c of refusalCases(sp.iri)) {
      const undo = Object.fromEntries(Object.keys(c.sparql).map(k => [k, undefined]));
      try {
        setStarPath(sp.d, 'on');
        await current();
        setSparql(sp.d, c.sparql);
        const on = await sp.d.sparqlPost(sp.readKey, S, c.text, c.opts);
        assert.ok(answeredByStar(on), `${c.label}: the star path took the query: ${on.status} ${on.headers['server-timing']}`);
        setStarPath(sp.d, 'off');
        const off = await sp.d.sparqlPost(sp.readKey, S, c.text, c.opts);
        assert.equal(off.status, c.status, `${c.label}: off refuses ${c.status}: ${off.text.slice(0, 300)}`);
        assert.equal(on.status, off.status, `${c.label}: the status`);
        assert.equal(on.body?.code, c.code, `${c.label}: the star path refuses ${c.code}`);
        assert.deepEqual(on.body, off.body, `${c.label}: the refusal's body`);
        assert.equal(on.headers['retry-after'], off.headers['retry-after'], `${c.label}: Retry-After`);
      } finally {
        setSparql(sp.d, undo);
      }
    }
  });
}

/**
 * S13d (design e10 through the door): over 8 192 statements written (new products tied on the ORDER BY label, numbers and labels changed,
 * feature edges deleted) fold the snapshot, then run the cases `keep` takes again from the folded snapshot and its overlay. The writes and
 * the fold take about a second; the cases run again over the grown space take minutes, so the files that hold this claim take them in parts.
 */
export async function writesThatFoldThenCases(keep, draws = {}) {
  const { waitForValue } = await import('../_shared/wait-for.mjs');
  const { heldStarSnapshot, starSnapshotLoading, starFolds } = await starEngine();
  assert.equal(typeof starFolds, 'function', 'the engine counts the folds it ran (starFolds)');
  const i = sp.iri;
  const num1 = `I${i.num1}`;
  const LABEL = `I${RDFS_LABEL}`;
  setStarPath(sp.d, 'on');
  const base = await untilSnapshotCurrent(sp.d, S, ask);
  const folds = starFolds();
  const values = [];
  for (let n = 0; n < 10; n++) values.push((await recordStatements(sp.d, S, 'entity', `prod-${40 + n}`)).find(st => st[1] === num1)[2]);
  const labels = [];
  for (let n = 0; n < 10; n++) labels.push((await recordStatements(sp.d, S, 'entity', `prod-${60 + n}`)).find(st => st[1] === LABEL)[2]);
  // Over 8 192 statements in applies of 100 new products: a type, a number the space holds, a label another product holds (a tie under
  // the ORDER BY the rank walk reads) and four new labels; then numbers and labels of base products changed, and feature edges deleted.
  const product = (n) => `I${sp.at('prod-0').replace(/prod-0$/, `q961-s13d-${n}`)}`;
  for (let a = 0; a < 14; a++) {
    await applyRecords(sp.d, S, Array.from({ length: 100 }, (_, x) => {
      const n = a * 100 + x;
      const s = product(n);
      return { kind: 'entity', id: `q961-s13d-${n}`, statements: [[s, `I${i.productType}`, `I${i.types[n % 3]}`], [s, num1, values[n % 10]], [s, LABEL, labels[n % 10]],
        ...[0, 1, 2, 3].map(j => [s, LABEL, `L${JSON.stringify([`q961 s13d product ${n} ${j}`, '', ''])}`])] };
    }));
  }
  for (let n = 0; n < 6; n++) {
    await rewriteRecord(sp.d, S, 'entity', `prod-${70 + n}`, sts => sts.map(st => (st[1] === num1 ? [st[0], st[1], values[(n + 3) % 10]] : st[1] === LABEL && st[0] === `I${sp.at(`prod-${70 + n}`)}` ? [st[0], st[1], labels[n]] : st)));
  }
  const edges = (await sp.d.col(`${S}_rdf_records`).find({ _id: /^edge:pf-/ }, { projection: { _id: 1 } }).skip(40).limit(5).toArray()).map(e => e._id.slice('edge:'.length));
  for (const edge of edges) await applyRecords(sp.d, S, [{ kind: 'edge', id: edge, statements: [] }]);
  let seen = 'nothing held';
  const folded = await waitForValue(async () => {
    await ask();
    const held = heldStarSnapshot(S);
    seen = held === undefined ? 'none' : `at ${held.seq}, folded from ${String(held.foldedFrom)}, ${starFolds() - folds} folds`;
    return starSnapshotLoading(S) === undefined && held !== undefined && held !== base && typeof held.foldedFrom === 'number' ? held : undefined;
  }, 60_000, 50, () => `no fold swapped a snapshot in: held ${seen}`);
  assert.ok(starFolds() > folds, 'the engine ran a fold');
  // One write after the fold, so the index stands past the folded snapshot's counter as `current` asks.
  await rewriteRecord(sp.d, S, 'entity', 'prod-77', sts => sts.map(st => (st[1] === num1 ? [st[0], st[1], values[9]] : st)));
  await rerunCases(folded, 'after the S13d fold', keep, draws);
  assert.equal(heldStarSnapshot(S) === folded, true, 'no load or fold ran while the cases were answered again');
}

/**
 * S13b1: load the snapshot, write over subjects and terms it holds through the store's own apply (a number changed to one the dictionary
 * holds, a label changed to another product's, a feature edge deleted, a statement removed, a statement moved from K to F), then run the
 * cases `keep` takes again: each must be answered by the star path from the snapshot loaded before the writes (still held, so a silent
 * reload cannot pass). The writes take a second; the cases take minutes, so the files that hold this claim take them in parts.
 */
export async function writesOverHeldSubjectsThenCases(keep) {
  const i = sp.iri;
  const LABEL = `I${RDFS_LABEL}`;
  const objectOf = async (id, predicate) => (await recordStatements(sp.d, S, 'entity', id)).find(st => st[1] === `I${predicate}`)?.[2]
    ?? assert.fail(`prod ${id} states ${predicate}`);
  // Before the snapshot loads: one statement stated by a knowledge record and a file record (in K), which a write below moves to F.
  const shared = [`I${sp.at('prod-12')}`, LABEL, await objectOf('prod-13', RDFS_LABEL)];
  await applyRecords(sp.d, S, [{ kind: 'entity', id: 'q961-s13b1-kf', statements: [shared] }, { kind: 'file', id: 'q961-s13b1-kf', statements: [shared] }]);
  setStarPath(sp.d, 'on');
  const base = await untilSnapshotCurrent(sp.d, S, ask);

  // The writes, each one apply: a number changed to one the dictionary holds; a label (the ORDER BY key the rank walk reads) changed to
  // another product's, a tie; a feature edge deleted (its subjects stay); a statement removed; the shared statement moved from K to F.
  const value = await objectOf('prod-50', i.num1);
  assert.notEqual(await objectOf('prod-3', i.num1), value, 'the number changes');
  await rewriteRecord(sp.d, S, 'entity', 'prod-3', sts => sts.map(st => (st[1] === `I${i.num1}` ? [st[0], st[1], value] : st)));
  const label = await objectOf('prod-8', RDFS_LABEL);
  await rewriteRecord(sp.d, S, 'entity', 'prod-7', sts => sts.map(st => (st[1] === LABEL && st[0] === `I${sp.at('prod-7')}` ? [st[0], st[1], label] : st)));
  const edge = await sp.d.col(`${S}_rdf_records`).findOne({ _id: /^edge:pf-2-/ });
  assert.ok(edge, 'prod-2 has a feature edge');
  await applyRecords(sp.d, S, [{ kind: 'edge', id: edge._id.slice('edge:'.length), statements: [] }]);
  await rewriteRecord(sp.d, S, 'entity', 'prod-11', sts => sts.filter(st => st[1] !== `I${i.textual1}`));
  await applyRecords(sp.d, S, [{ kind: 'entity', id: 'q961-s13b1-kf', statements: [] }]);

  const first = await sp.d.sparqlPost(sp.readKey, S, `SELECT ?p ?v WHERE { ?p <${i.num1}> ?v }`);
  assert.ok(answeredByStar(first), `after the writes the star path answers from the snapshot loaded before them: ${first.headers['server-timing']}`);
  await rerunCases(base, 'after the S13b1 writes', keep);
  const { heldStarSnapshot } = await starEngine();
  assert.equal(heldStarSnapshot(S) === base, true, 'no load ran while the cases were answered again');
}
