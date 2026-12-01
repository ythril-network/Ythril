/**
 * The rewrite of a query's source addresses (`rewriteSourceAddresses`, `rdf/source-address-canonical.ts`) replaces a held constant in every node
 * position and in no other, without a store (Q-967, design §1b; the sweep's architecture row: the rewrite had no seam a test could reach without MongoDB).
 *
 * ## What it prevents
 *
 * A position the rewrite forgets answers a query as the source graph would not (`FILTER (?p != <X>)` keeps the record, `VALUES` finds nothing); a position
 * it touches that it must not turns a query that names a function's text, an address asked by, or a class into one that names a record. The rule is
 * pure, so each position is held here against the algebra the real parser makes.
 *
 * ## What this spec holds (X is held by R1, Y by R1 and R2)
 *
 * - Replaced: a pattern's subject and object, the end of a path, a `VALUES` row, a bare `BIND`, the operands of `=`, `!=`, `sameTerm`, `IN` and `NOT IN`,
 *   all of them under `&&`, `||`, `!` and inside `EXISTS` and `NOT EXISTS`.
 * - Two holders: a pattern slot becomes a fresh variable joined with `VALUES` of both records, a `VALUES` row is repeated, `=` becomes `IN`, `!=` `NOT IN`.
 * - Not replaced: the predicate, the object of `owl:sameAs` and of `rdf:type`, a constant inside another function (`STR(<X>)`).
 *
 * Run: node --test testing/standalone/the-source-address-rewrite-replaces-every-node-position-and-no-other.test.js (requires a prior server build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

const X = 'http://ext.example.org/things/X';
const Y = 'http://ext.example.org/things/Y';
const R1 = 'https://rdf.example.org/ld/s/entity/r1';
const R2 = 'https://rdf.example.org/ld/s/entity/r2';
const P = 'http://ex.org/p';
const OWL_SAME_AS = 'http://www.w3.org/2002/07/owl#sameAs';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const HELD = new Map([[X, [R1]], [Y, [R1, R2]]]);

let rewrite; let parse;
before(async () => {
  ({ rewriteSourceAddresses: rewrite } = await import('../../server/dist/rdf/source-address-canonical.js'));
  ({ checkSparqlAlgebra: parse } = await import('../../server/dist/rdf/sparql-engine.js'));
});

/** Every IRI an algebra names, with the number of times: the constants left and the records put in their place. */
function irisOf(node, out = new Map(), seen = new Set()) {
  if (typeof node !== 'object' || node === null || seen.has(node)) return out;
  seen.add(node);
  if (node.termType === 'NamedNode') { out.set(node.value, (out.get(node.value) ?? 0) + 1); return out; }
  for (const v of Object.values(node)) irisOf(v, out, seen);
  return out;
}
const rewritten = async (query) => {
  const checked = await parse(query);
  assert.ok('algebra' in checked, JSON.stringify(checked).slice(0, 300));
  return irisOf(rewrite(checked.algebra, HELD));
};

describe('the rewrite of source addresses replaces every node position and no other', () => {
  const REPLACED = [
    ['a pattern\'s subject', `SELECT * WHERE { <${X}> <${P}> ?o }`],
    ['a pattern\'s object', `SELECT * WHERE { ?s <${P}> <${X}> }`],
    ['the end of a path', `SELECT * WHERE { ?s <${P}>+ <${X}> }`],
    ['the start of a path', `SELECT * WHERE { <${X}> <${P}>/<${P}> ?o }`],
    ['a VALUES row', `SELECT * WHERE { VALUES ?s { <${X}> } ?s <${P}> ?o }`],
    ['a bare BIND', `SELECT * WHERE { BIND(<${X}> AS ?s) ?s <${P}> ?o }`],
    ['an operand of =', `SELECT * WHERE { ?s <${P}> ?o FILTER (?s = <${X}>) }`],
    ['an operand of !=', `SELECT * WHERE { ?s <${P}> ?o FILTER (?s != <${X}>) }`],
    ['an operand of sameTerm', `SELECT * WHERE { ?s <${P}> ?o FILTER sameTerm(?s, <${X}>) }`],
    ['a member of IN', `SELECT * WHERE { ?s <${P}> ?o FILTER (?s IN (<${X}>, <http://ex.org/other>)) }`],
    ['a member of NOT IN', `SELECT * WHERE { ?s <${P}> ?o FILTER (?s NOT IN (<${X}>)) }`],
    ['under &&, || and !', `SELECT * WHERE { ?s <${P}> ?o FILTER (!(?s = <${X}>) && (?o != <${X}> || ?s = <${X}>)) }`],
    ['inside EXISTS', `SELECT * WHERE { ?s <${P}> ?o FILTER EXISTS { <${X}> <${P}> ?s } }`],
    ['inside NOT EXISTS', `SELECT * WHERE { ?s <${P}> ?o FILTER NOT EXISTS { ?s <${P}> <${X}> } }`],
  ];
  for (const [position, query] of REPLACED) {
    it(`${position}: the held address is replaced by its record`, async () => {
      const found = await rewritten(query);
      assert.equal(found.get(X), undefined, `${position}: the address is still named (${JSON.stringify([...found])})`);
      assert.ok((found.get(R1) ?? 0) >= 1, `${position}: its record is not named (${JSON.stringify([...found])})`);
    });
  }

  const NOT_REPLACED = [
    ['a predicate', `SELECT * WHERE { ?s <${X}> ?o }`],
    ['the object of owl:sameAs', `SELECT * WHERE { ?s <${OWL_SAME_AS}> <${X}> }`],
    ['the object of rdf:type', `SELECT * WHERE { ?s a <${X}> }`],
    ['the object of a path over rdf:type', `SELECT * WHERE { ?s <${RDF_TYPE}>* <${X}> }`],
    ['a constant inside another function', `SELECT * WHERE { ?s <${P}> ?o BIND(STR(<${X}>) AS ?t) }`],
  ];
  for (const [position, query] of NOT_REPLACED) {
    it(`${position}: the address stays as written`, async () => {
      const found = await rewritten(query);
      assert.ok((found.get(X) ?? 0) >= 1, `${position}: the address was replaced (${JSON.stringify([...found])})`);
      assert.equal(found.get(R1), undefined, `${position}: a record was put in its place`);
    });
  }

  it('two holders: a slot is joined with both records, a VALUES row is repeated, = becomes IN and != NOT IN', async () => {
    for (const query of [
      `SELECT * WHERE { <${Y}> <${P}> ?o }`,
      `SELECT * WHERE { VALUES ?s { <${Y}> } ?s <${P}> ?o }`,
      `SELECT * WHERE { ?s <${P}> ?o FILTER (?s = <${Y}>) }`,
      `SELECT * WHERE { ?s <${P}> ?o FILTER (?s != <${Y}>) }`,
    ]) {
      const found = await rewritten(query);
      assert.equal(found.get(Y), undefined, `${query}: the address is still named`);
      assert.ok((found.get(R1) ?? 0) >= 1 && (found.get(R2) ?? 0) >= 1, `${query}: both records are named (${JSON.stringify([...found])})`);
    }
  });

  it('a query that names no held address is returned as it is', async () => {
    const checked = await parse(`SELECT * WHERE { ?s <${P}> <http://ex.org/nobody> }`);
    assert.deepEqual(irisOf(rewrite(checked.algebra, HELD)), irisOf(checked.algebra));
  });
});
