/**
 * After writes that bring new subjects and new terms, every case of the door spec answers alike from the star path's snapshot and its
 * overlay (Q-961, slice S13b2; the cases are `_star-door.mjs`'s, the rule is in
 * `the-star-path-never-changes-an-answer-through-the-door-db.test.js`, which held this case until CI's 30-minute job limit cut the shard
 * that ran its 978 s whole).
 *
 * The one case loads the snapshot, writes a new entity of a new product type with a label in a new language tag and a number no term held,
 * and a new entity stating a base plain label on the textual side and its `xsd:string` twin (a new term) on the label side; asks the tail
 * cases (the new number at both ends of a FILTER range, the new tag, the new type, the new twin joined, anchored, as a constant and under
 * DISTINCT; a tail term's bytes in JSON, CSV and TSV), then every case again from the snapshot and its overlay. On 25e570e03 it fails at
 * `after the writes the star path answers from the snapshot loaded before them`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-alike-after-writes-of-new-terms-db.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { skip, S, sp, ask, current, differential, openDoorSpace, defineCases, rerunCases, setOverlay, XSD_STRING } from './_star-door.mjs';
import { RDFS_LABEL } from './_star-evaluator.mjs';
import { setStarPath, answeredByStar, untilSnapshotCurrent, starEngine, recordStatements, applyRecords } from './_star-path.mjs';

describe('the star path answers alike after writes that bring new subjects and new terms', { skip }, () => {
  openDoorSpace('q961-door-terms');
  defineCases();

  it('S13b2: after writes that bring new subjects and new terms, every case answers alike from the snapshot and its overlay', async () => {
    const i = sp.iri;
    const LABEL = `I${RDFS_LABEL}`;
    const objectOf = async (id, predicate) => (await recordStatements(sp.d, S, 'entity', id)).find(st => st[1] === `I${predicate}`)?.[2]
      ?? assert.fail(`${id} states ${predicate}`);
    const literal = (value, datatype = '', language = '') => `L${JSON.stringify([value, datatype, language])}`;
    const subjectOf = (id) => sp.at('prod-0').replace(/prod-0$/, id);
    setStarPath(sp.d, 'on');
    const base = await untilSnapshotCurrent(sp.d, S, ask);
    const { keyOf, idOf } = await (await import('./_star-path.mjs')).termKeys(sp.d, S);

    // A plain label the base holds with no xsd:string twin, and a number the base's num1 statements are typed with.
    const plain = await objectOf('prod-20', RDFS_LABEL);
    const [text, plainType] = JSON.parse(plain.slice(1));
    assert.equal(plainType, '', `prod-20's label is a plain literal: ${plain}`);
    assert.equal(idOf.has(literal(text, XSD_STRING)), false, 'the base holds no xsd:string form of it');
    const numberType = JSON.parse((await objectOf('prod-0', i.num1)).slice(1))[1];
    const NEW_NUMBER = 7_654_321;
    const number = literal(String(NEW_NUMBER), numberType);
    const tagged = literal('q961 s13b2 prodotto nuovo', '', 'it-ch');
    // A new product type, stated with the space's own productType predicate. (An rdf:type of a class no record kind names is no write a
    // record can make, and the existing engine answered none for it: the spec states only what a record could state.)
    const gadgetClass = sp.at('ptype-0').replace(/ptype-0$/, 'q961-s13b2-gadget-type');
    const gadget = subjectOf('q961-s13b2-gadget');
    const twin = subjectOf('q961-s13b2-twin');
    for (const key of [number, tagged, `I${gadgetClass}`, `I${gadget}`, `I${twin}`]) assert.equal(idOf.has(key), false, `the base holds no term ${key}`);
    const languages = new Set([...keyOf.values()].filter(k => k.startsWith('L')).map(k => JSON.parse(k.slice(1))[2]));
    assert.equal(languages.has('it-ch'), false, 'the base holds no literal tagged it-ch');

    // The writes, each one apply: a new entity of a new type (new subject, new terms) with a label in a new language tag and a new number;
    // a new entity stating the base's plain label on the textual side and its xsd:string twin (a new term) on the label side.
    await applyRecords(sp.d, S, [{ kind: 'entity', id: 'q961-s13b2-gadget', statements: [
      [`I${gadget}`, `I${i.productType}`, `I${gadgetClass}`], [`I${gadget}`, LABEL, tagged], [`I${gadget}`, `I${i.num1}`, number]] }]);
    await applyRecords(sp.d, S, [{ kind: 'entity', id: 'q961-s13b2-twin', statements: [
      [`I${twin}`, `I${i.textual1}`, plain], [`I${twin}`, LABEL, literal(text, XSD_STRING)], [`I${twin}`, `I${i.num1}`, literal(String(NEW_NUMBER - 1), numberType)]] }]);

    const first = await sp.d.sparqlPost(sp.readKey, S, `SELECT ?p ?v WHERE { ?p <${i.num1}> ?v }`);
    assert.ok(answeredByStar(first), `after the writes the star path answers from the snapshot loaded before them: ${first.headers['server-timing']}`);
    setOverlay({ base });
    try {
      // The tails (design e11): a new number at both ends of a FILTER's range, a new language tag, a new class, a new twin joined under one
      // variable as the base's twins are.
      const res = await differential([
        { label: 'a new number, the low end', text: `SELECT ?p ?v WHERE { ?p <${i.num1}> ?v . FILTER (?v >= ${NEW_NUMBER}) }` },
        { label: 'a new number, the high end', text: `SELECT ?p ?v WHERE { ?p <${i.num1}> ?v . FILTER (?v <= ${NEW_NUMBER} && ?v > ${NEW_NUMBER - 2}) }` },
        { label: 'a new number, equal', text: `SELECT ?p WHERE { ?p <${i.num1}> ?v . FILTER (?v = ${NEW_NUMBER}) }` },
        { label: 'a new number, ordered', text: `SELECT ?p ?v WHERE { ?p <${i.num1}> ?v } ORDER BY DESC(?v) LIMIT 3`, order: { key: 1, offset: 0, limit: 3 } },
        { label: 'a new language tag', text: `SELECT ?s ?l WHERE { ?s <${RDFS_LABEL}> ?l . FILTER langMatches(lang(?l), "it") }` },
        { label: 'a new type', text: `SELECT ?s ?l WHERE { ?s <${i.productType}> <${gadgetClass}> . ?s <${RDFS_LABEL}> ?l }` },
        { label: 'a new twin joined', text: `SELECT ?s ?v WHERE { ?s <${i.textual1}> ?v . ?s <${RDFS_LABEL}> ?v }` },
        { label: 'a new twin, anchored', text: `SELECT ?s WHERE { <${twin}> <${RDFS_LABEL}> ?v . ?s <${i.textual1}> ?v }` },
        { label: 'a new twin, a constant', text: `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "${text}" }` },
        { label: 'a new twin, DISTINCT', text: `SELECT DISTINCT ?v WHERE { ?s <${RDFS_LABEL}> ?v . ?s <${i.textual1}> ?w }` },
      ]);
      assert.ok(res.rows >= 8, `the tail cases answer rows (${res.rows})`);
      const joined = res.on[6].body.results.bindings.map(b => b.s.value);
      assert.ok(joined.includes(twin), 'the new twin joins under one variable');

      // The byte writer: a tail term's bytes as the decoded route writes them, in JSON, CSV and TSV.
      const { sparqlStarIdCounts } = await import('../../server/dist/rdf/sparql-answer.js');
      const tail = `SELECT ?s ?l ?n ?t WHERE { ?s <${i.num1}> ?n . ?s <${RDFS_LABEL}> ?l . OPTIONAL { ?s <${i.productType}> ?t } FILTER (?n > ${NEW_NUMBER - 2}) }`;
      for (const accept of ['application/sparql-results+json', 'text/csv', 'text/tab-separated-values']) {
        setStarPath(sp.d, 'on');
        await current();
        const before = sparqlStarIdCounts().bytes;
        const counted = (await starEngine()).starOverlayAnswers();
        const on = await sp.d.sparqlPost(sp.readKey, S, tail, { headers: { Accept: accept } });
        assert.ok(answeredByStar(on), `${accept}: the star path answers: ${on.headers['server-timing']}`);
        assert.equal((await starEngine()).starOverlayAnswers() - counted, 1, `${accept}: answered from the snapshot and its overlay`);
        assert.ok(sparqlStarIdCounts().bytes - before >= 1, `${accept}: the body was written as bytes from term ids`);
        setStarPath(sp.d, 'off');
        const off = await sp.d.sparqlPost(sp.readKey, S, tail, { headers: { Accept: accept } });
        assert.equal(on.status, 200, `${accept}: answered (${on.status})`);
        assert.equal(on.headers['content-type'], off.headers['content-type'], `${accept}: the Content-Type`);
        // A JSON binding's keys in one order: a binding is an object, whose key order the two paths need not share.
        const binding = (b) => JSON.stringify(Object.keys(b).sort().map(k => [k, b[k]]));
        const lines = (r) => (accept.includes('json') ? JSON.stringify(r.body.results.bindings.map(binding).sort()) : r.text.split(/\r?\n/).sort().join('\n'));
        assert.equal(lines(on), lines(off), `${accept}: the tail terms' bytes as the decoded route writes them`);
        assert.ok(on.text.includes('prodotto nuovo') && on.text.includes(String(NEW_NUMBER)), `${accept}: the answer holds the tail terms`);
      }

      await rerunCases(base, 'after the S13b2 writes');
    } finally { setOverlay(null); }
    const { heldStarSnapshot } = await starEngine();
    assert.equal(heldStarSnapshot(S) === base, true, 'no load ran while the cases were answered again');
  });
});
