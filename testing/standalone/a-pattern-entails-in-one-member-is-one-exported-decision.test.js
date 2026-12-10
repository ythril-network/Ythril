/**
 * Whether one triple pattern entails anything in one member's schema is ONE exported decision, `patternEntails`, which the plan of a pattern asks
 * (bundle-277, Q-1099; fix round 10, E10-1: the engine session's path asks the same function, so the two cannot drift).
 *
 * ## What it prevents
 *
 * `server/src/rdf/entailing-quad-source.ts` rewrites a pattern into the patterns its member's schema entails (a label's spellings, the types a type
 * pattern matches) and reads a pattern that entails nothing as it is. A second door that wants "does this pattern entail anything here" and spells the
 * rule again drifts from it the day a spelling or a relation of types is added. The decision is `patternEntails(member, s, p, o)`: it builds no
 * sub-pattern and refuses nothing, and `planOf` itself asks it.
 *
 * ## What it checks
 *
 * One member whose schema has an inverse name (`owns` / `ownedBy`), a symmetric label (`knows`), a plain label (`likes`), a type with a sub-type
 * (`animal`, `cat`) and a type related to none (`plant`):
 *
 * - a spelled label by its own label, by its inverse name and by a symmetric label entails, whatever the ends;
 * - an unbound predicate entails (the spelled labels are read from the other end), and so does one in a member whose schema has no spelling but a related type;
 * - `rdf:type` of a related type entails, of an unrelated one it does not, and with an unbound object it does (the ancestors of each type statement);
 * - a plain label, an unrelated type and a predicate that is no address entail nothing, and so does an unbound predicate in a member with nothing to entail;
 * - a pattern a member entails nothing of is read as it is: the source hands the inner source's own rows (the plan's `entails`, which is this decision).
 *
 * ## Seen red
 *
 * Expected on 72eba4bc0: `patternEntails` is not exported.
 *
 * Run: node --test testing/standalone/a-pattern-entails-in-one-member-is-one-exported-decision.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DataFactory } from 'n3';
import { tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';

const dir = tempInstanceDir('ythril-pattern-entails-');
const BASE = 'https://rdf.example.org/ld/entails/';
const { namedNode, quad, variable, literal } = DataFactory;
const metaOf = (typeSchemas) => Object.freeze({
  suppressEmbeddings: true, validationMode: 'warn',
  rdf: { enabled: true, base: BASE, vocab: `${BASE}vocab/`, baseEpoch: 0 },
  typeSchemas,
});
const RICH = metaOf({
  edge: { owns: { inverseOf: 'ownedBy' }, knows: { symmetric: true }, likes: {} },
  entity: { animal: {}, cat: { subTypeOf: ['animal'] }, feline: { equivalentTo: ['cat'] }, plant: {} },
});
/** Edge labels with no other spelling and types related to none. */
const PLAIN = metaOf({ edge: { likes: {} }, entity: { animal: {}, plant: {} } });
/** A schema with a related type and no spelled label. */
const TYPES_ONLY = metaOf({ entity: { animal: {}, cat: { subTypeOf: ['animal'] } } });
const member = (meta) => ({ space: 'entails', meta, fingerprint: 'fp', files: false });
const label = (l) => namedNode(`${BASE}vocab/edge/${l}`);
const cls = (t) => namedNode(`${BASE}vocab/entity/${t}`);
const RDF_TYPE = namedNode('http://www.w3.org/1999/02/22-rdf-syntax-ns#type');
const rec = (id) => namedNode(`${BASE}entity/${id}`);
const ANY = variable('any');

describe('patternEntails is the one decision of whether a pattern entails anything in a member', () => {
  let patternEntails, entailingQuadSource;
  before(async () => {
    ({ patternEntails, entailingQuadSource } = await import('../../server/dist/rdf/entailing-quad-source.js'));
  });
  after(() => { removeInstanceDir(dir); });

  it('is exported', () => { assert.equal(typeof patternEntails, 'function'); });

  const CASES = [
    ['a label with an inverse name, by its own label', RICH, [rec('a'), label('owns'), rec('b')], true],
    ['a label with an inverse name, by the inverse name (a spelled label)', RICH, [ANY, label('ownedBy'), rec('b')], true],
    ['a symmetric label, with only one end bound', RICH, [rec('a'), label('knows'), ANY], true],
    ['an unbound predicate in a member with spelled labels', RICH, [rec('a'), ANY, ANY], true],
    ['rdf:type of a type the closure relates to another (a super-type)', RICH, [ANY, RDF_TYPE, cls('animal')], true],
    ['rdf:type of a type with an equivalent (it matches both)', RICH, [ANY, RDF_TYPE, cls('feline')], true],
    // `?x a cat` matches the stored cats only: the pattern is read as it is (the row's own type statement is what entails the super-type).
    ['rdf:type of a sub-type no type is below (it matches itself alone)', TYPES_ONLY, [ANY, RDF_TYPE, cls('cat')], false],
    ['rdf:type with an unbound object, in a member with related types', RICH, [rec('a'), RDF_TYPE, ANY], true],
    ['an unbound predicate in a member that has only related types', TYPES_ONLY, [ANY, ANY, ANY], true],
    // An unbound predicate with a bound object reads the type rule only for an object the closure relates to another.
    ['an unbound predicate with a related type as its object, in a member that has only related types', TYPES_ONLY, [ANY, ANY, cls('animal')], true],
    ['an unbound predicate with an unrelated type as its object, in a member that has only related types', TYPES_ONLY, [ANY, ANY, cls('plant')], false],
    ['a plain label (no other spelling)', RICH, [rec('a'), label('likes'), rec('b')], false],
    ['rdf:type of a type related to none', RICH, [ANY, RDF_TYPE, cls('plant')], false],
    ['rdf:type of a type that is no address', RICH, [ANY, RDF_TYPE, literal('animal')], false],
    ['a predicate that is no address', RICH, [rec('a'), literal('p'), rec('b')], false],
    ['an unbound predicate in a member with nothing to entail', PLAIN, [rec('a'), ANY, ANY], false],
    ['rdf:type with an unbound object, in a member with no related type', PLAIN, [rec('a'), RDF_TYPE, ANY], false],
  ];
  for (const [what, meta, [s, p, o], expected] of CASES) {
    it(`${expected ? 'entails' : 'entails nothing'}: ${what}`, () => {
      assert.equal(patternEntails(member(meta), s, p, o), expected);
    });
  }

  it('is the decision the source reads a pattern by: a pattern that entails nothing is answered as the inner source answers it, one that entails is rewritten', async () => {
    const stored = [quad(rec('a'), label('owns'), rec('b'), namedNode(BASE))];
    const reads = [];
    const inner = {
      members: () => [member(RICH)],
      match: (...pattern) => { reads.push(pattern); return Readable.from(stored, { objectMode: true }); },
      countQuads: async () => stored.length,
      leftOut: () => [], filesWithheld: () => [], recordsRead: () => 0, failure: () => null, defect: () => null,
      readRecords: () => [], lostRace: () => null, readPaths: () => [], indexRowsRead: () => 0, indexesSwapped: async () => [],
    };
    const source = entailingQuadSource(inner);
    const drain = async (stream) => { let n = 0; for await (const _ of stream) n++; return n; };
    const plain = [rec('a'), label('likes'), rec('b')];
    assert.equal(patternEntails(member(RICH), ...plain), false);
    await drain(source.match(...plain, null));
    assert.equal(reads.length, 1, 'a pattern that entails nothing was rewritten');
    assert.equal(reads[0][1].value, label('likes').value, 'a pattern that entails nothing was not read as it was asked');
    reads.length = 0;
    const spelled = [rec('b'), label('ownedBy'), rec('a')];
    assert.equal(patternEntails(member(RICH), ...spelled), true);
    assert.equal(await drain(source.match(...spelled, null)), 1, 'the spelled label did not answer the stored row of its inverse name');
  });
});
