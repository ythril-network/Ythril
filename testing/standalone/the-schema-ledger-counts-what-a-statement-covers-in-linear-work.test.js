/**
 * The ledger of a schema file counts what its statements cover in work that follows the size of the file, however the file's nodes are shared.
 *
 * Every statement of a schema file is counted once: taken, named, or outside. A statement that opens a node covers the statements of that node and
 * of the nodes below it. Kept as a list for each statement, many statements that share one large node cost their product, in time and in memory.
 * One list for each node does not end that: many small nodes that each open the same large one cost the same. The work is counted, never timed: each
 * statement the store hands out adds one.
 *
 * Run: node --test testing/standalone/the-schema-ledger-counts-what-a-statement-covers-in-linear-work.test.js (server build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

const EX = 'https://shapes.example/';
const iri = (name) => ({ kind: 'iri', value: EX + name });
const blank = (id) => ({ kind: 'blank', id });
const text = (value) => ({ kind: 'literal', value });
const quad = (subject, predicate, object) => ({ subject, predicate: iri(predicate), object });
const PLACE = { kind: 'entity', type: 'Thing' };

/** The statements of a node with `size` texts. */
const big = (id, size) => Array.from({ length: size }, (_, n) => quad(blank(id), `p${n}`, text(`v${n}`)));
/** A chain of `length` nodes from `${name}0`, each opening the next, the last one opening `end` when given. */
const chain = (name, length, end) => Array.from({ length }, (_, n) => quad(blank(`${name}${n}`), 'next', n + 1 < length ? blank(`${name}${n + 1}`) : end ?? text('the end')));

describe('the schema ledger counts what a statement covers in linear work', () => {
  let Store, Ledger;
  before(async () => { ({ Store, Ledger } = await import('../../server/dist/rdf/schema-from-rdf-store.js')); });

  /** The ledger over `quads`, the statements about an address handed to `act`, and how many statements the store handed out until the counts stood. */
  function run(quads, act) {
    const store = new Store();
    for (const q of quads) store.add(q);
    const own = [...store.all.where(s => s.subject.kind === 'iri').each()];
    const of = store.of.bind(store);
    let read = 0;
    store.of = (...args) => { const out = of(...args); read += out.size; return out; };
    const ledger = new Ledger(store);
    own.forEach((stmt, n) => act(ledger, stmt, n));
    const { counts } = ledger.entries();
    assert.equal(counts.taken + counts.notTaken + counts.outside, counts.statements, 'every statement is counted once');
    return { counts, read, size: quads.length };
  }
  const name = (ledger, stmt) => ledger.name(stmt, 'no-field', 'no field holds it');

  const SHARED = 600;
  const LIMIT = 8;
  it('many statements that open one large node', () => {
    const quads = [...Array.from({ length: SHARED }, (_, n) => quad(iri(`s${n}`), 'opens', blank('hub'))), ...big('hub', SHARED)];
    const { counts, read, size } = run(quads, name);
    assert.deepEqual(counts, { statements: 2 * SHARED, taken: 0, notTaken: 2 * SHARED, outside: 0 });
    assert.ok(read >= SHARED, 'fixture: the node was read through the counted store');
    assert.ok(read <= LIMIT * size, `${read} statements read for a file of ${size}; once for each statement that opens the node is ${SHARED * SHARED}`);
  });

  it('many nodes that each open the same large node', () => {
    const quads = [
      ...Array.from({ length: SHARED }, (_, n) => quad(iri(`s${n}`), 'opens', blank(`small${n}`))),
      ...Array.from({ length: SHARED }, (_, n) => quad(blank(`small${n}`), 'opens', blank('hub'))),
      ...big('hub', SHARED),
    ];
    const { counts, read, size } = run(quads, name);
    assert.deepEqual(counts, { statements: 3 * SHARED, taken: 0, notTaken: 3 * SHARED, outside: 0 });
    assert.ok(read >= 2 * SHARED, 'fixture: the nodes were read through the counted store');
    assert.ok(read <= LIMIT * size, `${read} statements read for a file of ${size}; once for each node that opens it is ${SHARED * SHARED}`);
  });

  it('a node that a taken and a named statement share counts as taken, once', () => {
    const quads = [quad(iri('a'), 'opens', blank('hub')), quad(iri('b'), 'opens', blank('hub')), quad(iri('c'), 'says', text('x')), ...big('hub', 5)];
    const { counts } = run(quads, (ledger, stmt, n) => {
      if (n === 0) ledger.take('shacl', stmt, 'description', PLACE, 'v'); else if (n === 1) name(ledger, stmt);
    });
    assert.deepEqual(counts, { statements: 8, taken: 6, notTaken: 1, outside: 1 });
  });

  it('a taken entry that is named instead takes what it covers with it, and a refused one counts as named', () => {
    const quads = [quad(iri('a'), 'opens', blank('one')), quad(iri('b'), 'opens', blank('two')), ...big('one', 4), ...big('two', 3)];
    const { counts } = run(quads, (ledger, stmt, n) => {
      if (n === 1) { ledger.refuse(stmt); return; }
      ledger.take('shacl', stmt, 'description', PLACE, 'v');
      assert.equal(ledger.retire(PLACE, 'description', 'kept-as-stored', 'the stored one stays'), 1);
    });
    assert.deepEqual(counts, { statements: 9, taken: 0, notTaken: 9, outside: 0 });
  });

  it('nodes nested deeper than the limit are left outside, from the same level on as before', () => {
    const { counts } = run([quad(iri('a'), 'opens', blank('n0')), ...chain('n', 70)], name);
    assert.deepEqual(counts, { statements: 71, taken: 0, notTaken: 66, outside: 5 });
  });

  it('nodes that open each other end the walk', () => {
    const { counts } = run([quad(iri('a'), 'opens', blank('x')), quad(blank('x'), 'opens', blank('y')), quad(blank('y'), 'opens', blank('x'))], name);
    assert.deepEqual(counts, { statements: 3, taken: 0, notTaken: 3, outside: 0 });
  });

  it('a node reached over a long and over a short way counts the same in either order of the statements', () => {
    const long = quad(blank('top'), 'long', blank('n0'));
    const short = quad(blank('top'), 'short', blank('hub0'));
    const rest = [...chain('n', 60, blank('hub0')), ...chain('hub', 10)];
    const seen = [[long, short], [short, long]].map(ways => run([quad(iri('a'), 'opens', blank('top')), ...ways, ...rest], name).counts);
    assert.deepEqual(seen[0], seen[1], 'the order of two statements decides what is counted');
    assert.deepEqual(seen[1], { statements: 73, taken: 0, notTaken: 73, outside: 0 }, 'over the short way everything is within the limit');
  });
});
