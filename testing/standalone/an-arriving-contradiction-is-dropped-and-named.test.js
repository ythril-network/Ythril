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
  // Q-778 (design c, A7): a label hierarchy's contradictions a layer holds alone drop the field the table names.
  ['sub-label of itself', { selfish: { subLabelOf: ['selfish'], description: 'kept' } },
    ['edge:selfish.subLabelOf'], { selfish: { description: 'kept' } }],
  ['equivalent of itself', { selfish: { equivalentLabel: ['selfish'], description: 'kept' } },
    ['edge:selfish.equivalentLabel'], { selfish: { description: 'kept' } }],
  ['a ring of sub-labels', { ringA: { subLabelOf: ['ringB'] }, ringB: { subLabelOf: ['ringA'] }, plain: {} },
    ['edge:ringA.subLabelOf', 'edge:ringB.subLabelOf'], { ringA: {}, ringB: {}, plain: {} }],
  ['a sub-label of sameAs', { mirrors: { subLabelOf: ['sameAs'], description: 'kept' } },
    ['edge:mirrors.subLabelOf'], { mirrors: { description: 'kept' } }],
  ['an equivalent of differentFrom', { distinct: { equivalentLabel: ['differentFrom'], description: 'kept' } },
    ['edge:distinct.equivalentLabel'], { distinct: { description: 'kept' } }],
  ['a sub-label with an endpoint outside the parent\'s', { locatedIn: { endpoints: { from: ['Person'], to: ['Place'] } },
    livesIn: { subLabelOf: ['locatedIn'], endpoints: { from: ['Pet'], to: ['Place'] } } },
  ['edge:livesIn.subLabelOf'], { locatedIn: { endpoints: { from: ['Person'], to: ['Place'] } }, livesIn: { endpoints: { from: ['Pet'], to: ['Place'] } } }],
];

/**
 * Q-778 (A6): the contradictions named at both labels or at a pair whose plan does not settle which field goes. The layer is read, what is
 * dropped is a field of the row's labels and named, what is left has no issue, and the row's labels and their other fields stay.
 */
const SETTLED_EITHER_WAY = [
  ['a sub-label of a functional label', { spouseOf: { functional: true, description: 'kept' }, partner: { subLabelOf: ['spouseOf'], description: 'kept' } }],
  ['an equivalent of an inverse-functional label', { employerOf: { inverseFunctional: true, description: 'kept' }, hires: { equivalentLabel: ['employerOf'], description: 'kept' } }],
  ['an equivalent of a symmetric label that is not', { knows: { symmetric: true, description: 'kept' }, pal: { equivalentLabel: ['knows'], description: 'kept' } }],
  ['an equivalent of a transitive label that is not', { partOf: { transitive: true, description: 'kept' }, within: { equivalentLabel: ['partOf'], description: 'kept' } }],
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

  for (const [name, edge] of SETTLED_EITHER_WAY) {
    it(`${name}: a field of the pair goes and is named, no issue is left, and the rest stays`, async () => {
      const { labelDeclarationIssues } = await import('../../schema/dist/internal.js');
      const out = read(peerMeta(structuredClone(edge)));
      assert.equal(out.ok, true, `the layer was refused: ${out.message}`);
      const places = Object.entries(edge).flatMap(([label, def]) => Object.keys(def).filter(k => k !== 'description').map(f => `edge:${label}.${f}`));
      assert.ok(out.contradictory.length > 0, 'nothing was dropped');
      assert.deepEqual(out.contradictory.filter(p => !places.includes(p)), [], 'a name was dropped that is no field of the pair');
      assert.deepEqual(labelDeclarationIssues(out.meta.typeSchemas.edge, RESERVED), [], 'the layer was read with the contradiction in it');
      for (const [label, def] of Object.entries(edge)) {
        const kept = out.meta.typeSchemas.edge[label];
        assert.equal(kept?.description, 'kept', `${label} lost its other fields`);
        for (const [field, value] of Object.entries(def)) {
          if (!out.contradictory.includes(`edge:${label}.${field}`)) assert.deepEqual(kept[field], value, `${label}.${field} was changed though not named`);
        }
      }
    });
  }

  // Q-778 (A7): sub-label-missing is not a layer's to judge: the parent may come with another layer or the own definitions.
  it('a sub-label or an equivalent whose target is in another layer is kept, and nothing is named', () => {
    const edge = { owns: { subLabelOf: ['relatedTo'], description: 'kept' }, acquaintedWith: { equivalentLabel: ['knows'] } };
    const out = read(peerMeta(structuredClone(edge)));
    assert.equal(out.ok, true, out.message);
    assert.deepEqual(out.contradictory, [], 'a target this layer does not hold was dropped at arrival');
    assert.deepEqual(out.meta.typeSchemas.edge, edge);
  });

  it('a valid hierarchy is read unchanged and names nothing', () => {
    const edge = { relatedTo: {}, owns: { subLabelOf: ['relatedTo'] }, holds: { subLabelOf: ['owns'] }, knows: { symmetric: true }, pal: { symmetric: true, equivalentLabel: ['knows'] } };
    const out = read(peerMeta(structuredClone(edge)));
    assert.equal(out.ok, true, out.message);
    assert.deepEqual(out.contradictory, []);
    assert.deepEqual(out.meta.typeSchemas.edge, edge);
  });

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
