/**
 * The star evaluator answers from memory alone once warm, reads a literal's language and datatype from its snapshot, builds each filter
 * once, holds its dictionary to the memory limit, and merges two stored forms of one term under DISTINCT as Comunica does (Q-961, slice
 * S4b; `server/src/rdf/star/`).
 *
 * ## The rules
 *
 * 1. **No round trip.** A warm star query (its rank column built, its filters compiled) sends no command to the database: its constants,
 *    its filter terms and the names of its rows come from the snapshot's own dictionary. Commands are counted by the driver's monitor.
 * 2. **Language and datatype from the literal table.** `langMatches(lang(?x), ...)`, `lang(?x)`, `datatype(?x)` and numeric comparisons
 *    decode no term: the answer equals Comunica's, and the evaluator's `filterDecoded` stays 0.
 * 3. **One build per filter.** A kept filter is compiled once per (filter text, plan shape): the same query run again asks Comunica for no
 *    new evaluator; the cache holds at most `FILTERS_KEPT` filters, so the least recently used one is built again after that many others.
 * 4. **The dictionary is counted.** A snapshot's bytes include its dictionary, and a load whose dictionary passes the per-space limit is
 *    refused.
 * 5. **One term, two stored forms.** A plain string and the same string typed `xsd:string` are stored under two ids; DISTINCT answers
 *    them as one row, as Comunica does.
 * 6. **Numbers without Comunica.** A kept filter over integers and decimals alone (arithmetic, comparisons, `&&`, `||`, `!`, an unbound
 *    variable, a division by zero) is evaluated by the evaluator itself, with SPARQL's error rules, and answers as Comunica does.
 *
 * ## Seen red
 *
 * On f029564c5 (S4), the space seeded and indexed: rule 1 counts the dictionary's finds, rule 2 counts the decoded texts and numbers,
 * rule 3 counts a new evaluator per run and finds no `FILTERS_KEPT`, rule 4 finds the bytes below the dictionary's and the load admitted,
 * rule 5 answers the two forms as two rows. The first failing line of each is kept in the S4b return.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-evaluator-answers-from-memory-and-builds-each-filter-once-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, snapshotOf, comunica, evaluated, evaluatorModule, sameAnswer, unsliced } from './_star-evaluator.mjs';

const skip = await mongoSkipReason();
const S = 'q961-eval-memory';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
/** Long keys added to the dictionary for rule 4: each over the inline limit, so stored by its hash with the key beside it. */
const BULK_TERMS = 2_000;
const BULK_TERM_CHARS = 2_000;
let sp, snap, iri, twin;

/** The server driver's operations that reach the database (each at least one round trip). */
const OPERATIONS = ['find', 'findOne', 'aggregate', 'countDocuments', 'estimatedDocumentCount', 'distinct', 'findOneAndUpdate', 'insertOne',
  'insertMany', 'updateOne', 'updateMany', 'deleteOne', 'deleteMany', 'bulkWrite'];

/**
 * The database operations the server's driver is asked for while `fn` runs. A command monitor switched on after the client connected
 * sees nothing (its pooled connections were made without it), so the driver's own operations are counted where they are called.
 */
async function commandsDuring(fn) {
  const { createRequire } = await import('node:module');
  const { Collection, Db } = createRequire(new URL('../../server/package.json', import.meta.url))('mongodb');
  const seen = [];
  const restore = [];
  const patch = (proto, name) => {
    const real = proto[name];
    proto[name] = function (...args) { seen.push(`${name} ${this.collectionName ?? this.databaseName}`); return real.apply(this, args); };
    restore.push(() => { proto[name] = real; });
  };
  for (const m of OPERATIONS) patch(Collection.prototype, m);
  patch(Db.prototype, 'command');
  try { await fn(); } finally { for (const r of restore) r(); }
  return seen;
}

/** Count the Comunica evaluators the star evaluator asks for while `fn` runs. */
async function buildsDuring(fn) {
  const { starExpressions } = await import('../../server/dist/rdf/star/expressions.js');
  const ex = await starExpressions();
  const real = ex.test;
  let builds = 0;
  ex.test = (expression) => { builds++; return real.call(ex, expression); };
  try { await fn(); } finally { ex.test = real; }
  return builds;
}

describe('the star evaluator answers from memory and builds each filter once', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-eval-memory', S);
    iri = sp.iri;
    // Rule 5: prod-1 gets prod-0's label a second time, stored in its xsd:string form under its own id.
    const terms = sp.d.col(`${S}_rdf_terms`);
    const quads = sp.d.col(`${S}_rdf_quads`);
    const labelP = (await terms.findOne({ k: `I${iri.label}` }))._id;
    const subjectOf = async (id) => (await terms.findOne({ k: `I${sp.at(id)}` }))._id;
    const p0 = await subjectOf('prod-0');
    const p1 = await subjectOf('prod-1');
    const plain = await quads.findOne({ s: p0, p: labelP });
    const [text, dt] = JSON.parse(sp.keyOf(plain.o).slice(1));
    assert.equal(dt, '', 'prod-0\'s label is stored in its plain form');
    twin = text;
    const counter = await terms.findOne({ _id: -1 });
    const id = counter.top + 1;
    await terms.insertOne({ _id: id, k: `L${JSON.stringify([text, `${XSD}string`, ''])}` });
    await terms.updateOne({ _id: -1 }, { $set: { top: id } });
    const store = await import('../../server/dist/rdf/triple-index/store.js');
    const { createRequire } = await import('node:module');
    const { Binary } = createRequire(new URL('../../server/package.json', import.meta.url))('mongodb');
    await quads.insertOne({ _id: new Binary(store.packStatement(p1, labelP, id)), s: p1, p: labelP, o: id, nK: 1, nF: 0 });
    snap = await snapshotOf(S);
  });
  after(async () => { await sp?.d.close(); });

  const queries = () => ({
    rank: `SELECT ?product ?label WHERE { ?product <${iri.label}> ?label . ?product <${iri.productType}> <${iri.types[1]}> . ?product <${iri.num1}> ?n .
      FILTER (?n > 50) } ORDER BY ?label LIMIT 5`,
    q8: `SELECT ?title ?text ?day ?reviewer ?name ?r1 WHERE { ?review <${iri.title}> ?title . ?review <${iri.text}> ?text .
      FILTER langMatches(lang(?text), "EN") ?review <${iri.reviewDay}> ?day . ?review <${iri.reviewer}> ?reviewer . ?reviewer <${iri.label}> ?name .
      OPTIONAL { ?review <${iri.rating1}> ?r1 } } ORDER BY DESC(?day) LIMIT 20`,
    optional: `SELECT ?product ?label WHERE { ?product <${iri.label}> ?label . ?product <${iri.productType}> <${iri.types[0]}> .
      OPTIONAL { ?product <${iri.num3}> ?n3 } FILTER (!bound(?n3)) }`,
  });

  it('a warm star query sends no command to the database', async () => {
    // The counter sees what the server's driver sends: a find through the server's own door is counted (an empty count means none).
    const { col } = await import('../../server/dist/db/mongo.js');
    const control = await commandsDuring(() => col(`${S}_rdf_terms`).findOne({ _id: -1 }));
    assert.ok(control.includes(`findOne ${S}_rdf_terms`), `the counter sees a find the server sends (${control.join(', ')})`);
    for (const [name, text] of Object.entries(queries())) {
      await evaluated(snap, text);
      let answer;
      const sent = await commandsDuring(async () => { answer = await evaluated(snap, text); });
      assert.ok(answer.rows.length > 0, `${name}: the query has rows`);
      assert.deepEqual(sent, [], `${name}: a warm query made ${sent.length} database round trips (${sent.join(', ')})`);
    }
  });

  it('langMatches, lang, datatype and numeric comparisons are answered from the literal table, with no decode', async () => {
    const cases = [
      `SELECT ?review ?text WHERE { ?review <${iri.text}> ?text . FILTER langMatches(lang(?text), "EN") }`,
      `SELECT ?review ?text WHERE { ?review <${iri.text}> ?text . FILTER (lang(?text) = "de") }`,
      `SELECT ?review ?text WHERE { ?review <${iri.text}> ?text . FILTER (lang(?text) = "") }`,
      `SELECT ?review ?text WHERE { ?review <${iri.text}> ?text . FILTER (datatype(?text) = <${RDF_NS}langString>) }`,
      `SELECT ?p ?n WHERE { ?p <${iri.num1}> ?n . FILTER (?n >= 100 && datatype(?n) != <${XSD}string>) }`,
    ];
    for (const text of cases) {
      const ours = await evaluated(snap, text);
      const theirs = await comunica(sp.d, sp.readKey, S, text);
      sameAnswer(ours, theirs, text);
      assert.ok(theirs.rows.length > 0, `the query has rows: ${text}`);
      assert.equal(ours.stats.filterDecoded, 0, `the filter decoded ${ours.stats.filterDecoded} terms: ${text}`);
    }
  });

  it('a filter is compiled once per filter text and plan shape', async () => {
    const { q8, optional } = queries();
    for (const text of [q8, optional]) {
      await evaluated(snap, text);
      const again = await buildsDuring(() => evaluated(snap, text));
      assert.equal(again, 0, `the same query asked Comunica for ${again} new evaluators: ${text.slice(0, 80)}`);
    }
    // The same filter text in another plan shape (its variable at another slot) is compiled for that shape, once.
    const shaped = `SELECT ?label ?product WHERE { ?product <${iri.productType}> <${iri.types[0]}> . ?product <${iri.label}> ?label .
      OPTIONAL { ?product <${iri.num3}> ?n3 } FILTER (!bound(?n3)) }`;
    const first = await buildsDuring(() => evaluated(snap, shaped));
    const second = await buildsDuring(() => evaluated(snap, shaped));
    assert.equal(second, 0, `the reshaped query is compiled once, not again (${first}, then ${second})`);
  });

  it('the compiled filters are a bounded cache: the least recently used is built again after FILTERS_KEPT others', async () => {
    const { FILTERS_KEPT } = await evaluatorModule();
    assert.ok(Number.isSafeInteger(FILTERS_KEPT) && FILTERS_KEPT > 0, `the evaluator states the most filters it keeps (${FILTERS_KEPT})`);
    const text = (i) => `SELECT ?product WHERE { ?product <${iri.label}> ?label . FILTER (STRLEN(?label) > ${i}) }`;
    await evaluated(snap, text(0));
    assert.equal(await buildsDuring(() => evaluated(snap, text(0))), 0, 'a kept filter is not built again');
    for (let i = 1; i <= FILTERS_KEPT; i++) await evaluated(snap, text(i));
    assert.equal(await buildsDuring(() => evaluated(snap, text(FILTERS_KEPT))), 0, 'the most recent filter is still kept');
    assert.equal(await buildsDuring(() => evaluated(snap, text(0))), 1, 'the least recently used filter was dropped and is built again');
  });

  it('a filter over integers and decimals alone is evaluated without Comunica, and answers as Comunica does', async () => {
    const two = `?p <${iri.num1}> ?a . ?p <${iri.num2}> ?b .`;
    const opt = `?p <${iri.num1}> ?a . OPTIONAL { ?p <${iri.num3}> ?c }`;
    const cases = [
      `SELECT ?p ?a ?b WHERE { ${two} FILTER (?b < (?a + 120) && ?b > (?a - 120)) }`,
      `SELECT ?p ?a ?b WHERE { ${two} FILTER (?a / (?b - ?b) > 1 || ?a > 400) }`,
      `SELECT ?p ?a ?c WHERE { ${opt} FILTER (?c > 100 || ?a > 450) }`,
      `SELECT ?p ?a ?c WHERE { ${opt} FILTER (!(?c * 2 >= ?a)) }`,
      `SELECT ?p ?a WHERE { ?p <${iri.num1}> ?a . FILTER (?a = 250.0 || ?a * 1.5 = 300 || ?a / 4 = 12.25) }`,
      `SELECT ?p ?a ?b WHERE { ${two} FILTER (?a != ?b && ?a - ?b <= 30 && ?b - ?a <= 30) }`,
    ];
    let rows = 0;
    for (const text of cases) {
      let ours;
      const builds = await buildsDuring(async () => { ours = await evaluated(snap, text); });
      sameAnswer(ours, await comunica(sp.d, sp.readKey, S, text), text);
      rows += ours.rows.length;
      assert.equal(builds, 0, `the filter asked Comunica for ${builds} evaluators: ${text}`);
    }
    assert.ok(rows > 0, 'the filters pass some rows');
  });

  it('DISTINCT answers a plain string and its xsd:string form as one term, as Comunica does', async () => {
    const plain = `SELECT ?label WHERE { ?product <${iri.label}> ?label . ?product <${iri.num1}> ?n }`;
    const distinct = `SELECT DISTINCT ?label WHERE { ?product <${iri.label}> ?label . ?product <${iri.num1}> ?n }`;
    const ordered = `SELECT DISTINCT ?label WHERE { ?product <${iri.label}> ?label . ?product <${iri.num1}> ?n } ORDER BY ?label LIMIT 40`;
    const theirsPlain = await comunica(sp.d, sp.readKey, S, plain);
    assert.ok(theirsPlain.rows.filter(r => r[0] === `L:${twin}`).length >= 2, 'the label is stated in both forms');
    sameAnswer(await evaluated(snap, plain), theirsPlain, 'the bag');
    sameAnswer(await evaluated(snap, distinct), await comunica(sp.d, sp.readKey, S, distinct), 'DISTINCT');
    sameAnswer(await evaluated(snap, ordered), await comunica(sp.d, sp.readKey, S, ordered), 'DISTINCT ORDER BY', { key: 0, offset: 0, limit: 40 },
      await comunica(sp.d, sp.readKey, S, unsliced(ordered)));
  });

  it('a snapshot\'s bytes include its dictionary, and a load whose dictionary passes the per-space limit is refused', async () => {
    const terms = sp.d.col(`${S}_rdf_terms`);
    const counter = await terms.findOne({ _id: -1 });
    const { storedKeyOf } = await import('../../server/dist/rdf/triple-index/terms.js');
    const rows = [];
    for (let i = 1; i <= BULK_TERMS; i++) {
      const key = `L${JSON.stringify([`${String(i).padStart(6, '0')} ${'x'.repeat(BULK_TERM_CHARS)}`, '', ''])}`;
      rows.push({ _id: counter.top + i, k: storedKeyOf(key), v: key });
    }
    await terms.insertMany(rows);
    await terms.updateOne({ _id: -1 }, { $set: { top: counter.top + BULK_TERMS } });
    let dictionaryBytes = 0;
    for await (const t of terms.find({ _id: { $gte: 0 } })) dictionaryBytes += Buffer.byteLength(t.v ?? t.k);

    const { SnapshotCache, SnapshotRefused } = await import('../../server/dist/rdf/star/limits.js');
    const roomy = await new SnapshotCache(() => ({ spaceBytes: 256 * 1024 * 1024, totalBytes: 1024 * 1024 * 1024 })).load(S);
    assert.ok(roomy.bytes >= dictionaryBytes, `the snapshot counts ${roomy.bytes} bytes, below its dictionary's ${dictionaryBytes}`);

    const tight = new SnapshotCache(() => ({ spaceBytes: dictionaryBytes, totalBytes: 1024 * 1024 * 1024 }));
    let refusal = null;
    try { await tight.load(S); } catch (err) { refusal = err; }
    assert.ok(refusal instanceof SnapshotRefused, `a load whose dictionary (${dictionaryBytes} bytes) passes the limit is refused, not ${refusal === null ? 'admitted' : refusal}`);
    assert.ok(tight.residentBytes() === 0, 'nothing of the refused load is held');
  });
});
