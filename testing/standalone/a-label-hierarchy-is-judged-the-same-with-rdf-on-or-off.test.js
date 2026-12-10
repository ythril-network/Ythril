/**
 * A sub-label's endpoints are judged against its parent's with the entity types' own hierarchy read as RDF on reads it, whatever the space's
 * RDF switch says (Q-778 final review R1, T2).
 *
 * ## What it prevents
 *
 * A label hierarchy is no RDF read (the plan, design a), so `endpoints-outside-parent` accepts a subtype of a parent's end type the same with the
 * switch on or off. The save door read the entity ancestors with the space's own switch: with RDF off no type has an ancestor, so a sub-label
 * whose end is a subtype of its parent's was refused when the space switched RDF off, which Q-1069 says is never refused; and the readings memo
 * (keyed by the schema's fingerprint, which leaves the switch out) shared one entry between two spaces of one schema and different switches.
 *
 * ## The rows
 *
 * - The save refusal (`typeSchemasRefusal`) accepts a sub-label under a subtype end with the switch on, off, and moving from on to off.
 * - The same sub-label with an end that is no subtype of the parent's is refused with RDF on and off.
 * - The readings memo reads the hierarchy alike for an owner with RDF on and off, and one fingerprint answers one reading.
 *
 * Run: node --test testing/standalone/a-label-hierarchy-is-judged-the-same-with-rdf-on-or-off.test.js   (after the schema and server builds)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

const RESERVED = new Set(['supersedes']);
const ENTITIES = { Animal: {}, Dog: { subTypeOf: ['Animal'] }, Place: {} };
const edges = (livesInFrom) => ({
  locatedIn: { endpoints: { from: ['Animal'], to: ['Place'] } },
  livesIn: { subLabelOf: ['locatedIn'], endpoints: { from: [livesInFrom], to: ['Place'] } },
});
const SWITCHES = [['on', { before: true, after: true }], ['off', { before: false, after: false }], ['moving off', { before: true, after: false }]];

let schema, memo;
before(async () => {
  schema = await import('../../schema/dist/internal.js');
  memo = await import('../../server/dist/spaces/schema-closure-memo.js');
});

describe('a sub-label whose end is a subtype of its parent\'s end is accepted whatever the RDF switch says', () => {
  for (const [name, rdf] of SWITCHES) {
    it(`RDF ${name}: accepted`, () => {
      const typeSchemas = { entity: ENTITIES, edge: edges('Dog') };
      const refusal = schema.typeSchemasRefusal(typeSchemas, { library: [], reserved: RESERVED, after: typeSchemas, before: { entity: ENTITIES }, rdf });
      assert.equal(refusal, null, `refused: ${refusal?.message}`);
    });
    it(`RDF ${name}: an end that is no subtype is refused`, () => {
      const typeSchemas = { entity: { ...ENTITIES, Cat: {} }, edge: edges('Cat') };
      const refusal = schema.typeSchemasRefusal(typeSchemas, { library: [], reserved: RESERVED, after: typeSchemas, before: { entity: ENTITIES }, rdf });
      assert.ok(refusal?.causes?.labels?.some(c => c.reason === 'endpoints-outside-parent'), `accepted: ${JSON.stringify(refusal)}`);
    });
  }
});

describe('the readings of a hierarchy do not depend on the RDF switch', () => {
  const owner = (enabled) => ({ typeSchemas: { entity: ENTITIES, edge: edges('Dog') }, rdf: { enabled } });
  for (const enabled of [true, false]) {
    it(`an owner with RDF ${enabled ? 'on' : 'off'} reads the sub-label under its parent`, () => {
      const o = owner(enabled);
      const readings = memo.labelReadingsOfEdgeTypes(o.typeSchemas.edge, o);
      assert.deepEqual([...readings.readingOf('locatedIn')], ['livesIn', 'locatedIn'], `ignored: ${readings.ignored.join(', ')}`);
    });
    it(`a write's readings for fingerprint fp-${enabled} (RDF ${enabled ? 'on' : 'off'}) read it too`, () => {
      const readings = memo.labelReadingsFor({ meta: owner(enabled), stamp: { fp: `fp-r1-${enabled}` } });
      assert.deepEqual([...readings.readingOf('locatedIn')], ['livesIn', 'locatedIn']);
    });
  }
  it('one fingerprint answers one reading, whichever switch asks first', () => {
    const a = memo.labelReadingsFor({ meta: owner(false), stamp: { fp: 'fp-r1-shared' } });
    const b = memo.labelReadingsFor({ meta: owner(true), stamp: { fp: 'fp-r1-shared' } });
    assert.equal(a, b);
    assert.deepEqual([...b.readingOf('locatedIn')], ['livesIn', 'locatedIn']);
  });
});
