/**
 * A peer's meta whose edge-label declarations contradict each other is READ, with the contradicting fields dropped and named (Q-765).
 *
 * ## What it prevents
 *
 * A known field that is wrong refuses a layer whole in the strict body (decision 10). An inverse that is also symmetric, or a transitive
 * functional label, is such a field, so a peer layer carrying one would leave this member with no schema at all for that space, its other
 * types and its posture with it. And a cross-label contradiction (two labels claiming one inverse name) that the body does not refuse would
 * be stored and read two ways. So the tolerant reader (`readPeerMeta`) drops exactly the refused FIELDS before the strict parse, keeps the
 * rest of each type, and names each drop `edge:<label>.<field>` so the arrival doors can log it.
 *
 * ## What holds
 *
 * - For each case of the contradiction table: `readPeerMeta` answers `ok`, the refused fields are gone and named in `contradictory`, every
 *   other field of the type (and every other type) is kept.
 * - The result does not depend on the order the keys arrived in: every claimant of a twice-claimed name is dropped.
 * - A meta with no contradiction is read unchanged and names nothing.
 *
 * Run: node --test testing/standalone/an-arriving-contradiction-is-dropped-and-named.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let readPeerMeta;
before(async () => { ({ readPeerMeta } = await import('../../schema/dist/internal.js')); });

/** name, edge map as it arrives, the drops it must name, the map it must be read as. */
const CASES = [
  ['inverse plus symmetric', { owns: { inverseOf: 'ownedBy', symmetric: true, description: 'kept' } },
    ['edge:owns.symmetric'], { owns: { inverseOf: 'ownedBy', description: 'kept' } }],
  ['transitive plus functional', { partOf: { transitive: true, functional: true, description: 'kept' } },
    ['edge:partOf.transitive'], { partOf: { functional: true, description: 'kept' } }],
  ['inverse names itself', { knows: { inverseOf: 'knows', description: 'kept' } },
    ['edge:knows.inverseOf'], { knows: { description: 'kept' } }],
  ['symmetric, unequal endpoints', { knows: { symmetric: true, endpoints: { from: ['Person'], to: ['Pet'] } } },
    ['edge:knows.symmetric'], { knows: { endpoints: { from: ['Person'], to: ['Pet'] } } }],
  ['inverse names an existing label', { owns: { inverseOf: 'ownedBy', functional: true }, ownedBy: { description: 'kept' } },
    ['edge:owns.inverseOf'], { owns: { functional: true }, ownedBy: { description: 'kept' } }],
  ['claimed by two labels', { owns: { inverseOf: 'heldBy' }, keeps: { inverseOf: 'heldBy' }, plain: {} },
    ['edge:keeps.inverseOf', 'edge:owns.inverseOf'], { owns: {}, keeps: {}, plain: {} }],
  ['inverse names a server-written label', { supersededBy: { inverseOf: 'supersedes', description: 'kept' } },
    ['edge:supersededBy.inverseOf'], { supersededBy: { description: 'kept' } }],
  // Q-773 (D-75 C1): the inverse-functional rows of the one table drop the field it names, as bundle-274's rows do.
  ['inverse-functional plus symmetric', { knows: { symmetric: true, inverseFunctional: true, description: 'kept' } },
    ['edge:knows.inverseFunctional'], { knows: { symmetric: true, description: 'kept' } }],
  ['transitive plus inverse-functional', { partOf: { transitive: true, inverseFunctional: true, description: 'kept' } },
    ['edge:partOf.transitive'], { partOf: { inverseFunctional: true, description: 'kept' } }],
  ['functional on an inverse name', { keeps: { inverseOf: 'keptBy', description: 'kept' }, keptBy: { functional: true } },
    ['edge:keeps.inverseOf'], { keeps: { description: 'kept' }, keptBy: { functional: true } }],
];

/** The labels the server writes itself, handed in as the arrival doors hand theirs. */
const RESERVED = new Set(['supersedes']);
const read = (meta) => readPeerMeta(meta, { reserved: RESERVED });
const peerMeta = (edge) => ({ purpose: 'p', typeSchemas: { entity: { Person: { description: 'a person' } }, edge } });

describe('an arriving contradiction is dropped field by field and named, and the layer is read', () => {
  for (const [name, edge, dropped, kept] of CASES) {
    it(name, () => {
      const out = read(peerMeta(structuredClone(edge)));
      assert.equal(out.ok, true, `the layer was refused: ${out.message}`);
      assert.deepEqual([...(out.contradictory ?? [])].sort(), [...dropped].sort(), 'the dropped fields are not named as they were dropped');
      assert.deepEqual(out.meta.typeSchemas.edge, kept);
      assert.deepEqual(out.meta.typeSchemas.entity, { Person: { description: 'a person' } }, 'another kind was touched');
      assert.equal(out.meta.purpose, 'p');
    });
  }

  it('the result is the same whatever order the keys arrived in', () => {
    const a = read(peerMeta({ owns: { inverseOf: 'heldBy' }, keeps: { inverseOf: 'heldBy' } }));
    const b = read(peerMeta({ keeps: { inverseOf: 'heldBy' }, owns: { inverseOf: 'heldBy' } }));
    assert.equal(a.ok && b.ok, true);
    assert.deepEqual(a.meta.typeSchemas.edge.owns, b.meta.typeSchemas.edge.owns);
    assert.deepEqual(a.meta.typeSchemas.edge.keeps, b.meta.typeSchemas.edge.keeps);
    assert.deepEqual([...a.contradictory].sort(), [...b.contradictory].sort());
  });

  it('a meta with valid declarations is read unchanged and names nothing', () => {
    const edge = { owns: { inverseOf: 'ownedBy', transitive: false }, knows: { symmetric: true, transitive: true } };
    const out = read(peerMeta(structuredClone(edge)));
    assert.equal(out.ok, true, out.message);
    assert.deepEqual(out.contradictory, []);
    assert.deepEqual(out.meta.typeSchemas.edge, edge);
  });

  it('the names a contradiction drops are bounded and clean, as every other name from a peer is (A4): a name within the bound is carried whole (the bound itself is the count, below)', () => {
    const label = 'x'.repeat(100);
    const out = read(peerMeta({ [label]: { inverseOf: label } }));
    assert.equal(out.ok, true, out.message);
    assert.ok(out.contradictory.length >= 1, 'the contradiction was not named');
    for (const name of out.contradictory) {
      assert.equal(name, `edge:${label}.inverseOf`, 'a name was cut or changed that needs neither');
    }
  });

  it('five hundred contradicting labels are named up to the bound and counted beyond it (A4)', () => {
    const edge = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`l${i}`, { inverseOf: `l${i}` }]));
    const out = read(peerMeta(edge));
    assert.equal(out.ok, true, out.message);
    assert.ok(out.contradictory.length < 500, `all ${out.contradictory.length} dropped names were carried`);
  });

  it('the peer\'s object is not changed by the read', () => {
    const sent = peerMeta({ owns: { inverseOf: 'ownedBy', symmetric: true } });
    const copy = structuredClone(sent);
    read(sent);
    assert.deepEqual(sent, copy);
  });
});
