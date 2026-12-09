/**
 * One relationship a file states twice keeps what each statement says (bundle-277 final review, H1; amendment A21 for the symmetric pair).
 *
 * ## The rule
 *
 * An edge is its triplet, so a plain `<a> <friend> <b>` and the reverse `<b> <friend> <a>` stated through a reifier that carries a description
 * and a tag are one edge. The import writes it once and it holds the reifier's details: a statement's description and tag are never dropped
 * because another statement of the same edge came first in the window. The same for an inverse name: a plain `<mia> owns <fluffy>` and a reified
 * `<fluffy> ownedBy <mia>` with details.
 *
 * ## Which order
 *
 * The window's operations of one kind come in the order the file's groups are sorted in (the spool's arrival order), not the file's. Which of the
 * plain statement and the reifier is planned first depends on where the reifier's address sorts against the entity's, which the test chooses: the
 * reifiers of the even pairs sort before the entities (under the base's `edge/`), those of the odd pairs after (a foreign address). Seen on b9c14016e: the pairs whose reifier is
 * planned second lose their details; every pair must land them either way.
 *
 * ## Seen red
 *
 * Expected on b9c14016e: the second statement was counted unchanged for its edge id alone, so each pair whose reifier came second landed without the
 * description and the tag the reifier states (no word in the report).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-edge-stated-twice-in-one-file-keeps-what-both-statements-say-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, rdfMeta, baseOf } from './_rdf-import-doors.mjs';
import { recordAddress } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const SRC = 'twice-src';
const T = { sym: 'twice-sym', inv: 'twice-inv' };
/** Pairs per file: the order of two statements is a hash's, so each case states enough pairs that both orders occur. */
const PAIRS = 12;
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const SCHEMA = 'http://schema.org/';
const meta = (id) => rdfMeta(id, { validationMode: 'strict', typeSchemas: { entity: { Person: {} }, edge: { friend: { symmetric: true }, owns: { inverseOf: 'ownedBy' } } } });
const src = (id) => recordAddress(SRC, 'entity', id);
const edge = (label) => `${baseOf(SRC)}vocab/edge/${label}`;
const person = (id, name) => `<${src(id)}> a <${baseOf(SRC)}vocab/entity/Person> ; <${RDFS_LABEL}> "${name}" .`;
/** A statement of an edge, asserted, through a reifier with details (a reifier annotates only a triple the file asserts). */
const reified = (reifier, s, label, o, description, tag) =>
  `<${src(s)}> <${edge(label)}> <${src(o)}> .\n<${reifier}> a <${edge(label)}> ; <${RDF}reifies> <<( <${src(s)}> <${edge(label)}> <${src(o)}> )>> ; <${SCHEMA}description> "${description}" ; <${SCHEMA}keywords> "${tag}" .`;

let d, writer;
const fmt = (r) => `${r.status} ${r.body?.code ?? ''} ${JSON.stringify(r.body?.report?.reasons ?? r.body?.reasons ?? []).slice(0, 1500)} ${(r.text ?? '').slice(0, 300)}`;
const edgesOf = async (space) => {
  const names = new Map((await d.records(space, 'entities')).map(e => [e._id, e.name]));
  return (await d.records(space, 'edges')).map(e => ({ ends: `${names.get(e.from)} -> ${names.get(e.to)}`, description: e.description, tags: [...(e.tags ?? [])].sort() }));
};
const importDone = async (space, lines) => {
  const r = await d.importRest(writer.key, space, lines.join('\n'), { format: 'turtle', params: { sourceBase: baseOf(SRC) } });
  assert.equal(r.status, 200, fmt(r));
  assert.equal(r.body?.status, 'completed', fmt(r));
};
const pairs = Array.from({ length: PAIRS }, (_, i) => i);
/**
 * A reifier's address: under the base's `edge/` for an even pair (the only address under the base the export writes for a reifier) and a foreign
 * one that sorts after the base for an odd one. The window's operations of a kind come in the order of the subjects' addresses, so the reifier of an
 * even pair sorts before the entity that states the plain triple and the reifier of an odd pair after it: both orders of the two statements are in
 * every file, whatever else sorts.
 */
const reifierOf = (prefix, i) => (i % 2 === 0 ? `${baseOf(SRC)}edge/${prefix}${i}` : `https://zz.example.org/reifiers/${prefix}${i}`);

describe('one relationship a file states twice keeps what each statement says (real routes, real MongoDB)', { skip, timeout: 240_000 }, () => {
  before(async () => {
    d = await openRdfImportDoors({ suite: 'b277_twice', spaces: [SRC, ...Object.values(T)].map(id => ({ id, meta: meta(id) })) });
    writer = await d.mint('twice-writer', Object.fromEntries([SRC, ...Object.values(T)].map(s => [s, d.row({ knowledge: 'write', schema: 'read' })])));
  });
  after(async () => { await d?.close(); });

  it('a symmetric label stated plain and, from the other end, through a reifier with details lands one edge per pair, each with its details', async () => {
    const lines = pairs.flatMap(i => [
      person(`a${i}`, `Ada${i}`), person(`b${i}`, `Bea${i}`),
      `<${src(`a${i}`)}> <${edge('friend')}> <${src(`b${i}`)}> .`, reified(reifierOf('r', i), `b${i}`, 'friend', `a${i}`, `met in place ${i}`, `tag${i}`),
    ]);
    await importDone(T.sym, lines);
    const edges = await edgesOf(T.sym);
    assert.equal(edges.length, PAIRS, `${PAIRS} relationships, ${edges.length} edges: ${JSON.stringify(edges)}`);
    const dropped = edges.filter(e => !/^met in place \d+$/.test(e.description ?? '') || e.tags.length !== 1);
    assert.deepEqual(dropped, [], `edges that lost the reifier's description or tag: ${JSON.stringify(dropped)}`);
  });

  it('the plain statement under the label and the reified one under its inverse name land one edge per pair, each with its details', async () => {
    const lines = pairs.flatMap(i => [
      person(`m${i}`, `Mia${i}`), person(`f${i}`, `Fluffy${i}`),
      `<${src(`m${i}`)}> <${edge('owns')}> <${src(`f${i}`)}> .`, reified(reifierOf('o', i), `f${i}`, 'ownedBy', `m${i}`, `adopted in month ${i}`, `adopted${i}`),
    ]);
    await importDone(T.inv, lines);
    const edges = await edgesOf(T.inv);
    assert.equal(edges.length, PAIRS, `${PAIRS} relationships, ${edges.length} edges: ${JSON.stringify(edges)}`);
    const dropped = edges.filter(e => !/^adopted in month \d+$/.test(e.description ?? '') || e.tags.length !== 1);
    assert.deepEqual(dropped, [], `edges that lost the reifier's description or tag: ${JSON.stringify(dropped)}`);
  });
});
