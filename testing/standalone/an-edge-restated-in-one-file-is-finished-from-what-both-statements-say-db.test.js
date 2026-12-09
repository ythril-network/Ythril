/**
 * One relationship a file states twice is finished from what BOTH statements say: its schema stamp, its converted quantities and its source
 * addresses are those of the edge as written, not of the first statement alone (bundle-277, round-3 finding R3-F3 = D2; `rdf/import-unchanged.ts`
 * `foldRestatement`).
 *
 * ## The rule
 *
 * An edge is its triplet, so a plain `<a> knows <b>` and, from the other end of the symmetric label, a reifier of `<b> knows <a>` that states `since 2030` are one edge, written once. The
 * insert's stamp (`schemaFingerprint`: "conforms as stored") and `_converted` (the quantities in the usual unit) are computed from the fields
 * the edge is written with, so they are those of the merged edge:
 *
 * - a `since` the schema bounds at 2020, stated by the second statement only, leaves the edge UNSTAMPED in a warn space (it violates the schema);
 * - a quantity stated by the second statement only has its converted value;
 * - a source address the second statement carries (its reifier's foreign address) is kept.
 *
 * Which statement is planned first depends on where the reifier's address sorts against the entity's (the spool's order of one kind), which
 * the test chooses: the reifiers of the even pairs sort before the entities (under the base's `edge/`), those of the odd pairs after (a foreign
 * address). Every pair must hold either way.
 *
 * ## Seen red
 *
 * Expected on 93a6aafec: each odd pair is stored stamped (`schemaFingerprint` present) with `since` 2030 over the maximum, a quantity stated by
 * the reifier alone has no `_converted`, and the reifier's address is not among the edge's `sourceAddresses`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-edge-restated-in-one-file-is-finished-from-what-both-statements-say-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, rdfMeta, baseOf } from './_rdf-import-doors.mjs';
import { recordAddress } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const SRC = 'restate-src';
const T = { bound: 'restate-bound', unit: 'restate-unit', addr: 'restate-addr', both: 'restate-both', step: 'restate-step' };
const SCHEMA = 'http://schema.org/';
const PAIRS = 12;
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const DECIMAL = 'http://www.w3.org/2001/XMLSchema#decimal';
const UCUM = 'https://w3id.org/cdt/ucum';
const meta = (id) => rdfMeta(id, {
  validationMode: 'warn',
  typeSchemas: {
    entity: { Person: {} },
    edge: { knows: { symmetric: true, propertySchemas: { since: { type: 'number', maximum: 2020 }, dist: { type: 'number', carries: { kind: 'quantity', unit: 'm' } } } } },
  },
});
const src = (id) => recordAddress(SRC, 'entity', id);
const vocab = (id) => `${baseOf(SRC)}vocab/${id}`;
const person = (id, name) => `<${src(id)}> a <${vocab('entity/Person')}> ; <${RDFS_LABEL}> "${name}" .`;
/** The plain `a knows b` and, from the other end of the symmetric label, a reifier of `b knows a` (it annotates only a triple the file asserts) stating `details`. */
const restated = (reifier, a, b, details) =>
  `<${src(a)}> <${vocab('edge/knows')}> <${src(b)}> .\n<${src(b)}> <${vocab('edge/knows')}> <${src(a)}> .\n<${reifier}> a <${vocab('edge/knows')}> ; <${RDF}reifies> <<( <${src(b)}> <${vocab('edge/knows')}> <${src(a)}> )>> ; ${details} .`;
const reifierOf = (prefix, i) => (i % 2 === 0 ? `${baseOf(SRC)}edge/${prefix}${i}` : `https://zz.example.org/reifiers/${prefix}${i}`);
/** The pair an edge belongs to, from the name of either end (`Ada3`, `Bea3`). */
const indexOf = (who) => Number(who.replace(/\D/g, ''));
const pairs = Array.from({ length: PAIRS }, (_, i) => i);

let d, writer;
const fmt = (r) => `${r.status} ${r.body?.code ?? ''} ${JSON.stringify(r.body?.report?.reasons ?? r.body?.reasons ?? []).slice(0, 1500)} ${(r.text ?? '').slice(0, 300)}`;
const importDone = async (space, lines) => {
  const r = await d.importRest(writer.key, space, lines.join('\n'), { format: 'turtle', params: { sourceBase: baseOf(SRC) } });
  assert.equal(r.status, 200, fmt(r));
  assert.equal(r.body?.status, 'completed', fmt(r));
};
const edgesOf = async (space) => {
  const names = new Map((await d.records(space, 'entities')).map(e => [e._id, e.name]));
  return (await d.records(space, 'edges')).map(e => ({ who: names.get(e.from), edge: e }));
};

describe('one relationship a file states twice is finished from what both statements say (real routes, real MongoDB)', { skip, timeout: 240_000 }, () => {
  before(async () => {
    d = await openRdfImportDoors({ suite: 'b277_restate', spaces: [SRC, ...Object.values(T)].map(id => ({ id, meta: meta(id) })) });
    writer = await d.mint('restate-writer', Object.fromEntries([SRC, ...Object.values(T)].map(s => [s, d.row({ knowledge: 'write', schema: 'read' })])));
  });
  after(async () => { await d?.close(); });

  it('a value the second statement states over the schema maximum leaves the edge unstamped, in either planned order', async () => {
    const lines = pairs.flatMap(i => [
      person(`a${i}`, `Ada${i}`), person(`b${i}`, `Bea${i}`),
      restated(reifierOf('s', i), `a${i}`, `b${i}`, `<${vocab('edge/knows#since')}> "2030"^^<${DECIMAL}>`),
    ]);
    await importDone(T.bound, lines);
    const edges = await edgesOf(T.bound);
    assert.equal(edges.length, PAIRS, `${PAIRS} relationships, ${edges.length} edges`);
    const wrong = edges.filter(({ edge }) => edge.properties?.since !== 2030);
    assert.deepEqual(wrong.map(w => w.who), [], 'the second statement\'s since was not kept');
    const stamped = edges.filter(({ edge }) => edge.schemaFingerprint !== undefined);
    assert.deepEqual(stamped.map(s => s.who).sort(), [], `edges stored stamped as conforming though since 2030 is over the maximum 2020: ${JSON.stringify(stamped.map(s => s.who))}`);
  });

  it('a quantity only the second statement states has its converted value, in either planned order', async () => {
    const lines = pairs.flatMap(i => [
      person(`a${i}`, `Ada${i}`), person(`b${i}`, `Bea${i}`),
      restated(reifierOf('u', i), `a${i}`, `b${i}`, `<${vocab('edge/knows#dist')}> "2 km"^^<${UCUM}>, "2000"^^<${DECIMAL}>`),
    ]);
    await importDone(T.unit, lines);
    const edges = await edgesOf(T.unit);
    assert.equal(edges.length, PAIRS, `${PAIRS} relationships, ${edges.length} edges`);
    const wrong = edges.filter(({ edge }) => edge._converted?.dist !== 2000);
    assert.deepEqual(wrong.map(w => `${w.who}: ${JSON.stringify(w.edge._converted)}`), [], 'edges without the converted value of the second statement\'s quantity');
  });

  it('a source address the second statement carries is kept, in either planned order', async () => {
    const lines = pairs.flatMap(i => [
      person(`a${i}`, `Ada${i}`), person(`b${i}`, `Bea${i}`),
      restated(reifierOf('x', i), `a${i}`, `b${i}`, `<${vocab('edge/knows#since')}> "2001"^^<${DECIMAL}>`),
    ]);
    await importDone(T.addr, lines);
    const edges = await edgesOf(T.addr);
    assert.equal(edges.length, PAIRS);
    // The reifiers of the odd pairs are foreign addresses: a record of this space is known by them.
    const odd = edges.filter(({ who }) => indexOf(who) % 2 === 1);
    assert.equal(odd.length, PAIRS / 2);
    const lost = odd.filter(({ who, edge }) => !(edge.sourceAddresses ?? []).includes(`https://zz.example.org/reifiers/x${indexOf(who)}`));
    assert.deepEqual(lost.map(l => `${l.who}: ${JSON.stringify(l.edge.sourceAddresses)}`), [], 'edges that lost the reifier\'s address');
  });

  // G3-2: both statements state tags and properties. The edge keeps both statements' tags and properties, as the same import gives for a converge
  // onto a stored edge (tags joined, properties merged by key): the second import of this case converges onto the edge the first stored.
  it('both statements stating tags and properties give the tags joined and the properties merged, as a converge onto the stored edge gives', async () => {
    const details = (i, side) => (side === 1
      ? `<${vocab('edge/knows#since')}> "1999"^^<${DECIMAL}> ; <${SCHEMA}keywords> "first${i}"`
      : `<${vocab('edge/knows#dist')}> "2 km"^^<${UCUM}>, "2000"^^<${DECIMAL}> ; <${SCHEMA}keywords> "second${i}"`);
    // `at(name)`: the address a person is stated by: the file's own for the one file, the stored record's address once the first import stored it.
    const reifier = (r, s, o, rest, at) => `<${r}> a <${vocab('edge/knows')}> ; <${RDF}reifies> <<( <${at(s)}> <${vocab('edge/knows')}> <${at(o)}> )>> ; ${rest} .`;
    const people = (i) => [person(`a${i}`, `Ada${i}`), person(`b${i}`, `Bea${i}`)];
    const plain = (i, at) => [`<${at(`a${i}`)}> <${vocab('edge/knows')}> <${at(`b${i}`)}> .`, `<${at(`b${i}`)}> <${vocab('edge/knows')}> <${at(`a${i}`)}> .`];
    const first = (i, at) => reifier(reifierOf('p', i), `a${i}`, `b${i}`, details(i, 1), at);
    const second = (i, at) => reifier(`https://zz.example.org/reifiers/q${i}`, `b${i}`, `a${i}`, details(i, 2), at);
    const own = (id) => src(id);
    await importDone(T.both, pairs.flatMap(i => [...people(i), ...plain(i, own), first(i, own), second(i, own)]));
    await importDone(T.step, pairs.flatMap(i => [...people(i), ...plain(i, own), first(i, own)]));
    const ids = new Map((await d.records(T.step, 'entities')).map(e => [e.name, e._id]));
    const stored = (name) => recordAddress(T.step, 'entity', ids.get(name.replace(/^a/, 'Ada').replace(/^b/, 'Bea')));
    await importDone(T.step, pairs.flatMap(i => [...plain(i, stored), second(i, stored)]));
    const shape = ({ who, edge }) => ({ pair: indexOf(who), tags: [...(edge.tags ?? [])].sort(), properties: edge.properties });
    const byPair = (a, b) => a.pair - b.pair;
    const together = (await edgesOf(T.both)).map(shape).sort(byPair);
    const stepwise = (await edgesOf(T.step)).map(shape).sort(byPair);
    assert.equal(together.length, PAIRS);
    assert.equal(stepwise.length, PAIRS, `${PAIRS} relationships, ${stepwise.length} edges`);
    assert.deepEqual(stepwise.map(e => e.tags), pairs.map(i => [`first${i}`, `second${i}`]), 'the converge onto the stored edge joins the tags');
    assert.deepEqual(stepwise.map(e => e.properties), pairs.map(() => ({ since: 1999, dist: 2, 'dist@unit': 'km' })), 'the converge onto the stored edge merges the properties');
    assert.deepEqual(together, stepwise, 'two statements of one file give the edge a converge onto the stored one gives');
  });
});
