/**
 * An edge label's hierarchy (`subLabelOf`, `equivalentLabel`, Q-778) reads as its closure: a label selects itself, its equivalents and every
 * sub-label of either, transitively, and a statement under a label also stands under every label above it (Q-778 plan, design b and d; A1, A12).
 *
 * ## What it prevents
 *
 * A traversal and a SPARQL pattern widen an asked label by `LabelReadings.readingOf`, and a stored statement answers as each of
 * `LabelReadings.superOf`. A reading that stops one step down the chain, forgets the equivalent of a sub-label, or loops on a ring answers
 * a walk with too few edges, or never returns. The closure is the type closure's own graph read over the label fields (A1), so a ring is
 * ignored and named as a type cycle is, and the label in it reads only itself.
 *
 * ## What holds, over one map that has every shape
 *
 * - A chain (relatedTo > owns > holds), a second child (relatedTo > knows), an equivalent of a sub-label (acquaintedWith == knows), a ring
 *   (ringA > ringB > ringA), a sub-label whose parent is no label (orphan > nowhere), and a plain label.
 * - `readingOf(L)` for every label of the map and an undeclared one: the label, its equivalents and every sub-label of either, sorted by
 *   code point; `[L]` for one with none.
 * - `superOf(L)` for every label: its ancestors and the equivalents of it and of each, without L; `[]` for none.
 * - Both places of the ring are named in `ignored` as `edge:<label>.subLabelOf`, and each ring label reads only itself.
 * - The answers do not depend on the order the keys were declared in.
 *
 * Seen red at 3794ee33b: `LabelReadings` has no `readingOf` and no `superOf`.
 *
 * Run: node --test testing/standalone/an-edge-label-hierarchy-reads-as-its-closure.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let schema;
before(async () => { schema = await import('../../schema/dist/internal.js'); });

const RESERVED = new Set(['supersedes']);

/** One edge map with every shape of the hierarchy. */
const MAP = Object.freeze({
  relatedTo: {},
  owns: { subLabelOf: ['relatedTo'] },
  holds: { subLabelOf: ['owns'] },
  knows: { subLabelOf: ['relatedTo'] },
  acquaintedWith: { equivalentLabel: ['knows'] },
  ringA: { subLabelOf: ['ringB'] },
  ringB: { subLabelOf: ['ringA'] },
  orphan: { subLabelOf: ['nowhere'] },
  plain: {},
});

/** label -> [readingOf, superOf]: every label of the map, and two it does not declare. */
const WANT = {
  relatedTo: [['acquaintedWith', 'holds', 'knows', 'owns', 'relatedTo'], []],
  owns: [['holds', 'owns'], ['relatedTo']],
  holds: [['holds'], ['owns', 'relatedTo']],
  knows: [['acquaintedWith', 'knows'], ['acquaintedWith', 'relatedTo']],
  acquaintedWith: [['acquaintedWith', 'knows'], ['knows', 'relatedTo']],
  ringA: [['ringA'], []],
  ringB: [['ringB'], []],
  orphan: [['orphan'], []],
  plain: [['plain'], []],
  nowhere: [['nowhere'], []],
  undeclared: [['undeclared'], []],
};

const reversedKeys = (m) => Object.fromEntries(Object.entries(m).reverse());

/** The readings of `map`, with the two answers this slice adds asserted present (read off the object, so the failure names the missing answer). */
function readingsOf(map) {
  const readings = schema.labelReadings(structuredClone(map), RESERVED);
  assert.equal(typeof readings.readingOf, 'function', 'LabelReadings answers no readingOf: a label hierarchy does not widen what a label reads');
  assert.equal(typeof readings.superOf, 'function', 'LabelReadings answers no superOf: a statement under a sub-label does not stand under its parent');
  return readings;
}

describe('an edge label hierarchy reads as its closure', () => {
  it('every label of the map has its test row, so a shape added to the map is answered for', () => {
    assert.deepEqual(Object.keys(MAP).filter(l => !Object.hasOwn(WANT, l)), []);
  });

  for (const [label, [reading, sup]] of Object.entries(WANT)) {
    it(`${label}: reads as [${reading.join(', ')}], stands under [${sup.join(', ')}]`, () => {
      const readings = readingsOf(MAP);
      assert.deepEqual([...readings.readingOf(label)], reading, `readingOf(${label})`);
      assert.deepEqual([...readings.superOf(label)], sup, `superOf(${label})`);
    });
  }

  it('a ring is ignored and both its places are named; each ring label reads only itself', () => {
    const readings = readingsOf(MAP);
    for (const place of ['edge:ringA.subLabelOf', 'edge:ringB.subLabelOf']) {
      assert.ok(readings.ignored.includes(place), `${place} is not named among the ignored: ${JSON.stringify(readings.ignored)}`);
    }
    assert.deepEqual([...readings.readingOf('ringA')], ['ringA']);
    assert.deepEqual([...readings.readingOf('ringB')], ['ringB']);
  });

  it('the answers do not depend on the order the labels were declared in', () => {
    const forward = readingsOf(MAP);
    const backward = readingsOf(reversedKeys(MAP));
    for (const label of Object.keys(WANT)) {
      assert.deepEqual([...backward.readingOf(label)], [...forward.readingOf(label)], `readingOf(${label}) in reversed order`);
      assert.deepEqual([...backward.superOf(label)], [...forward.superOf(label)], `superOf(${label}) in reversed order`);
    }
    assert.deepEqual([...backward.ignored].sort(), [...forward.ignored].sort());
  });

  it('a map with no hierarchy reads every label as itself, and the inverse-name readings are unchanged', () => {
    const readings = readingsOf({ owns: { inverseOf: 'ownedBy' }, knows: { symmetric: true } });
    for (const label of ['owns', 'knows', 'ownedBy']) {
      assert.deepEqual([...readings.readingOf(label)], [label], `readingOf(${label})`);
      assert.deepEqual([...readings.superOf(label)], [], `superOf(${label})`);
    }
    assert.equal(readings.of('ownedBy')?.stored, 'owns');
    assert.equal(readings.of('ownedBy')?.flipped, true);
  });
});
