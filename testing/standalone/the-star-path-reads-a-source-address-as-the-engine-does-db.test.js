/**
 * The star path reads a constant naming a record by its source address (Q-967) the way the existing engine reads it, through the real
 * SPARQL door with `sparql.starPath` `on` and `off` (Q-961: `server/src/rdf/sparql-answer.ts`).
 *
 * ## The rule
 *
 * A constant naming a record by the address its file gave it is that record's address before any plan is made: the door resolves it once
 * and plans the rewritten query for both paths. A star path that planned the query as written looked the file's address up in the index,
 * found no statement under it, and answered no row (or, for `!=`, every row) where the engine answered the record's.
 *
 * ## Seen red
 *
 * With the star path planning the algebra as written, the object-bound query and the `=` query answer no row with the path `on` where
 * `off` answers the records, and the `!=` query answers both products where `off` answers one.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-reads-a-source-address-as-the-engine-does-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, baseOf } from './_rdf-import-doors.mjs';
import { shopMeta, shopTurtle, entityNamed, recordAddress, select, valuesOf, buildIndex, P1, P2, F1 } from './_source-address-fixture.mjs';
import { RDFS_LABEL, RDF_TYPE } from './_star-evaluator.mjs';
import { setStarPath, untilSnapshotCurrent } from './_star-path.mjs';

const skip = await mongoSkipReason();
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';

describe('the star path answers a constant naming a record by its source address as the engine does', { skip, timeout: 300_000 }, () => {
  const S = 'q961srcaddr';
  let d, reader, at;
  const v = `${baseOf(S)}vocab/`;
  before(async () => {
    d = await openRdfImportDoors({ suite: 'q961_src_addr', spaces: [{ id: S, meta: shopMeta(S) }] });
    const writer = await d.mint('q961-src-addr-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
    reader = await d.mint('q961-src-addr-reader', { [S]: d.row({ knowledge: 'read', schema: 'read' }) });
    const r = await d.importRest(writer.key, S, shopTurtle(S));
    assert.equal(r.body?.status, 'completed', r.text.slice(0, 500));
    at = { p1: recordAddress(S, 'entity', (await entityNamed(d, S, 'Alpha'))._id), p2: recordAddress(S, 'entity', (await entityNamed(d, S, 'Beta'))._id) };
    await buildIndex(S);
  });
  after(async () => { await d?.close(); });

  const cases = () => [
    ['object bound to a feature\'s source address', `SELECT ?p ?l WHERE { ?p <${v}edge/hasFeature> <${F1}> . ?p <${RDFS}label> ?l }`, 'p', [at.p1, at.p2].sort()],
    ['FILTER (<P1> != ?p)', `SELECT ?p ?l WHERE { ?p <${v}edge/hasFeature> ?f . ?p <${RDFS}label> ?l . FILTER (<${P1}> != ?p) }`, 'p', [at.p2]],
    ['FILTER (?p = <P2>)', `SELECT ?p ?l WHERE { ?p <${v}edge/hasFeature> ?f . ?p <${RDFS}label> ?l . FILTER (?p = <${P2}>) }`, 'p', [at.p2]],
  ];

  it('each query answers the records the source graph names, with the star path on and off', async () => {
    const ask = () => select(d, reader.key, S, `SELECT ?s ?l ?t WHERE { ?s <${RDFS_LABEL}> ?l . ?s <${RDF_TYPE}> ?t }`);
    setStarPath(d, 'on');
    await untilSnapshotCurrent(d, S, ask);
    const on = [];
    for (const [, query] of cases()) on.push(await select(d, reader.key, S, query));
    setStarPath(d, 'off');
    const wrong = [];
    for (const [i, [name, query, variable, expected]] of cases().entries()) {
      const off = await select(d, reader.key, S, query);
      assert.equal(on[i].status, 200, `${name} (on): ${on[i].text.slice(0, 300)}`);
      assert.equal(off.status, 200, `${name} (off): ${off.text.slice(0, 300)}`);
      const [gotOn, gotOff] = [valuesOf(on[i], variable), valuesOf(off, variable)];
      if (JSON.stringify(gotOff) !== JSON.stringify(expected)) wrong.push(`${name}: off answered ${JSON.stringify(gotOff)}, expected ${JSON.stringify(expected)}`);
      if (JSON.stringify(gotOn) !== JSON.stringify(gotOff)) wrong.push(`${name}: on answered ${JSON.stringify(gotOn)}, off ${JSON.stringify(gotOff)}`);
    }
    assert.deepEqual(wrong, [], wrong.join('\n'));
  });
});
