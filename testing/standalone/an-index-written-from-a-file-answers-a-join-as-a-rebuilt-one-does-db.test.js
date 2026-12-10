/**
 * The index the benchmark writes from an N-Triples file answers a join through the SPARQL door as the index the server rebuilds from
 * records does (Q-961: the LUBM arm could not take the door as its reference, because over the written index every join answered no rows
 * while each pattern alone answered its rows).
 *
 * ## The rule
 *
 * The same statements, in two spaces: one a rebuild wrote from records (the schema names every class and property by address), one the
 * loader (`benchmarks/rdf/star-index.mjs`) wrote from the statements as N-Triples. Every question below, a single pattern or a join of two
 * or three, gets the same rows from both through the door, and rows at all (an empty answer from both would agree and prove nothing).
 *
 * ## Why the written index answered no rows
 *
 * The door plans a join from the quad source's count of each pattern (`quad-source.ts` `countQuads`), which asks the member's form which
 * stored statements the pattern can have (`quad-candidates.ts`): a predicate or a class the space's schema does not name has no
 * statements, the count is 0 and the engine skips the pattern, which empties the join. A rebuilt index holds only statements the member's
 * own records state, so its schema always names them; a file's statements state them without a record, so the loader names them in the
 * schema it gives the space.
 *
 * ## Seen red
 *
 * On d111c170d (the loader writes the index and leaves the schema as the space had it): the loaded space answers every join with no rows.
 *
 * On 80dcc2dd4 (the loader keys its state by the effective meta, `getSpaceMeta`, which since Q-769 holds the fixed definitions of an RDF
 * space, while the door, the follower and a rebuild key the form by the member's meta, `formMetaOf`): the door reads the loaded space as
 * another form, answers from its records (none), and every question, a single pattern too, gets no rows.
 *
 * On 91b9b324f (S15, the barrier passes on a commit time): the loader wrote `appliedPos: 0` and no `appliedTs`; the barrier reads an index whose state
 * names no applied time as lagging (`read.ts` `verdictNow`), so the door answered from the records, which are empty, and every question, a single
 * pattern too, got no rows. The loader now writes the cluster time it ends at.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-index-written-from-a-file-answers-a-join-as-a-rebuilt-one-does-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta, rowTexts } from './_sparql-doors.mjs';
import { landAll, followUntilReady, entityDoc } from './_triple-index-read.mjs';
import { rebuildModule } from './_triple-index-rebuild.mjs';
import { loadStarIndex } from '../../benchmarks/rdf/star-index.mjs';

const skip = await mongoSkipReason();
const REBUILT = 'fidx-rebuilt';
const LOADED = 'fidx-loaded';
const UB = 'http://example.org/univ#';
const SCHEMA = {
  entity: {
    student: { iri: `${UB}Student`, propertySchemas: { fullName: { type: 'string', iri: `${UB}name` }, mail: { type: 'string', iri: `${UB}email` } } },
    course: { iri: `${UB}Course`, propertySchemas: { title: { type: 'string', iri: `${UB}title` } } },
  },
};
const STUDENTS = 6;
const WITH_MAIL = 4;
const COURSES = 3;

/** The questions, each with the rows the fixture gives it (counted from the fixture's own shape, not from either space). */
const QUESTIONS = [
  ['one pattern', `SELECT ?s ?n WHERE { ?s <${UB}name> ?n }`, STUDENTS],
  ['a class and a property', `SELECT ?s ?n WHERE { ?s a <${UB}Student> . ?s <${UB}name> ?n }`, STUDENTS],
  ['two properties', `SELECT ?s ?n ?e WHERE { ?s <${UB}name> ?n . ?s <${UB}email> ?e }`, WITH_MAIL],
  ['a property and a constant', `SELECT ?s WHERE { ?s a <${UB}Student> . ?s <${UB}email> "s1@example.org" }`, 1],
  ['another class and its property', `SELECT ?c ?t WHERE { ?c a <${UB}Course> . ?c <${UB}title> ?t }`, COURSES],
  ['a class and two properties', `SELECT ?s ?n ?e WHERE { ?s a <${UB}Student> . ?s <${UB}name> ?n . ?s <${UB}email> ?e }`, WITH_MAIL],
];

/** A stored term key as N-Triples (the keys `triple-index/terms.ts` documents: `I<iri>`, `L` + JSON `[value, datatype, language]`). */
function ntermOf(key) {
  if (key[0] === 'I') return `<${key.slice(1)}>`;
  const [value, datatype, language] = JSON.parse(key.slice(1));
  const text = `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n').replaceAll('\r', '\\r')}"`;
  return language ? `${text}@${language}` : datatype ? `${text}^^<${datatype}>` : text;
}

let d, admin, dir;

describe('an index written from a file answers a join as a rebuilt one does', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'q961-fidx', spaces: [{ id: REBUILT, meta: rdfMeta(REBUILT, { typeSchemas: SCHEMA }) }, { id: LOADED, meta: rdfMeta(LOADED) }] });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: REBUILT }, { id: LOADED }]);
    admin = await d.mint('fidx-admin', {}, { admin: true });
    const docs = [];
    for (let i = 0; i < STUDENTS; i++) {
      docs.push(['entities', entityDoc(REBUILT, `s${i}`, `Student ${i}`, 'student', i < WITH_MAIL ? { fullName: `Student ${i}`, mail: `s${i}@example.org` } : { fullName: `Student ${i}` })]);
    }
    for (let i = 0; i < COURSES; i++) docs.push(['entities', entityDoc(REBUILT, `c${i}`, `Course ${i}`, 'course', { title: `Course ${i}` })]);
    await landAll(d, REBUILT, docs);
    assert.equal((await (await rebuildModule()).rebuildTripleIndex(REBUILT)).outcome, 'built');
    await followUntilReady(d, REBUILT);
    // The rebuilt index's statements, as an N-Triples file: the loader reads what the server wrote.
    const keys = new Map((await d.col(`${REBUILT}_rdf_terms`).find({ k: { $exists: true } }).toArray()).map(t => [t._id, t.v ?? t.k]));
    const lines = (await d.col(`${REBUILT}_rdf_quads`).find({}).toArray()).map(q => `${ntermOf(keys.get(q.s))} ${ntermOf(keys.get(q.p))} ${ntermOf(keys.get(q.o))} .`);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fidx-'));
    const file = path.join(dir, 'statements.nt');
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    const { load } = await loadStarIndex(d, LOADED, file);
    assert.equal(load.quads, lines.length, 'the loader wrote every statement of the file');
  });
  after(async () => {
    await d?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('the loaded index is of the form the door reads the space by', async () => {
    const { formMetaOf } = await import('../../server/dist/rdf/triple-index/follow.js');
    const { formKeyOf } = await import('../../server/dist/rdf/triple-index/store.js');
    const state = await d.col(`${LOADED}_rdf_state`).findOne({ _id: 'state' });
    const meta = formMetaOf(LOADED);
    assert.notEqual(meta, null, 'the loaded space has an RDF form');
    assert.equal(state?.formKey, formKeyOf(meta), 'the loader keys its state by the form the door, the follower and a rebuild key it by');
    assert.ok(state?.appliedTs && typeof state.appliedTs === 'object', 'the loader names the commit time its index holds the records of: the barrier reads an index with none as lagging, and the follower marks it stale (S15)');
  });

  for (const [what, query, rows] of QUESTIONS) {
    it(`${what}: the same rows from the loaded index and the rebuilt one`, async () => {
      const rebuilt = await d.sparqlPost(admin.key, REBUILT, query);
      assert.equal(rebuilt.status, 200, rebuilt.text);
      const want = rowTexts(rebuilt.body);
      assert.equal(want.length, rows, `the rebuilt index answers the fixture's ${rows} rows: ${want.join('; ')}`);
      const loaded = await d.sparqlPost(admin.key, LOADED, query);
      assert.equal(loaded.status, 200, loaded.text);
      assert.deepEqual(rowTexts(loaded.body), want, `${what}: the loaded index answers the rows the rebuilt one does`);
    });
  }
});
