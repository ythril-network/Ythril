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
 * ## The source addresses of an edge past what a record keeps
 *
 * - an edge the file states twice (one window or two) whose addresses together pass the bound is refused in every mode, naming the count (L4-1, G6-4);
 * - an edge the STORE already holds with as many as a record keeps, stated once more under a reifier of its own, keeps the stored addresses: the further
 *   one is not kept and the reason is recorded in warn, refused in strict, and the message names how many the edge already keeps (R6-1, G6-1);
 * - one edge stated in two windows is a converge onto the edge the first window wrote: a write, counted converged and not unchanged (R6-U1);
 * - a stored edge the file states twice in ONE window is written once with the addresses of the store and of both statements (the later converge is
 *   folded into the first write, counted converged and unchanged), and the bound is judged on that running union: past it the stored-edge reason is
 *   recorded in warn and refused in strict (F2, round 8: the first statement's addresses were replaced by the second's without a word), the message naming
 *   the count the STORE keeps (L11-1);
 * - a stored edge the file's statements restate under the addresses the edge already keeps (a file of such statements imported a second time) answers
 *   unchanged and writes nothing, never "contradicting-kind" (D3, round 10); a stored edge restated under a reifier of an address it lacks, with no other
 *   detail, keeps the address and is counted converged, for an entity too (D4, round 10);
 * - an edge stated THREE times in one window is folded statement by statement, in plan order (the order of the statements' subjects' addresses, not the file's): a new one keeps the addresses of all three and the field
 *   only the third states, and the bound is judged on the running union (9 addresses are refused in every mode, naming 9); a stored one is written once
 *   with the union (H11-1);
 * - a later statement that restates the stored value overrides an earlier one that changed it, as 06f says the second statement's value wins (M11-2);
 * - a statement at a row's address in the reverse spelling, where one relationship is stored as two rows, converges onto the addressed row and leaves the
 *   other row as it is (M11-1); so is a statement at the address of a row stored under an inverse name (`owns` declares `inverseOf: ownedBy`, the row is
 *   `Bea1 ownedBy Ada1` and the declared row `Ada1 owns Bea1`), in either spelling: the addressed row takes it, and what the row already holds is judged
 *   against that row, not the other (M12-1);
 * - a file whose statements of a stored edge net to the stored value (2001, then 1999, where 1999 is stored) writes nothing, at every import of it (R12-1).
 *
 * ## Seen red
 *
 * Expected on e6e8ab54b (M12-1 and R12-1): the statement at the inverse-named row's address is written onto the declared row (the addressed row takes
 * nothing: `undefined !== 0.3`; its restated weight rewrites the declared row, seq 3); the edge of the 2001/1999 file gets a new seq and modified time at
 * the first import, and the counts name one statement unchanged, not both.
 *
 * Expected on 5f81a80a5 (the H11-1, M11-1, M11-2 and L11-1 specs): the second statement's address of a new edge stated three times is lost and the 9
 * addresses are not refused; the first statement's value stays over the second's; the reverse-spelled statement at one row's address converges onto the
 * other row of the relationship (the addressed row takes nothing); the stored-edge message names the running union (8), not the 6 the store keeps.
 *
 * Expected on b1f6458df (F2, the stored edge stated twice in one window): the edge keeps the second statement's addresses only, the first statement's
 * were replaced without a word.
 *
 * Expected on 72eba4bc0 (D3 and D4): the second import of the file of a stored edge stated twice is refused 409 `contradicting-kind`, and an edge restated
 * under a new reifier address with no other detail is counted unchanged and the address is lost (so is an `owl:sameAs` an entity lacks).
 *
 * Expected on a645c4f97: a stored edge with 8 addresses stated once more was refused in every mode as "stated twice in this file" (R6-1); the two
 * windows' G6-4 and R6-U1 specs were green (missing tests).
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
const { MAX_SOURCE_ADDRESSES } = await import('../../server/dist/util/request-bounds.js');
const SRC = 'restate-src';
const T = {
  win: 'restate-win', bound: 'restate-bound', unit: 'restate-unit', addr: 'restate-addr', both: 'restate-both', step: 'restate-step', over: 'restate-over',
  heldWarn: 'restate-held-warn', heldStrict: 'restate-held-strict', winOver: 'restate-win-over',
  twoKeep: 'restate-two-keep', twoOverWarn: 'restate-two-over-warn', twoOverStrict: 'restate-two-over-strict',
  againWarn: 'restate-again-warn', againStrict: 'restate-again-strict', newAddrWarn: 'restate-newaddr-warn', newAddrStrict: 'restate-newaddr-strict',
  threeNew: 'restate-three-new', threeOverWarn: 'restate-three-over-warn', threeOverStrict: 'restate-three-over-strict', threeHeld: 'restate-three-held',
  lastWins: 'restate-last-wins', rows: 'restate-rows', countWarn: 'restate-count-warn',
  netsOut: 'restate-nets-out', ownsOwn: 'restate-owns-own', ownsDeclared: 'restate-owns-declared', ownsAgain: 'restate-owns-again',
};
const YTHRIL = 'https://w3id.org/ythril/ns#';
const OWL_SAME_AS = 'http://www.w3.org/2002/07/owl#sameAs';
const SCHEMA = 'http://schema.org/';
const PAIRS = 12;
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const DECIMAL = 'http://www.w3.org/2001/XMLSchema#decimal';
const UCUM = 'https://w3id.org/cdt/ucum';
const meta = (id) => rdfMeta(id, {
  validationMode: id === T.heldStrict || id === T.twoOverStrict || id === T.againStrict || id === T.newAddrStrict || id === T.threeOverStrict ? 'strict' : 'warn',
  typeSchemas: {
    entity: { Person: {} },
    edge: { knows: { symmetric: true, propertySchemas: { since: { type: 'number', maximum: 2020 }, dist: { type: 'number', carries: { kind: 'quantity', unit: 'm' } } } }, owns: { inverseOf: 'ownedBy' } },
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
const fmt = (r) => `${r.status} ${r.body?.code ?? ''} ${JSON.stringify((r.body?.report?.reasons ?? r.body?.reasons ?? []).map(({ statements: _statements, ...rest }) => rest)).slice(0, 1500)} ${(r.text ?? '').slice(0, 300)}`;
const importDone = async (space, lines) => {
  const r = await d.importRest(writer.key, space, lines.join('\n'), { format: 'turtle', params: { sourceBase: baseOf(SRC) } });
  assert.equal(r.status, 200, fmt(r));
  assert.equal(r.body?.status, 'completed', fmt(r));
  return r.body;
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
      ? `<${vocab('edge/knows#since')}> "1999"^^<${DECIMAL}> ; <${SCHEMA}keywords> "first${i}" ; <${YTHRIL}weight> "0.1"^^<${DECIMAL}>`
      : `<${vocab('edge/knows#dist')}> "2 km"^^<${UCUM}>, "2000"^^<${DECIMAL}> ; <${SCHEMA}keywords> "second${i}" ; <${YTHRIL}weight> "0.9"^^<${DECIMAL}>`);
    // `at(name)`: the address a person is stated by: the file's own for the one file, the stored record's address once the first import stored it.
    const reifier = (r, s, o, rest, at) => `<${r}> a <${vocab('edge/knows')}> ; <${RDF}reifies> <<( <${at(s)}> <${vocab('edge/knows')}> <${at(o)}> )>> ; ${rest} .`;
    const people = (i) => [person(`a${i}`, `Ada${i}`), person(`b${i}`, `Bea${i}`)];
    const plain = (i, at) => [`<${at(`a${i}`)}> <${vocab('edge/knows')}> <${at(`b${i}`)}> .`, `<${at(`b${i}`)}> <${vocab('edge/knows')}> <${at(`a${i}`)}> .`];
    const first = (i, at) => reifier(reifierOf('p', i), `a${i}`, `b${i}`, details(i, 1), at);
    const second = (i, at) => reifier(`https://zz.example.org/reifiers/q${i}`, `b${i}`, `a${i}`, details(i, 2), at);
    const own = (id) => src(id);
    const report = await importDone(T.both, pairs.flatMap(i => [...people(i), ...plain(i, own), first(i, own), second(i, own)]));
    // L4-10, 06f: the second statement is no write of its own, so the report counts it converged and unchanged, and the edge inserted; the weight both
    // state is the one the import reads second (the order of the subjects' addresses: the second reifier's address sorts after the first's in every pair).
    assert.equal(report.report?.kinds?.edge?.inserted ?? report.kinds?.edge?.inserted, PAIRS, `edges inserted: ${JSON.stringify(report.kinds ?? report.report?.kinds)}`);
    assert.equal(report.report?.kinds?.edge?.converged ?? report.kinds?.edge?.converged, PAIRS, `edges converged: ${JSON.stringify(report.kinds ?? report.report?.kinds)}`);
    assert.equal(report.report?.unchanged?.edge ?? report.unchanged?.edge, PAIRS, `edges unchanged: ${JSON.stringify(report.unchanged ?? report.report?.unchanged)}`);
    const landed = await d.records(T.both, 'edges');
    assert.deepEqual(landed.map(e => e.weight), pairs.map(() => 0.9), 'the weight is not the second statement\'s');
    // The fold takes the converge's result, which holds no `seq`: the commit stamps the insert's landing (version, position) whatever its document says.
    assert.deepEqual(landed.filter(e => !Number.isInteger(e.seq) || !Number.isInteger(e.pos)).map(e => e._id), [], 'edges stored without the version the landing stamps');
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
    assert.deepEqual((await d.records(T.step, 'edges')).map(e => e.weight), pairs.map(() => 0.9), 'the converge onto the stored edge takes the second statement\'s weight');
  });

  // L4-1: the source addresses of the two statements together may pass what one record keeps. The fold used to cut the surplus off without a word; it is
  // now named `source-addresses-over-bound` and the import is refused, with nothing trimmed.
  it('two statements of one relationship whose source addresses together pass the most a record keeps are refused, naming source-addresses-over-bound', async () => {
    const reifierWith = (reifier, s, o, addresses) =>
      `<${reifier}> a <${vocab('edge/knows')}> ; <${RDF}reifies> <<( <${src(s)}> <${vocab('edge/knows')}> <${src(o)}> )>> ; <${OWL_SAME_AS}> ${addresses.map(a => `<${a}>`).join(', ')} .`;
    const more = (tag) => Array.from({ length: 5 }, (_, k) => `https://zz.example.org/same/${tag}${k}`);
    const lines = [
      person('a1', 'Ada1'), person('b1', 'Bea1'),
      `<${src('a1')}> <${vocab('edge/knows')}> <${src('b1')}> .`, `<${src('b1')}> <${vocab('edge/knows')}> <${src('a1')}> .`,
      reifierWith('https://zz.example.org/reifiers/o1', 'a1', 'b1', more('one')), reifierWith('https://zz.example.org/reifiers/o2', 'b1', 'a1', more('two')),
    ];
    const r = await d.importRest(writer.key, T.over, lines.join('\n'), { format: 'turtle', params: { sourceBase: baseOf(SRC) } });
    const reasons = r.body?.report?.reasons ?? r.body?.reasons ?? [];
    const over = reasons.find(x => x.code === 'source-addresses-over-bound');
    assert.ok(over !== undefined, `no source-addresses-over-bound: ${fmt(r)}`);
    assert.equal((await d.records(T.over, 'edges')).length, 0, 'an edge was written with a trimmed list of addresses');
    // L5-6: in a warn space the import is refused whole (409 rdf_import_refused), the reason is a refused one, and it names the count and the bound (L5-4).
    assert.equal(r.status, 409, fmt(r));
    assert.equal(r.body?.code, 'rdf_import_refused', fmt(r));
    assert.equal(over.outcome, 'refused', `the reason is ${over.outcome}: ${fmt(r)}`);
    assert.match(over.message, new RegExp(`\\b${MAX_SOURCE_ADDRESSES}\\b`), `the bound is not named: ${over.message}`);
    assert.match(over.message, /name \d+ source addresses/, `the count is not named: ${over.message}`);
  });

  // R5-U1: the two statements of one relationship may land in two windows (a window ends where the spool's order of one kind has gone on far enough).
  // The second window plans a converge onto the edge the first stored, and a converge leaves the addresses its own statement names: the first
  // statement's must stay.
  it('two statements of one relationship planned in two windows keep the source addresses of both', async () => {
    const act = await import('../../server/dist/spaces/rdf-import-act.js');
    const lines = [
      person('a1', 'Ada1'), person('b1', 'Bea1'),
      `<${src('a1')}> <${vocab('edge/knows')}> <${src('b1')}> .`, `<${src('b1')}> <${vocab('edge/knows')}> <${src('a1')}> .`,
      `<https://zz.example.org/reifiers/w1> a <${vocab('edge/knows')}> ; <${RDF}reifies> <<( <${src('a1')}> <${vocab('edge/knows')}> <${src('b1')}> )>> ; <${vocab('edge/knows#since')}> "1999"^^<${DECIMAL}> .`,
      `<https://zz.example.org/reifiers/v1> a <${vocab('edge/knows')}> ; <${RDF}reifies> <<( <${src('b1')}> <${vocab('edge/knows')}> <${src('a1')}> )>> ; <${vocab('edge/knows#since')}> "1998"^^<${DECIMAL}> .`,
    ];
    act.setRdfImportKnobsForTest({ window: 1 });
    let report;
    try { report = await importDone(T.win, lines); } finally { act.setRdfImportKnobsForTest(null); }
    const edges = await d.records(T.win, 'edges');
    assert.equal(edges.length, 1, `one relationship, ${edges.length} edges`);
    assert.deepEqual([...(edges[0].sourceAddresses ?? [])].sort(), ['https://zz.example.org/reifiers/v1', 'https://zz.example.org/reifiers/w1'], 'the source addresses of one statement were replaced by the other\'s');
    // R6-U1: one statement to a window. Both plain statements are carried by the two reifiers (an asserted triple a reifier names is its edge's), so the
    // edge is inserted by the first reifier's window and the second converges onto it with its own address and detail: a write of its own, which one window
    // would have folded into the insert (the G3-2 test above counts it unchanged). The report counts what was written: converged, not unchanged.
    const body = report.report ?? report;
    assert.deepEqual({ ...body.kinds?.edge, unchanged: body.unchanged?.edge }, { inserted: 1, converged: 1, unchanged: 0 }, `the counts of one edge stated twice in two windows: ${JSON.stringify(body.kinds)} ${JSON.stringify(body.unchanged)}`);
  });

  // R6-1 (G6-1): the edge is STORED with as many source addresses as a record keeps, and a later file states it once under a reifier of its own. The file cannot
  // fix what the store holds: in warn and off the further address is not kept and the reason is recorded, in strict the import is refused, and what else the
  // statement says (its detail) converges either way. The refusal "stated more than once in this file" is for an edge the file states more than once and for no other.
  const heldLines = (space, at, reifier, addresses, detail) => {
    const plain = [`<${at('a1')}> <${vocab('edge/knows')}> <${at('b1')}> .`, `<${at('b1')}> <${vocab('edge/knows')}> <${at('a1')}> .`];
    const reified = `<${reifier}> a <${vocab('edge/knows')}> ; <${RDF}reifies> <<( <${at('a1')}> <${vocab('edge/knows')}> <${at('b1')}> )>> ; ${[
      ...(addresses.length > 0 ? [`<${OWL_SAME_AS}> ${addresses.map(a => `<${a}>`).join(', ')}`] : []), ...(detail ? [`<${vocab('edge/knows#since')}> "1999"^^<${DECIMAL}>`] : []),
    ].join(' ; ')} .`;
    return [...plain, reified];
  };
  const seven = Array.from({ length: MAX_SOURCE_ADDRESSES - 1 }, (_, k) => `https://zz.example.org/held/${k}`);
  for (const [mode, space] of [['warn', T.heldWarn], ['strict', T.heldStrict]]) {
    it(`a stored edge that keeps ${MAX_SOURCE_ADDRESSES} source addresses, stated once more under a new reifier (${mode}): the further address is not kept, never "stated twice in this file"`, async () => {
      await importDone(space, [person('a1', 'Ada1'), person('b1', 'Bea1'), ...heldLines(space, src, 'https://zz.example.org/reifiers/h1', seven, false)]);
      const [before] = await d.records(space, 'edges');
      assert.equal((before.sourceAddresses ?? []).length, MAX_SOURCE_ADDRESSES, `the first import did not store ${MAX_SOURCE_ADDRESSES} addresses: ${JSON.stringify(before.sourceAddresses)}`);
      const ids = new Map((await d.records(space, 'entities')).map(e => [e.name, e._id]));
      const stored = (name) => recordAddress(space, 'entity', ids.get(name.replace(/^a/, 'Ada').replace(/^b/, 'Bea')));
      const r = await d.importRest(writer.key, space, heldLines(space, stored, 'https://zz.example.org/reifiers/h2', [], true).join('\n'), { format: 'turtle', params: { sourceBase: baseOf(SRC) } });
      const reasons = r.body?.report?.reasons ?? r.body?.reasons ?? [];
      const over = reasons.find(x => x.code === 'source-addresses-over-bound');
      assert.ok(over !== undefined, `no source-addresses-over-bound: ${fmt(r)}`);
      assert.doesNotMatch(over.message, /stated more than once/, `an edge stated once is said to be stated more than once: ${over.message}`);
      assert.match(over.message, new RegExp(`already keeps ${MAX_SOURCE_ADDRESSES}\\b`), `the stored count is not named: ${over.message}`);
      const [after] = await d.records(space, 'edges');
      assert.deepEqual([...(after.sourceAddresses ?? [])].sort(), [...before.sourceAddresses].sort(), 'the stored addresses were changed');
      if (mode === 'strict') {
        assert.equal(r.status, 409, fmt(r));
        assert.equal(over.outcome, 'refused', fmt(r));
        assert.equal(after.properties?.since, undefined, 'a refused import converged the edge');
      } else {
        assert.equal(r.status, 200, fmt(r));
        assert.equal(r.body?.status, 'completed', fmt(r));
        assert.equal(over.outcome, 'recorded', fmt(r));
        assert.equal(after.properties?.since, 1999, 'the rest of the statement did not converge onto the edge');
      }
    });
  }

  // F2 (round 8): a STORED edge the file states twice in one window, under two reifiers. Each statement was planned against the edge as the store held it, so
  // the second statement's list replaced the first's without a word and the bound was judged on each statement alone. The window keeps the running union of
  // the addresses the edge is planned with: all of them are kept while they fit, and past what one record keeps the stored-edge reason is recorded (strict refuses).
  // Each reifier states a detail of its own as well as an address, so each statement is a change against the stored edge on two counts (an address the edge lacks
  // is a change by itself, D4); the case is about what the two writes fold into.
  const twice = (at) => {
    const reified = (reifier, s, o, detail) => `<${reifier}> a <${vocab('edge/knows')}> ; <${RDF}reifies> <<( <${at(s)}> <${vocab('edge/knows')}> <${at(o)}> )>> ; <${OWL_SAME_AS}> <https://zz.example.org/same/${reifier.split('/').pop()}> ; ${detail} .`;
    return [
      `<${at('a1')}> <${vocab('edge/knows')}> <${at('b1')}> .`, `<${at('b1')}> <${vocab('edge/knows')}> <${at('a1')}> .`,
      reified('https://zz.example.org/reifiers/t1', 'a1', 'b1', `<${vocab('edge/knows#since')}> "1999"^^<${DECIMAL}>`),
      reified('https://zz.example.org/reifiers/t2', 'b1', 'a1', `<${SCHEMA}keywords> "second"`),
    ];
  };
  const storedOf = async (space) => {
    const ids = new Map((await d.records(space, 'entities')).map(e => [e.name, e._id]));
    return (name) => recordAddress(space, 'entity', ids.get(name.replace(/^a/, 'Ada').replace(/^b/, 'Bea')));
  };
  it('a stored edge with 3 addresses stated twice in one window under two reifiers keeps all 7 and counts them right', async () => {
    await importDone(T.twoKeep, [person('a1', 'Ada1'), person('b1', 'Bea1'), ...heldLines(T.twoKeep, src, 'https://zz.example.org/reifiers/h1', seven.slice(0, 2), false)]);
    const [before] = await d.records(T.twoKeep, 'edges');
    assert.equal((before.sourceAddresses ?? []).length, 3, JSON.stringify(before.sourceAddresses));
    const lines = twice(await storedOf(T.twoKeep));
    const report = await importDone(T.twoKeep, lines);
    const [after] = await d.records(T.twoKeep, 'edges');
    const expected = [...before.sourceAddresses, 'https://zz.example.org/reifiers/t1', 'https://zz.example.org/reifiers/t2', 'https://zz.example.org/same/t1', 'https://zz.example.org/same/t2'].sort();
    assert.deepEqual([...(after.sourceAddresses ?? [])].sort(), expected, 'the addresses of one statement were replaced by the other\'s');
    const body = report.report ?? report;
    assert.deepEqual({ ...body.kinds?.edge, unchanged: body.unchanged?.edge }, { inserted: 0, converged: 2, unchanged: 1 }, `the counts of a stored edge stated twice: ${JSON.stringify(body.kinds)} ${JSON.stringify(body.unchanged)}`);
    // The dry plan and the commit plan alike: the counts above are the dry plan's, the stored edge is the commit's, and each holds what both statements state.
    assert.equal(after.properties?.since, 1999, 'the first statement\'s detail is not kept');
    assert.deepEqual(after.tags, ['second'], 'the second statement\'s detail is not kept');
  });
  for (const [mode, space] of [['warn', T.twoOverWarn], ['strict', T.twoOverStrict]]) {
    it(`a stored edge with 7 addresses stated twice in one window under two reifiers passes the bound by their running union (${mode})`, async () => {
      await importDone(space, [person('a1', 'Ada1'), person('b1', 'Bea1'), ...heldLines(space, src, 'https://zz.example.org/reifiers/h1', seven.slice(0, 6), false)]);
      const [before] = await d.records(space, 'edges');
      assert.equal((before.sourceAddresses ?? []).length, MAX_SOURCE_ADDRESSES - 1, JSON.stringify(before.sourceAddresses));
      const r = await d.importRest(writer.key, space, twice(await storedOf(space)).join('\n'), { format: 'turtle', params: { sourceBase: baseOf(SRC) } });
      const over = (r.body?.report?.reasons ?? r.body?.reasons ?? []).find(x => x.code === 'source-addresses-over-bound');
      assert.ok(over !== undefined, `no source-addresses-over-bound: ${fmt(r)}`);
      assert.match(over.message, /already keeps \d+ source addresses/, `the stored-edge reason is not given: ${over.message}`);
      const [after] = await d.records(space, 'edges');
      if (mode === 'strict') {
        assert.equal(r.status, 409, fmt(r));
        assert.equal(over.outcome, 'refused', fmt(r));
        assert.deepEqual([...(after.sourceAddresses ?? [])].sort(), [...before.sourceAddresses].sort(), 'a refused import changed the edge');
      } else {
        assert.equal(r.status, 200, fmt(r));
        assert.equal(over.outcome, 'recorded', fmt(r));
        assert.equal((after.sourceAddresses ?? []).length, MAX_SOURCE_ADDRESSES, `the edge keeps ${MAX_SOURCE_ADDRESSES}: ${JSON.stringify(after.sourceAddresses)}`);
        assert.ok(before.sourceAddresses.every(a => after.sourceAddresses.includes(a)), 'a stored address was dropped');
      }
    });
  }

  // L11-1: the message names how many addresses the STORE keeps, not the running union of the window's statements: the stored edge keeps 6, the first statement
  // adds 2 (8 in all, which fit), and the second statement has no room: the edge already kept 6 when the file came.
  it('the stored-edge reason names the count the store keeps, exactly, when earlier statements of the window have added to it', async () => {
    const space = T.countWarn;
    await importDone(space, [person('a1', 'Ada1'), person('b1', 'Bea1'), ...heldLines(space, src, 'https://zz.example.org/reifiers/h1', seven.slice(0, 5), false)]);
    const [before] = await d.records(space, 'edges');
    assert.equal((before.sourceAddresses ?? []).length, 6, JSON.stringify(before.sourceAddresses));
    const r = await d.importRest(writer.key, space, twice(await storedOf(space)).join('\n'), { format: 'turtle', params: { sourceBase: baseOf(SRC) } });
    const over = (r.body?.report?.reasons ?? r.body?.reasons ?? []).find(x => x.code === 'source-addresses-over-bound');
    assert.ok(over !== undefined, `no source-addresses-over-bound: ${fmt(r)}`);
    assert.match(over.message, /already keeps 6 source addresses/, `the stored count is not named: ${over.message}`);
    const [after] = await d.records(space, 'edges');
    assert.equal((after.sourceAddresses ?? []).length, MAX_SOURCE_ADDRESSES, `the edge keeps ${MAX_SOURCE_ADDRESSES}: ${JSON.stringify(after.sourceAddresses)}`);
  });

  // D3 (round 10): the file of the F2 case (a stored edge stated twice under two reifiers) imported a second time states the same edges under the same foreign
  // reifier addresses, which the edge now keeps as its source addresses. An address an edge keeps reads as that edge's own: the second import is unchanged,
  // never "contradicting-kind" (the second reifier states the edge from its other end, a symmetric label, and that is the stored edge as well as its reverse).
  // An address held by another edge, or by a record of another kind, still contradicts (an-rdf-edge-address-converges-only-onto-its-own-edge.test.js).
  for (const [mode, space] of [['warn', T.againWarn], ['strict', T.againStrict]]) {
    it(`the file of a stored edge stated twice under two reifiers, imported a second time (${mode}), answers unchanged and writes nothing`, async () => {
      await importDone(space, [person('a1', 'Ada1'), person('b1', 'Bea1'), ...heldLines(space, src, 'https://zz.example.org/reifiers/h1', [], false)]);
      const lines = twice(await storedOf(space));
      await importDone(space, lines);
      const before = await d.records(space, 'edges');
      assert.equal(before.length, 1);
      assert.deepEqual([...(before[0].sourceAddresses ?? [])].sort(), ['https://zz.example.org/reifiers/h1', 'https://zz.example.org/reifiers/t1', 'https://zz.example.org/reifiers/t2', 'https://zz.example.org/same/t1', 'https://zz.example.org/same/t2'].sort());
      const again = await importDone(space, lines);
      const body = again.report ?? again;
      assert.deepEqual((body.reasons ?? []).map(r => r.code), [], `reasons of the second import: ${JSON.stringify(body.reasons)}`);
      assert.deepEqual({ ...body.kinds?.edge, unchanged: body.unchanged?.edge }, { inserted: 0, converged: 2, unchanged: 2 }, `counts: ${JSON.stringify(body.kinds)} ${JSON.stringify(body.unchanged)}`);
      const after = await d.records(space, 'edges');
      assert.deepEqual(after.map(e => [e._id, e.seq]), before.map(e => [e._id, e.seq]), 'the second import wrote the edge');
    });
  }

  // D4 (round 10): a stored edge restated under a reifier of a new address, with no other detail, keeps that address (06f: "the source addresses of both are kept")
  // and the report counts it converged: a converge whose only change is a source address the edge lacks is a change.
  for (const [mode, space] of [['warn', T.newAddrWarn], ['strict', T.newAddrStrict]]) {
    it(`a stored edge restated under a new reifier with no other detail keeps the new address and is counted converged (${mode})`, async () => {
      await importDone(space, [person('a1', 'Ada1'), person('b1', 'Bea1'), ...heldLines(space, src, 'https://zz.example.org/reifiers/n0', [], false).slice(0, 2)]);
      const [before] = await d.records(space, 'edges');
      assert.deepEqual(before.sourceAddresses ?? [], [], 'the plain statements give the edge a source address');
      const reifier = 'https://zz.example.org/reifiers/n1';
      const second = await importDone(space, heldLines(space, await storedOf(space), reifier, [], false));
      const [after] = await d.records(space, 'edges');
      assert.deepEqual(after.sourceAddresses ?? [], [reifier], 'the new address was not kept');
      const body = second.report ?? second;
      // The file states the edge twice (the plain statement of each direction, one of them the reifier's): the first statement is the write, converged; the
      // second is folded into it and counted converged and unchanged, as in the F2 case above (06f).
      assert.deepEqual({ ...body.kinds?.edge, unchanged: body.unchanged?.edge }, { inserted: 0, converged: 2, unchanged: 1 }, `counts: ${JSON.stringify(body.kinds)} ${JSON.stringify(body.unchanged)}`);
    });
  }

  // The same rule for every record kind (the defect shape of D4): an entity restated with an `owl:sameAs` address it lacks and nothing else is a change.
  it('a stored entity restated with a further source address and nothing else keeps the address and is counted converged', async () => {
    const space = T.newAddrWarn;
    const at = 'https://zz.example.org/ent/e1';
    const further = 'https://zz.example.org/same/e1';
    const lines = (...more) => [`<${at}> a <${vocab('entity/Person')}> ; <${RDFS_LABEL}> "Eve1"${more.join('')} .`];
    await importDone(space, lines());
    const find = async () => (await d.records(space, 'entities')).filter(e => e.name === 'Eve1');
    assert.deepEqual((await find()).map(e => e.sourceAddresses), [[at]], 'the first import did not keep the address of the entity');
    const r = await importDone(space, lines(` ; <${OWL_SAME_AS}> <${further}>`));
    assert.deepEqual((await find()).map(e => [...(e.sourceAddresses ?? [])].sort()), [[at, further].sort()], 'the further address was not kept');
    const body = r.report ?? r;
    assert.deepEqual({ ...body.kinds?.entity, unchanged: body.unchanged?.entity }, { inserted: 0, converged: 1, unchanged: 0 }, `counts: ${JSON.stringify(body.kinds)} ${JSON.stringify(body.unchanged)}`);
  });

  // G6-4: the two statements fall in two windows, and what the first window stored with the second statement's addresses passes the bound: the edge is
  // this file's own, so the import is refused in every mode, naming the count, with nothing written.
  it('two statements of one edge in two windows whose addresses together pass the bound are refused in every mode', async () => {
    const act = await import('../../server/dist/spaces/rdf-import-act.js');
    const five = (tag) => Array.from({ length: 5 }, (_, k) => `https://zz.example.org/win/${tag}${k}`);
    const lines = [
      person('a1', 'Ada1'), person('b1', 'Bea1'),
      `<${src('a1')}> <${vocab('edge/knows')}> <${src('b1')}> .`, `<${src('b1')}> <${vocab('edge/knows')}> <${src('a1')}> .`,
      `<https://zz.example.org/reifiers/g1> a <${vocab('edge/knows')}> ; <${RDF}reifies> <<( <${src('a1')}> <${vocab('edge/knows')}> <${src('b1')}> )>> ; <${OWL_SAME_AS}> ${five('one').map(a => `<${a}>`).join(', ')} .`,
      `<https://zz.example.org/reifiers/g2> a <${vocab('edge/knows')}> ; <${RDF}reifies> <<( <${src('b1')}> <${vocab('edge/knows')}> <${src('a1')}> )>> ; <${OWL_SAME_AS}> ${five('two').map(a => `<${a}>`).join(', ')} .`,
    ];
    act.setRdfImportKnobsForTest({ window: 1 });
    let r;
    try { r = await d.importRest(writer.key, T.winOver, lines.join('\n'), { format: 'turtle', params: { sourceBase: baseOf(SRC) } }); } finally { act.setRdfImportKnobsForTest(null); }
    const over = (r.body?.report?.reasons ?? r.body?.reasons ?? []).find(x => x.code === 'source-addresses-over-bound');
    assert.ok(over !== undefined, `no source-addresses-over-bound: ${fmt(r)}`);
    assert.equal(r.status, 409, fmt(r));
    assert.equal(over.outcome, 'refused', fmt(r));
    assert.match(over.message, /stated more than once/, `the case is not named: ${over.message}`);
    assert.equal((await d.records(T.winOver, 'edges')).length, 0, 'an edge of a refused import was written');
  });

  // H11-1 (round 11): an edge the file states THREE times in one window. The later statements plan as converges onto the insert (and onto one another), each
  // with the list of its own addresses and the fields it states: every one of them folds, in plan order, into the one insert. The first fold used to take the
  // third statement's result whole, so the second statement's address was lost and the bound counted fewer than the file names.
  /** `reifier` states `a knows b` (`from` `to` of the pair 1) with `parts`; `own` addresses are its sameAs (the reifier's own address is one more). */
  const statement = (reifier, from, to, parts, at = src) =>
    `<${reifier}> a <${vocab('edge/knows')}> ; <${RDF}reifies> <<( <${at(from)}> <${vocab('edge/knows')}> <${at(to)}> )>> ; ${parts.join(' ; ')} .`;
  const sameAs = (...addresses) => `<${OWL_SAME_AS}> ${addresses.map(a => `<${a}>`).join(', ')}`;
  const plainBoth = (at = src) => [`<${at('a1')}> <${vocab('edge/knows')}> <${at('b1')}> .`, `<${at('b1')}> <${vocab('edge/knows')}> <${at('a1')}> .`];
  const plainOne = (at = src) => [`<${at('a1')}> <${vocab('edge/knows')}> <${at('b1')}> .`];
  const R = (n) => `https://zz.example.org/reifiers/r${n}`;
  const SAME = (n, k = 0) => `https://zz.example.org/same/r${n}-${k}`;
  /** Three statements of the pair, each with its own reifier and sameAs addresses, and the detail only it states. */
  const three = (at = src, per = 1) => [
    ...plainBoth(at),
    statement(R(1), 'a1', 'b1', [sameAs(...Array.from({ length: per }, (_, k) => SAME(1, k))), `<${vocab('edge/knows#since')}> "1999"^^<${DECIMAL}>`], at),
    statement(R(2), 'b1', 'a1', [sameAs(...Array.from({ length: per }, (_, k) => SAME(2, k))), `<${SCHEMA}keywords> "second"`], at),
    statement(R(3), 'a1', 'b1', [sameAs(...Array.from({ length: per }, (_, k) => SAME(3, k))), `<${YTHRIL}weight> "0.7"^^<${DECIMAL}>`], at),
  ];
  it('a new edge stated three times in one window keeps the addresses of all three statements and the field only the third states', async () => {
    const report = await importDone(T.threeNew, [person('a1', 'Ada1'), person('b1', 'Bea1'), ...three()]);
    const edges = await d.records(T.threeNew, 'edges');
    assert.equal(edges.length, 1, `one relationship, ${edges.length} edges`);
    assert.deepEqual([...(edges[0].sourceAddresses ?? [])].sort(), [R(1), R(2), R(3), SAME(1), SAME(2), SAME(3)].sort(), 'an address of one of the three statements was lost');
    assert.equal(edges[0].weight, 0.7, 'the field only the third statement states is not kept');
    assert.equal(edges[0].properties?.since, 1999, 'the first statement\'s detail is not kept');
    assert.deepEqual(edges[0].tags, ['second'], 'the second statement\'s detail is not kept');
    const body = report.report ?? report;
    assert.deepEqual({ ...body.kinds?.edge, unchanged: body.unchanged?.edge }, { inserted: 1, converged: 2, unchanged: 2 }, `counts: ${JSON.stringify(body.kinds)} ${JSON.stringify(body.unchanged)}`);
  });
  // The bound is judged on the running union: the three statements name 9 addresses (a reifier's and two sameAs each), more than one record keeps, and the
  // edge is this file's own: refused in every mode, naming 9 (the count of the two folded statements was 6), nothing written.
  for (const [mode, space] of [['warn', T.threeOverWarn], ['strict', T.threeOverStrict]]) {
    it(`a new edge stated three times in one window whose statements together name 9 source addresses is refused naming 9 (${mode})`, async () => {
      const r = await d.importRest(writer.key, space, [person('a1', 'Ada1'), person('b1', 'Bea1'), ...three(src, 2)].join('\n'), { format: 'turtle', params: { sourceBase: baseOf(SRC) } });
      const over = (r.body?.report?.reasons ?? r.body?.reasons ?? []).find(x => x.code === 'source-addresses-over-bound');
      assert.ok(over !== undefined, `no source-addresses-over-bound: ${fmt(r)}`);
      assert.equal(r.status, 409, fmt(r));
      assert.equal(over.outcome, 'refused', fmt(r));
      assert.match(over.message, /name 9 source addresses/, `the running union is not counted: ${over.message}`);
      assert.equal((await d.records(space, 'edges')).length, 0, 'an edge of a refused import was written');
    });
  }
  // The second door: a STORED edge stated three times in one window is still written once, with the union of the store's addresses and all three statements'.
  it('a stored edge stated three times in one window is written once with the union of all the addresses and the details', async () => {
    await importDone(T.threeHeld, [person('a1', 'Ada1'), person('b1', 'Bea1'), ...heldLines(T.threeHeld, src, 'https://zz.example.org/reifiers/h1', [], false)]);
    const report = await importDone(T.threeHeld, [...three(await storedOf(T.threeHeld))]);
    const edges = await d.records(T.threeHeld, 'edges');
    assert.equal(edges.length, 1);
    assert.deepEqual([...(edges[0].sourceAddresses ?? [])].sort(), ['https://zz.example.org/reifiers/h1', R(1), R(2), R(3), SAME(1), SAME(2), SAME(3)].sort());
    assert.deepEqual([edges[0].weight, edges[0].properties?.since, edges[0].tags], [0.7, 1999, ['second']]);
    const body = report.report ?? report;
    assert.deepEqual({ ...body.kinds?.edge, unchanged: body.unchanged?.edge }, { inserted: 0, converged: 3, unchanged: 2 }, `counts: ${JSON.stringify(body.kinds)} ${JSON.stringify(body.unchanged)}`);
  });

  // M11-2 (round 11): 06f says the second statement's value is the one the import reads. A stored edge whose file's first statement CHANGES a field and whose
  // second restates the stored value (no new address: both reifiers are addresses the edge keeps) answered the second unchanged against the stored record
  // and never folded it, so the first statement's value stayed.
  it('a later statement that restates the stored value overrides an earlier statement that changed it', async () => {
    const space = T.lastWins;
    await importDone(space, [person('a1', 'Ada1'), person('b1', 'Bea1'), ...plainOne(),
      statement(R(1), 'a1', 'b1', [`<${vocab('edge/knows#since')}> "1999"^^<${DECIMAL}>`]), statement(R(2), 'a1', 'b1', [`<${vocab('edge/knows#since')}> "1999"^^<${DECIMAL}>`])]);
    const [before] = await d.records(space, 'edges');
    assert.deepEqual([...(before.sourceAddresses ?? [])].sort(), [R(1), R(2)], 'the first import did not keep the two reifier addresses');
    assert.equal(before.properties?.since, 1999);
    const at = await storedOf(space);
    const report = await importDone(space, [...plainOne(at),
      statement(R(1), 'a1', 'b1', [`<${vocab('edge/knows#since')}> "2001"^^<${DECIMAL}>`], at), statement(R(2), 'a1', 'b1', [`<${vocab('edge/knows#since')}> "1999"^^<${DECIMAL}>`], at)]);
    const [after] = await d.records(space, 'edges');
    assert.equal(after.properties?.since, 1999, 'the first statement\'s value stayed over the second\'s');
    assert.deepEqual([...(after.sourceAddresses ?? [])].sort(), [R(1), R(2)]);
    const body = report.report ?? report;
    // R12-1 (06f:128, a record that already says everything the file states is not written at all): the two statements net to the stored 1999, so BOTH are
    // unchanged (it was 1: the plan the second was folded into stayed a write). The value assertion above is what holds the fold itself.
    assert.deepEqual({ ...body.kinds?.edge, unchanged: body.unchanged?.edge }, { inserted: 0, converged: 2, unchanged: 2 }, `counts: ${JSON.stringify(body.kinds)} ${JSON.stringify(body.unchanged)}`);
  });

  // M11-1 (round 11): one relationship stored as TWO rows (06h, "Rows stored before the declaration": `a knows b` and `b knows a` after the label was made
  // symmetric). A statement at the first row's address that spells the relationship the other way round states THAT row: it converges onto it, and the other
  // row, which the planner would find by the statement's own triplet, is left as it is.
  it('a statement at a row\'s address in the reverse spelling converges onto that row and leaves the relationship\'s other row unchanged', async () => {
    const space = T.rows;
    await importDone(space, [person('a1', 'Ada1'), person('b1', 'Bea1')]);
    const ids = new Map((await d.records(space, 'entities')).map(e => [e.name, e._id]));
    const STAMP = '2026-03-04T05:06:07.000Z';
    const row = (id, from, to) => ({ _id: id, spaceId: space, from: ids.get(from), to: ids.get(to), label: 'knows', tags: [], properties: {}, seq: 1, createdAt: STAMP, updatedAt: STAMP });
    await d.seed(space, 'edge', [row('row-e', 'Ada1', 'Bea1'), row('row-e2', 'Bea1', 'Ada1')]);
    const at = await storedOf(space);
    const reifier = recordAddress(space, 'edge', 'row-e');
    const r = await importDone(space, [`<${at('b1')}> <${vocab('edge/knows')}> <${at('a1')}> .`, statement(reifier, 'b1', 'a1', [`<${vocab('edge/knows#since')}> "1999"^^<${DECIMAL}>`], at)]);
    const stored = new Map((await d.records(space, 'edges')).map(e => [e._id, e]));
    assert.equal(stored.size, 2, `edges: ${[...stored.keys()]}`);
    assert.equal(stored.get('row-e').properties?.since, 1999, 'the addressed row did not take the statement');
    assert.deepEqual([stored.get('row-e2').properties, stored.get('row-e2').seq], [{}, 1], 'the other row of the relationship was converged');
    assert.deepEqual((r.report ?? r).reasons?.map(x => x.code) ?? [], [], 'the statement was answered with a reason');
  });

  // M12-1 (round 12): the same two rows under an INVERSE name. `owns` declares `inverseOf: ownedBy`; the relationship is stored as `Ada1 owns Bea1` (E) and, from
  // before the declaration, `Bea1 ownedBy Ada1` (E2, 06h). A statement at E2's own address, in either spelling, states E2 (its ends and label are E2's own after
  // the translation); the planner turned that back to the declared form and found E, so E took the statement and E2 was never written.
  const WEIGHT = (w) => `<${YTHRIL}weight> "${w}"^^<${DECIMAL}>`;
  const ownsRows = async (space, e2) => {
    await importDone(space, [person('a1', 'Ada1'), person('b1', 'Bea1')]);
    const ids = new Map((await d.records(space, 'entities')).map(e => [e.name, e._id]));
    const STAMP = '2026-03-04T05:06:07.000Z';
    const row = (id, from, to, label, more = {}) => ({ _id: id, spaceId: space, from: ids.get(from), to: ids.get(to), label, tags: [], properties: {}, seq: 1, createdAt: STAMP, updatedAt: STAMP, ...more });
    await d.seed(space, 'edge', [row('own-e', 'Ada1', 'Bea1', 'owns'), row('own-e2', 'Bea1', 'Ada1', 'ownedBy', e2)]);
    return { at: await storedOf(space), reifier: recordAddress(space, 'edge', 'own-e2') };
  };
  /** The statement of `a1 owns b1`, spelled as the declared label or as E2's inverse name, at E2's address. */
  const ownsLines = ({ at, reifier }, spelling, weight) => {
    const [s, label, o] = spelling === 'declared' ? ['a1', 'owns', 'b1'] : ['b1', 'ownedBy', 'a1'];
    return [`<${at(s)}> <${vocab(`edge/${label}`)}> <${at(o)}> .`,
      `<${reifier}> a <${vocab(`edge/${label}`)}> ; <${RDF}reifies> <<( <${at(s)}> <${vocab(`edge/${label}`)}> <${at(o)}> )>> ; ${WEIGHT(weight)} .`];
  };
  const byId = async (space) => new Map((await d.records(space, 'edges')).map(e => [e._id, e]));
  for (const [spelling, space] of [['its own (the inverse name)', T.ownsOwn], ['the declared one', T.ownsDeclared]]) {
    it(`a statement at the address of a row stored under the inverse name, in ${spelling} spelling, is written onto that row and leaves the declared row unchanged`, async () => {
      const rows = await ownsRows(space);
      const r = await importDone(space, ownsLines(rows, spelling === 'the declared one' ? 'declared' : 'inverse', 0.3));
      const stored = await byId(space);
      assert.equal(stored.size, 2, `edges: ${[...stored.keys()]}`);
      assert.equal(stored.get('own-e2').weight, 0.3, 'the addressed row did not take the statement');
      assert.deepEqual([stored.get('own-e').weight, stored.get('own-e').seq], [undefined, 1], 'the other row of the relationship was written');
      assert.deepEqual((r.report ?? r).reasons?.map(x => x.code) ?? [], [], 'the statement was answered with a reason');
    });
  }
  // The second door, the judge of what changed: a statement at that row's address that restates what the row holds is judged against THAT row, so the
  // import writes nothing (judged against the other row it read as a change, and the row was rewritten at every import).
  it('a statement at the address of a row stored under the inverse name that restates what the row holds writes nothing', async () => {
    const space = T.ownsAgain;
    const rows = await ownsRows(space, { weight: 0.3 });
    const r = await importDone(space, ownsLines(rows, 'inverse', 0.3));
    const stored = await byId(space);
    assert.deepEqual([stored.get('own-e2').weight, stored.get('own-e2').seq, stored.get('own-e').weight, stored.get('own-e').seq], [0.3, 1, undefined, 1], 'a row was written');
    const body = r.report ?? r;
    assert.deepEqual({ ...body.kinds?.edge, unchanged: body.unchanged?.edge }, { inserted: 0, converged: 1, unchanged: 1 }, `counts: ${JSON.stringify(body.kinds)} ${JSON.stringify(body.unchanged)}`);
  });

  // R12-1 (round 12): a stored edge holds since 1999; the file states 2001 and then 1999. The statements net to the stored value, so the file writes nothing,
  // at every import of it (06f: a record that already says everything the file states is not written at all). The fold left the first statement's plan
  // marked as a write, so the edge got a new position and modified time at every import.
  it('a file whose statements of a stored edge net to the stored value writes nothing, at every import of it', async () => {
    const space = T.netsOut;
    await importDone(space, [person('a1', 'Ada1'), person('b1', 'Bea1'), ...plainOne(),
      statement(R(1), 'a1', 'b1', [`<${vocab('edge/knows#since')}> "1999"^^<${DECIMAL}>`]), statement(R(2), 'a1', 'b1', [`<${vocab('edge/knows#since')}> "1999"^^<${DECIMAL}>`])]);
    const at = await storedOf(space);
    const file = [...plainOne(at), statement(R(1), 'a1', 'b1', [`<${vocab('edge/knows#since')}> "2001"^^<${DECIMAL}>`], at), statement(R(2), 'a1', 'b1', [`<${vocab('edge/knows#since')}> "1999"^^<${DECIMAL}>`], at)];
    const [before] = await d.records(space, 'edges');
    for (const again of [1, 2]) {
      const report = await importDone(space, file);
      const [after] = await d.records(space, 'edges');
      assert.deepEqual([after.properties?.since, after.seq, after.updatedAt], [1999, before.seq, before.updatedAt], `import ${again} wrote the edge`);
      const body = report.report ?? report;
      assert.deepEqual({ ...body.kinds?.edge, unchanged: body.unchanged?.edge }, { inserted: 0, converged: 2, unchanged: 2 }, `import ${again} counts: ${JSON.stringify(body.kinds)} ${JSON.stringify(body.unchanged)}`);
    }
  });
});
