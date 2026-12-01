/**
 * The rewrite of a query's source addresses never turns the class of an `rdf:type` statement into a record (Q-967, the sweep's security finding).
 *
 * ## The defect it prevents
 *
 * A peer can plant any address as a source address of a record through sync, a well-known class among them (`http://schema.example.org/Product`). The
 * query rewrite (`rdf/source-address-canonical.ts`) replaced a held constant in every node position, the object of `?x a <Class>` included, so every
 * query naming that class became a query naming a record and answered nothing, for everybody who reads the space. The object of an `rdf:type` pattern
 * is a class, as the object of `owl:sameAs` is an address asked by: both stay as written. A subject and a plain object are still replaced.
 *
 * ## What this spec holds (real MongoDB, the rewrite over a parsed query)
 *
 * - `?x a <C>` keeps C as its object while `?x <p> <C>` and `<C> <p> ?o` take the record's address, whichever record holds C.
 * - The same through a property path over `rdf:type`.
 *
 * Run: node --test testing/standalone/a-source-address-rewrite-leaves-the-class-of-a-type-statement-alone-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';
import { shopMeta, recordAddress } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrclass';
const CLASS = 'http://schema.example.org/Product';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const PLANTED = '5b0a3c1e-0000-4000-8000-0000000000e1';

/** The IRIs a predicate names (a link, or any path built over links). */
const iris = (p) => (typeof p !== 'object' || p === null ? [] : p.termType === 'NamedNode' ? [p.value] : Object.values(p).flatMap(iris));

/** Every pattern (a quad or a path) of an algebra, as `{ s, p, o }` texts: the predicate's IRIs joined by `|`. */
function patternsOf(node, out = [], seen = new Set()) {
  if (typeof node !== 'object' || node === null || seen.has(node)) return out;
  seen.add(node);
  if (Array.isArray(node)) { node.forEach(n => patternsOf(n, out, seen)); return out; }
  if ((node.termType === 'Quad' || node.type === 'path') && node.subject && node.object) {
    out.push({ s: node.subject.value ?? node.subject.termType, p: iris(node.predicate).join('|'), o: node.object.value ?? node.object.termType });
    return out;
  }
  for (const v of Object.values(node)) patternsOf(v, out, seen);
  return out;
}

describe('the rewrite of source addresses leaves the class of a type statement alone (real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, canonical, parse, held, member;
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_class', spaces: [{ id: S, meta: shopMeta(S) }] });
    await d.seed(S, 'entity', [{ _id: PLANTED, name: 'Planted', type: 'product', sourceAddresses: [CLASS], seq: 1 }]);
    ({ canonicalSourceAddresses: canonical } = await import('../../server/dist/rdf/source-address-canonical.js'));
    ({ checkSparqlAlgebra: parse } = await import('../../server/dist/rdf/sparql-engine.js'));
    held = recordAddress(S, 'entity', PLANTED);
    member = { space: S, meta: shopMeta(S) };
  });
  after(async () => { await d?.close(); });

  const rewritten = async (query) => {
    const checked = await parse(query);
    assert.ok('algebra' in checked, JSON.stringify(checked).slice(0, 300));
    return patternsOf(await canonical(checked.algebra, [member]));
  };

  it('the object of a type statement stays the class; a plain object and a subject take the record', async () => {
    const found = await rewritten(`SELECT * WHERE { ?x a <${CLASS}> . ?y <http://ex.org/p> <${CLASS}> . <${CLASS}> <http://ex.org/q> ?z }`);
    const typed = found.find(f => f.p === RDF_TYPE);
    assert.ok(typed, `no type pattern in ${JSON.stringify(found)}`);
    assert.equal(typed.o, CLASS, `the class of a type statement became ${typed.o}`);
    assert.equal(found.find(f => f.p === 'http://ex.org/p').o, held, 'a plain object was not replaced');
    assert.equal(found.find(f => f.p === 'http://ex.org/q').s, held, 'a subject was not replaced');
  });

  it('the object of a path over rdf:type stays the class too', async () => {
    const found = await rewritten(`SELECT * WHERE { ?x <${RDF_TYPE}>* <${CLASS}> }`);
    const typed = found.filter(f => f.p.split('|').includes(RDF_TYPE));
    assert.ok(typed.length > 0, `no path over rdf:type in ${JSON.stringify(found)}`);
    for (const f of typed) assert.equal(f.o, CLASS, `the class at the end of a type path became ${f.o}`);
  });
});
