/**
 * The star path answers a space whose schema entails statements as the existing engine does (Q-961 rebased over bundle-277, Q-1099: the
 * query door reads the statements a member's schema entails, `server/src/rdf/entailing-quad-source.ts`; the star door answers before that
 * source is opened, `server/src/rdf/sparql-answer.ts`, `server/src/rdf/star/entailment.ts`).
 *
 * ## The rule
 *
 * One BSBM-shaped space whose schema declares a type hierarchy (`product` and `review` are sub-types of `thing`, `gadget` a sub-type of
 * `product`), an inverse name (`reviewer` is `reviewedBy` turned round) and, through the fixed labels, `sameAs` and `differentFrom` (stored between
 * persons in one direction). Every query is asked of the real door twice, with `sparql.starPath` `on` and `off`, and the answers are the
 * same: the same status and the same rows (as bags; an ordered, sliced query tie-aware).
 *
 * 1. **A type pattern that entails is answered by the star path as an OR of the postings of the types it matches** (`?x a <thing>` reads the
 *    products and the reviews, none of which state `thing`): the star path answers it (its `Server-Timing` names the phase `star`), in a
 *    star pattern, a hop with a constant object, an anchored gate, an OPTIONAL group and a UNION, each record once.
 * 2. **A pattern the star cannot answer the entailed way stays on the existing engine** (`?x a ?c`, an inverse name, a symmetric label,
 *    `sameAs`, `differentFrom`): the answer's `Server-Timing` names no phase `star`.
 * 3. **A query that entails nothing is answered by the star path as before**: the BSBM Q1, Q3, Q4 and Q5 draws, and the LUBM Q7, Q8, Q12 and
 *    Q13 shapes over a class that has no sub-type.
 * 4. A type with more matched types than `ENTAILED_PATTERNS_MAX` stays on the existing engine, which refuses it too-large, so both paths
 *    answer the same refusal.
 *
 * ## Seen red
 *
 * On the rebase of the engine over 44cc45d21 before the star door asked the entailing rule: every query of rule 1 and 2 differs (`on` reads
 * the stored statements only: `?x a <thing>` answers no row where `off` answers every product and review).
 *
 * ## A flake, and what holds it (S2)
 *
 * Full run 48936802343 (database shard 2, 77 s against 35 s alone): `Q4 draw 0` was answered by the existing engine. Its `Server-Timing` named
 * `verdict;dur=8253.95` and then `plan` and `run` and no `star`: the index's verdict read the records (a quiet space, so no write behind it)
 * until the verdict's catch-up wait ended at a quarter of the query's deadline. It did not reproduce here: this file ran green 10 of 10 alone
 * (33 to 35 s) and 5 of 5 beside two other database files (50 s). The claim of rules 1 and 3 is that an idle star path answers, so a draw
 * the star path must answer is asked again, after `untilSnapshotCurrent`, until it does (60 s at most, `answered`); a path that never
 * answers still fails, naming the last `Server-Timing` and the fallbacks counted by reason.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-what-the-entailing-reading-answers-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { baseOf } from './_sparql-doors.mjs';
import { openStarSpace, RDF_TYPE, RDFS_LABEL, termText, sameAnswer, unsliced, seeded, bsbmTemplates, bsbmDraw, bsbmFacts } from './_star-evaluator.mjs';
import { setStarPath, answeredByStar, untilSnapshotCurrent, starEngine, metricsText } from './_star-path.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';
import { buildIndexes, bendState, edgeDoc } from './_triple-index-read.mjs';

const skip = await mongoSkipReason();
const S = 'q961-entailed';
const DRAWS = 30;
const SEED = 961_277;
const OWL = 'http://www.w3.org/2002/07/owl#';
const cls = (type) => `${baseOf(S)}vocab/entity/${type}`;
const edgeLabel = (name) => `${baseOf(S)}vocab/edge/${name}`;
/**
 * The cap of types one pattern is rewritten into (`ENTAILED_PATTERNS_MAX`), read as the text of the built file: importing the module here would
 * load the server's config loader before the door sets its CONFIG_PATH. `wide` has one more matched type than the cap allows.
 */
const CAP = Number(/export const ENTAILED_PATTERNS_MAX = (\d+);/.exec(await readFile(new URL('../../server/dist/rdf/entailing-quad-source.js', import.meta.url), 'utf8').catch(() => ''))?.[1]);
const BULK = Object.fromEntries(Array.from({ length: Number.isInteger(CAP) ? CAP : 64 }, (_, n) => [`bulk${n}`, { subTypeOf: ['wide'] }]));
const META = {
  typeSchemas: {
    entity: { thing: {}, product: { subTypeOf: ['thing'] }, gadget: { subTypeOf: ['product'] }, review: { subTypeOf: ['thing'] }, person: {}, feature: {}, producttype: {}, wide: {}, ...BULK },
    edge: { reviewer: { inverseOf: 'reviewedBy' } },
  },
};
const SAME = [['edges', edgeDoc(S, 'same-0', 'person-0', 'person-1', 'sameAs')], ['edges', edgeDoc(S, 'same-1', 'person-3', 'person-2', 'sameAs')], ['edges', edgeDoc(S, 'diff-0', 'person-4', 'person-5', 'differentFrom')]];

let sp, facts;
const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);
const asRows = (r) => (typeof r.body.boolean === 'boolean' ? { variables: [], rows: [[String(r.body.boolean)]] }
  : { variables: r.body.head.vars, rows: r.body.results.bindings.map(b => r.body.head.vars.map(v => termText(b[v]))) });
const hasRows = (r) => (typeof r.body.boolean === 'boolean' ? r.body.boolean : r.body.results.bindings.length > 0);

/** The star path's fallbacks so far, by reason, as `/metrics` counts them (`ythril_sparql_star_fallbacks_total`), for a message. */
async function fallbacksNow() {
  return (await metricsText()).split('\n').filter(l => l.startsWith('ythril_sparql_star_fallbacks_total')).join('; ') || 'none counted';
}

/**
 * The answer to `it` under `on`. A query the star path must answer is asked again until it does, at most 60 s: the claim here is that an idle
 * star path answers, and the index's verdict can read the records for a while with no write behind it when the runner is crowded (Full run
 * 48936802343: `Q4 draw 0` waited 8.2 s in its verdict, then the existing engine answered). Each miss waits for the snapshot to be current again
 * (`untilSnapshotCurrent`) before it asks again, never for a longer fixed time; a path that never answers fails the wait, naming the last
 * answer's `Server-Timing` and the fallbacks counted by reason. A query the existing engine must answer is asked once.
 */
async function answered(it) {
  if (it.via !== 'star') return sp.d.sparqlPost(sp.readKey, S, it.text);
  let last;
  let misses = 0;
  await waitForValue(async () => {
    last = await sp.d.sparqlPost(sp.readKey, S, it.text);
    if (answeredByStar(last)) return true;
    misses++;
    await untilSnapshotCurrent(sp.d, S, ask);
    return undefined;
  }, 60_000, 50, async () => `${it.label}: not answered by the star path after ${misses} asks (${last?.status}): ${last?.headers['server-timing']}; fallbacks: ${await fallbacksNow()}`);
  return last;
}

/**
 * Ask each item (`{ label, text, via, order, mustHaveRows }`) with the star path `on`, then `off`: `via` is `star` or `engine`, the path
 * that answers under `on`; the answers are compared. Answers the number of items that answered rows.
 */
async function differential(items) {
  setStarPath(sp.d, 'on');
  await untilSnapshotCurrent(sp.d, S, ask);
  const on = [];
  for (const it of items) {
    const r = await answered(it);
    assert.equal(answeredByStar(r), it.via === 'star', `${it.label}: answered by the ${it.via === 'star' ? 'star path' : 'existing engine'} (${r.status}): ${r.headers['server-timing']}\n${it.text}`);
    on.push(r);
  }
  setStarPath(sp.d, 'off');
  const off = [];
  const whole = [];
  for (const it of items) {
    off.push(await sp.d.sparqlPost(sp.readKey, S, it.text));
    whole.push(it.order ? await sp.d.sparqlPost(sp.readKey, S, unsliced(it.text)) : null);
  }
  let rows = 0;
  items.forEach((it, i) => {
    const [a, b] = [on[i], off[i]];
    assert.equal(a.status, b.status, `${it.label}: the status (on ${a.status}, off ${b.status})\n${it.text}`);
    if (b.status !== 200) {
      assert.deepEqual(a.body, b.body, `${it.label}: the refusal's body\n${it.text}`);
      return;
    }
    try {
      sameAnswer(asRows(a), asRows(b), it.label, it.order ?? null, it.order ? asRows(whole[i]) : null);
    } catch (e) {
      e.message = `${e.message}\n${it.text}`;
      throw e;
    }
    if (it.mustHaveRows) assert.ok(hasRows(b), `${it.label}: the existing engine answers rows (the control that the comparison is not of two empty answers)\n${it.text}`);
    if (hasRows(b)) rows++;
  });
  return rows;
}

describe('the star path answers what the entailing reading answers', { skip, timeout: 900_000 }, () => {
  before(async () => {
    sp = await openStarSpace('q961-entailed', S, { meta: META, extraDocs: SAME });
    facts = await bsbmFacts(sp, S);
  });
  after(async () => { await sp?.d.close(); });

  it('the BSBM Q1, Q3, Q4 and Q5 draws, which entail nothing, answer alike and from the star path', async () => {
    for (const name of ['Q1', 'Q3', 'Q4', 'Q5']) {
      const t = bsbmTemplates(sp.iri)[name];
      const rnd = seeded(SEED + name.charCodeAt(1));
      const items = Array.from({ length: DRAWS }, (_, i) => ({
        label: `${name} draw ${i}`, via: 'star', text: t.text(bsbmDraw(rnd, facts, sp.iri.types)), order: { key: t.key, offset: t.offset, limit: t.limit },
      }));
      const rows = await differential(items);
      assert.ok(rows >= DRAWS / 8, `${name}: at least an eighth of the draws have rows (${rows})`);
    }
  });

  it('the BSBM Q8 draws read the inverse name of reviewer: the existing engine answers, alike', async () => {
    const t = bsbmTemplates(sp.iri).Q8;
    const rnd = seeded(SEED + 8);
    const items = Array.from({ length: DRAWS }, (_, i) => ({
      label: `Q8 draw ${i}`, via: 'engine', text: t.text(bsbmDraw(rnd, facts, sp.iri.types)), order: { key: t.key, offset: t.offset, limit: t.limit },
    }));
    const rows = await differential(items);
    assert.ok(rows >= DRAWS / 8, `Q8: at least an eighth of the draws have rows (${rows})`);
  });

  it('a type pattern that entails is answered by the star path as the OR of the types it matches, in each place a pattern stands', async () => {
    const i = sp.iri;
    const [thing, product, review] = [cls('thing'), cls('product'), cls('review')];
    const P0 = `<${sp.at('prod-0')}>`;
    const items = [
      { label: 'star pattern, a super-type no record states', text: `SELECT ?x WHERE { ?x <${RDF_TYPE}> <${thing}> }` },
      { label: 'star pattern and a label', text: `SELECT ?x ?l WHERE { ?x <${RDF_TYPE}> <${thing}> . ?x <${RDFS_LABEL}> ?l }` },
      { label: 'a type with a sub-type no record states, and a range', text: `SELECT ?x ?n WHERE { ?x <${RDF_TYPE}> <${product}> . ?x <${i.num1}> ?n . FILTER (?n > 100) }` },
      { label: 'ASK', text: `ASK { ?x <${RDF_TYPE}> <${thing}> . ?x <${i.num1}> ?n }` },
      { label: 'hop with a constant object', text: `SELECT ?r ?p WHERE { ?r <${i.reviewFor}> ?p . ?p <${RDF_TYPE}> <${thing}> }` },
      { label: 'anchored gate, open', text: `SELECT ?p WHERE { ?p <${i.productType}> <${i.types[0]}> . ${P0} <${RDF_TYPE}> <${thing}> }` },
      { label: 'OPTIONAL group', text: `SELECT ?r ?x WHERE { ?r <${i.reviewDay}> ?d . OPTIONAL { ?r <${RDF_TYPE}> <${thing}> . ?r <${i.title}> ?x } }` },
      { label: 'UNION', text: `SELECT ?x WHERE { { ?x <${RDF_TYPE}> <${product}> . ?x <${i.num1}> ?a } UNION { ?x <${RDF_TYPE}> <${review}> . ?x <${i.rating1}> ?b } }` },
      { label: 'the LUBM Q7 shape', text: `SELECT ?X ?Y WHERE { ?X <${RDF_TYPE}> <${review}> . ?Y <${RDF_TYPE}> <${thing}> . ?X <${i.reviewFor}> ?Y . <${sp.at('rev-5')}> <${i.reviewFor}> ?Y }` },
      { label: 'the LUBM Q8 shape', text: `SELECT ?X ?Y ?Z WHERE { ?X <${RDF_TYPE}> <${review}> . ?Y <${RDF_TYPE}> <${product}> . ?X <${i.reviewFor}> ?Y . ?Y <${i.productType}> <${i.types[0]}> . ?X <${i.title}> ?Z }` },
      { label: 'the LUBM Q12 shape', text: `SELECT ?X ?Y WHERE { ?X <${RDF_TYPE}> <${review}> . ?Y <${RDF_TYPE}> <${thing}> . ?X <${i.reviewFor}> ?Y . ?Y <${i.productType}> <${i.types[1]}> }` },
    ].map(it => ({ ...it, via: 'star', mustHaveRows: true }));
    const rows = await differential(items);
    assert.equal(rows, items.length, 'every case answers rows');
  });

  it('a pattern the star cannot answer the entailed way stays on the existing engine, and the answers are alike', async () => {
    const i = sp.iri;
    const items = [
      { label: 'a type pattern with an unbound object', text: `SELECT ?x ?c WHERE { ?x <${i.num1}> ?n . ?x <${RDF_TYPE}> ?c }` },
      { label: 'an anchored type pattern with an unbound object', text: `SELECT ?f ?c WHERE { ?f <${RDFS_LABEL}> ?n . ${`<${sp.at('prod-0')}>`} <${RDF_TYPE}> ?c }` },
      { label: 'the inverse name', text: `SELECT ?p ?r WHERE { ?p <${edgeLabel('reviewedBy')}> ?r . ?p <${RDFS_LABEL}> ?l }` },
      { label: 'the declared label of an inverse name', text: `SELECT ?r ?p WHERE { ?r <${i.reviewer}> ?p . ?r <${i.title}> ?t }` },
      { label: 'sameAs, a symmetric label', text: `SELECT ?x ?y WHERE { ?x <${OWL}sameAs> ?y . ?x <${RDFS_LABEL}> ?l }` },
      { label: 'differentFrom, a symmetric label', text: `SELECT ?x ?y WHERE { ?x <${OWL}differentFrom> ?y . ?x <${RDFS_LABEL}> ?l }` },
      { label: 'sameAs in an OPTIONAL group', text: `SELECT ?x ?y WHERE { ?x <${RDFS_LABEL}> ?l . OPTIONAL { ?x <${OWL}sameAs> ?y } }` },
    ].map(it => ({ ...it, via: 'engine', mustHaveRows: true }));
    await differential(items);
  });

  it('a type that matches more types than ENTAILED_PATTERNS_MAX is refused alike by both paths', async () => {
    // `wide` matches the cap and one more: the existing engine refuses the pattern too-large (413), so the star path must hand the query on
    // rather than answer it from the postings.
    assert.ok(Number.isInteger(CAP) && CAP >= 2, `the built entailing source exports its cap (${CAP})`);
    const text = `SELECT ?x WHERE { ?x <${RDF_TYPE}> <${cls('wide')}> . ?x <${RDFS_LABEL}> ?l }`;
    setStarPath(sp.d, 'on');
    await untilSnapshotCurrent(sp.d, S, ask);
    const a = await sp.d.sparqlPost(sp.readKey, S, text);
    setStarPath(sp.d, 'off');
    const b = await sp.d.sparqlPost(sp.readKey, S, text);
    assert.equal(b.status, 413, `the existing engine refuses the wide type: ${b.status} ${b.text.slice(0, 200)}`);
    assert.equal(answeredByStar(a), false, 'the star path hands the wide type on');
    assert.equal(a.status, b.status);
    assert.deepEqual(a.body, b.body, 'the same refusal');
  });

  // Bundle-277 moved the index's form from 3 to 4 (the fixed labels' row): every index written before reads as another form, its queries read the
  // records, and a rebuild writes the current one. The star path holds a snapshot of the old index: it must drop it, and load the rebuilt one.
  it('a held snapshot is dropped when the index reads as the form before, and loaded again from the rebuilt index', async () => {
    const { heldStarSnapshot } = await starEngine();
    const { rdfSpaceState } = await import('../../server/dist/rdf/rdf-space-state.js');
    const { getConfig } = await import('../../server/dist/config/loader.js');
    const { canonicalJsonHash } = await import('../../server/dist/util/canonical-json.js');
    const { formKeyOf } = await import('../../server/dist/rdf/triple-index/store.js');
    const { UCUM_TABLE_VERSION } = await import('../../schema/dist/ucum.js');
    const state = rdfSpaceState(getConfig(), S, undefined, () => '');
    assert.ok(state.ok, 'the space reads as RDF');
    const formThree = canonicalJsonHash({ formVersion: 3, ucumTable: UCUM_TABLE_VERSION, meta: state.meta });
    assert.notEqual(formThree, formKeyOf(state.meta), 'the current form is not version 3');
    const text = `SELECT ?x ?l WHERE { ?x <${RDF_TYPE}> <${cls('thing')}> . ?x <${RDFS_LABEL}> ?l }`;
    setStarPath(sp.d, 'on');
    const held = await untilSnapshotCurrent(sp.d, S, ask);
    assert.ok(answeredByStar(await sp.d.sparqlPost(sp.readKey, S, text)), 'the star path answers from the snapshot of the current form');
    const was = await bendState(sp.d, S, { formKey: formThree });
    try {
      const during = await sp.d.sparqlPost(sp.readKey, S, text);
      assert.equal(during.status, 200, during.text.slice(0, 200));
      assert.equal(answeredByStar(during), false, 'an index of another form is not read from the snapshot');
      assert.equal(heldStarSnapshot(S), undefined, 'the snapshot of the index of another form is dropped');
    } finally {
      await buildIndexes([S]);
    }
    const again = await untilSnapshotCurrent(sp.d, S, ask);
    assert.notEqual(again, held, 'the snapshot is loaded again from the rebuilt index');
    const after = await sp.d.sparqlPost(sp.readKey, S, text);
    assert.ok(answeredByStar(after), 'the star path answers from the reloaded snapshot');
    assert.ok(was !== null, 'the state row was read before it was bent');
  });
});
