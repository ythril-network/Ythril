/**
 * The star path answers a space whose schema declares a label hierarchy as the existing engine does (Q-961 rebased over bundle-278, Q-778: a
 * label with a sub-label, an equivalent or a label above it entails statements, so `patternEntails` in `server/src/rdf/entailing-quad-source.ts`
 * is true for every label of a hierarchy, a leaf included, and a label's readings are `LabelReadings`, `schema/src/schema-closure.ts`).
 *
 * ## The rule
 *
 * One BSBM-shaped space whose schema declares a hierarchy of edge labels: `reviewFor` (a leaf) is a sub-label of `relatedTo`; `knows` is a
 * sub-label of `contact`, and `acquaintedWith` is equivalent to `knows`; `broad` has 70 sub-labels, more than `ENTAILED_PATTERNS_MAX`. Rows are
 * stored under the parent, the equivalent and the wide label's sub-labels besides the data's own. Every query is asked of the real door twice,
 * with `sparql.starPath` `on` and `off`, and the answers are the same: the same status and the same rows (as bags; an ordered, sliced query
 * tie-aware).
 *
 * 1. **A pattern on a label of a hierarchy is answered by the existing engine**, whichever label it names, in each place a pattern stands (a
 *    star pattern, an OPTIONAL group, a UNION branch, a hop, next to a type pattern that entails): the leaf, the parent, the middle label and
 *    the equivalent. Its `Server-Timing` names no phase `star`, and the rows are those the entailing reading answers: the parent's rows
 *    include its sub-labels', the equivalent's the same set as its other end's.
 * 2. **A label with more sub-labels than `ENTAILED_PATTERNS_MAX` is answered alike**: the entailing source reads a label's rows in one
 *    pattern per orientation, so a wide hierarchy is not refused, and the star path hands it on all the same.
 * 3. **A query on labels outside every hierarchy is answered by the star path as before**: a BSBM Q1 draw and a feature pattern, in a space
 *    whose schema has a hierarchy elsewhere.
 *
 * ## Green at once, and why
 *
 * The star path hands on a label of a hierarchy through `server/src/rdf/star/entailment.ts` `entailedPattern`: `patternEntails` is true and the
 * predicate is not `rdf:type`, so the plan is null. The rule is green on the rebase at once (a star path keyed on the old `patternEntails`, which
 * was false for a leaf, answers the leaf from the stored rows alone: `via: 'engine'` of the leaf case is the case that fails on it).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-a-label-hierarchy-as-the-entailing-reading-does-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { baseOf } from './_sparql-doors.mjs';
import { openStarSpace, RDF_TYPE, RDFS_LABEL, termText, sameAnswer, unsliced, seeded, bsbmTemplates, bsbmDraw, bsbmFacts } from './_star-evaluator.mjs';
import { setStarPath, answeredByStar, untilSnapshotCurrent } from './_star-path.mjs';
import { edgeDoc } from './_triple-index-read.mjs';

const skip = await mongoSkipReason();
const S = 'q961-label-hierarchy';
const DRAWS = 20;
const SEED = 961_278;
const cls = (type) => `${baseOf(S)}vocab/entity/${type}`;
const edgeLabel = (name) => `${baseOf(S)}vocab/edge/${name}`;
/** The cap of patterns one pattern is rewritten into (`ENTAILED_PATTERNS_MAX`), read as the text of the built file, as the entailing-reading spec reads it. */
const CAP = Number(/export const ENTAILED_PATTERNS_MAX = (\d+);/.exec(await readFile(new URL('../../server/dist/rdf/entailing-quad-source.js', import.meta.url), 'utf8').catch(() => ''))?.[1]);
/** `broad` has one more sub-label than the cap allows. */
const WIDE = (Number.isInteger(CAP) ? CAP : 64) + 6;
const SUBS = Object.fromEntries(Array.from({ length: WIDE }, (_, n) => [`broad${n}`, { subLabelOf: ['broad'] }]));
const META = {
  typeSchemas: {
    entity: { thing: {}, product: { subTypeOf: ['thing'] }, review: { subTypeOf: ['thing'] }, person: {}, feature: {}, producttype: {} },
    edge: {
      relatedTo: {}, reviewFor: { subLabelOf: ['relatedTo'] },
      contact: {}, knows: { subLabelOf: ['contact'] }, acquaintedWith: { equivalentLabel: ['knows'] },
      broad: {}, ...SUBS,
    },
  },
};
const DOCS = [
  // The parents' own rows, the equivalent's, and the wide label's.
  ['edges', edgeDoc(S, 'rel-0', 'rev-0', 'prod-3', 'relatedTo')],
  ['edges', edgeDoc(S, 'rel-1', 'rev-1', 'prod-4', 'relatedTo')],
  ['edges', edgeDoc(S, 'con-0', 'person-1', 'person-7', 'contact')],
  ['edges', edgeDoc(S, 'acq-0', 'person-2', 'person-9', 'acquaintedWith')],
  ['edges', edgeDoc(S, 'acq-1', 'person-4', 'person-11', 'acquaintedWith')],
  ['edges', edgeDoc(S, 'broad-own', 'person-0', 'person-1', 'broad')],
  ['edges', edgeDoc(S, 'broad-3', 'person-2', 'person-3', 'broad3')],
  ['edges', edgeDoc(S, 'broad-last', 'person-4', 'person-5', `broad${WIDE - 1}`)],
];

let sp, facts;
const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);
const asRows = (r) => (typeof r.body.boolean === 'boolean' ? { variables: [], rows: [[String(r.body.boolean)]] }
  : { variables: r.body.head.vars, rows: r.body.results.bindings.map(b => r.body.head.vars.map(v => termText(b[v]))) });
const hasRows = (r) => (typeof r.body.boolean === 'boolean' ? r.body.boolean : r.body.results.bindings.length > 0);

/**
 * Ask each item (`{ label, text, via, order, mustHaveRows, rows }`) with the star path `on`, then `off`: `via` is `star` or `engine`, the path that
 * answers under `on`; the answers are compared, and `rows` (when given) is the number of rows the existing engine answers. Answers the number of
 * items that answered rows.
 */
async function differential(items) {
  setStarPath(sp.d, 'on');
  await untilSnapshotCurrent(sp.d, S, ask);
  const on = [];
  for (const it of items) {
    const r = await sp.d.sparqlPost(sp.readKey, S, it.text);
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
    assert.equal(b.status, 200, `${it.label}: the existing engine answers (${b.status} ${b.text.slice(0, 200)})\n${it.text}`);
    try {
      sameAnswer(asRows(a), asRows(b), it.label, it.order ?? null, it.order ? asRows(whole[i]) : null);
    } catch (e) {
      e.message = `${e.message}\n${it.text}`;
      throw e;
    }
    if (it.mustHaveRows) assert.ok(hasRows(b), `${it.label}: the existing engine answers rows (the control that the comparison is not of two empty answers)\n${it.text}`);
    if (it.rows !== undefined) assert.equal(asRows(b).rows.length, it.rows, `${it.label}: the rows the entailing reading answers\n${it.text}`);
    if (hasRows(b)) rows++;
  });
  return rows;
}

describe('the star path answers a label hierarchy as the entailing reading does', { skip, timeout: 900_000 }, () => {
  before(async () => {
    sp = await openStarSpace('q961-label-hierarchy', S, { meta: META, extraDocs: DOCS });
    facts = await bsbmFacts(sp, S);
  });
  after(async () => { await sp?.d.close(); });

  it('a pattern on the leaf, the parent, the middle label or the equivalent is answered by the existing engine, and the answers are alike', async () => {
    const i = sp.iri;
    const [thing, person] = [cls('thing'), cls('person')];
    const items = [
      { label: 'the leaf label, a star pattern', text: `SELECT ?r ?p ?t WHERE { ?r <${i.reviewFor}> ?p . ?r <${i.title}> ?t }`, rows: 160 },
      { label: 'the parent label, its sub-label\'s rows and its own', text: `SELECT ?r ?p ?t WHERE { ?r <${edgeLabel('relatedTo')}> ?p . ?r <${i.title}> ?t }`, rows: 162 },
      { label: 'the middle label, its own rows and the equivalent\'s', text: `SELECT ?x ?y ?l WHERE { ?x <${i.knows}> ?y . ?x <${RDFS_LABEL}> ?l }` },
      { label: 'the label above the middle label', text: `SELECT ?x ?y ?l WHERE { ?x <${edgeLabel('contact')}> ?y . ?x <${RDFS_LABEL}> ?l }` },
      { label: 'the equivalent label', text: `SELECT ?x ?y ?l WHERE { ?x <${edgeLabel('acquaintedWith')}> ?y . ?x <${RDFS_LABEL}> ?l }` },
      { label: 'the leaf label in an ordered, sliced query', order: { key: 1, offset: 3, limit: 15 },
        text: `SELECT ?r ?t WHERE { ?r <${i.reviewFor}> ?p . ?r <${i.title}> ?t } ORDER BY ?t OFFSET 3 LIMIT 15` },
      { label: 'the leaf label in an OPTIONAL group', text: `SELECT ?r ?x WHERE { ?r <${i.reviewDay}> ?d . OPTIONAL { ?r <${i.reviewFor}> ?x . ?r <${i.title}> ?t } }` },
      { label: 'the parent label in an OPTIONAL group', text: `SELECT ?r ?x WHERE { ?r <${i.reviewDay}> ?d . OPTIONAL { ?r <${edgeLabel('relatedTo')}> ?x . ?r <${i.title}> ?t } }` },
      { label: 'a UNION of the leaf and the equivalent', text: `SELECT ?x ?y WHERE { { ?x <${i.reviewFor}> ?y . ?x <${i.title}> ?a } UNION { ?x <${edgeLabel('acquaintedWith')}> ?y . ?x <${RDFS_LABEL}> ?b } }` },
      { label: 'a hop whose label is the leaf, with a constant object', text: `SELECT ?r ?l WHERE { ?r <${i.reviewFor}> <${sp.at('prod-3')}> . ?r <${i.title}> ?l }` },
      { label: 'a hop whose label is the parent, with a constant object', text: `SELECT ?r ?l WHERE { ?r <${edgeLabel('relatedTo')}> <${sp.at('prod-3')}> . ?r <${i.title}> ?l }` },
      { label: 'an anchored gate on the equivalent', text: `SELECT ?p WHERE { ?p <${i.productType}> <${i.types[0]}> . <${sp.at('person-4')}> <${edgeLabel('acquaintedWith')}> <${sp.at('person-11')}> }` },
      { label: 'a type pattern that entails beside a label that entails', text: `SELECT ?r ?p WHERE { ?r <${RDF_TYPE}> <${thing}> . ?r <${i.reviewFor}> ?p . ?r <${i.title}> ?t }` },
      { label: 'a type pattern and the label of its own hop', text: `SELECT ?x ?y WHERE { ?x <${RDF_TYPE}> <${person}> . ?x <${edgeLabel('contact')}> ?y . ?x <${RDFS_LABEL}> ?l }` },
      { label: 'the LUBM Q7 shape over the leaf label', text: `SELECT ?X ?Y WHERE { ?X <${RDF_TYPE}> <${cls('review')}> . ?Y <${RDF_TYPE}> <${cls('product')}> . ?X <${i.reviewFor}> ?Y . <${sp.at('rev-5')}> <${i.reviewFor}> ?Y }` },
    ].map(it => ({ ...it, via: 'engine', mustHaveRows: true }));
    const rows = await differential(items);
    assert.equal(rows, items.length, 'every case answers rows');
  });

  it('a label with more sub-labels than ENTAILED_PATTERNS_MAX is answered alike, its sub-labels\' rows included', async () => {
    assert.ok(Number.isInteger(CAP) && CAP >= 2, `the built entailing source exports its cap (${CAP})`);
    const items = [
      { label: 'the wide label: its own row and the rows of two of its sub-labels', text: `SELECT ?x ?y ?l WHERE { ?x <${edgeLabel('broad')}> ?y . ?x <${RDFS_LABEL}> ?l }`, rows: 3 },
      { label: 'the first sub-label of the wide label', text: `SELECT ?x ?y ?l WHERE { ?x <${edgeLabel('broad3')}> ?y . ?x <${RDFS_LABEL}> ?l }`, rows: 1 },
      { label: 'the last sub-label of the wide label', text: `SELECT ?x ?y ?l WHERE { ?x <${edgeLabel(`broad${WIDE - 1}`)}> ?y . ?x <${RDFS_LABEL}> ?l }`, rows: 1 },
    ].map(it => ({ ...it, via: 'engine', mustHaveRows: true }));
    await differential(items);
  });

  it('a query on labels outside every hierarchy is answered by the star path and alike', async () => {
    const t = bsbmTemplates(sp.iri).Q1;
    const rnd = seeded(SEED + 1);
    const items = Array.from({ length: DRAWS }, (_, n) => ({
      label: `Q1 draw ${n}`, via: 'star', text: t.text(bsbmDraw(rnd, facts, sp.iri.types)), order: { key: t.key, offset: t.offset, limit: t.limit },
    }));
    items.push({ label: 'a feature pattern with a range', via: 'star', mustHaveRows: true,
      text: `SELECT ?x ?f ?n WHERE { ?x <${sp.iri.feature}> ?f . ?x <${sp.iri.num1}> ?n . FILTER (?n > 100) }` });
    const rows = await differential(items);
    assert.ok(rows >= DRAWS / 8, `at least an eighth of the draws have rows (${rows})`);
  });
});
