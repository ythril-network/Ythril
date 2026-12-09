/**
 * The end types of a row stored under an inverse name are turned by one helper, `endTypesAsDeclared` (bundle-277, Q-1099, finding Q5 = R5;
 * design F11, amendment A32): the validator (`validateEdge`) and the page planner (`resolveEdgeEndsOfPage`) ask it, and the lint
 * `an-edge-spelling-is-turned-only-in-its-reading-modules` keeps a hand-made swap out of them.
 *
 * ## The rule
 *
 * - A `flipped` reading exchanges `fromType` and `toType`; any other reading returns the ends as they are.
 * - An end the caller did not look at (absent) stays absent after the exchange, and a resolved untyped end (`null`) stays `null`: the two are
 *   different answers (`ResolvedEdgeEnds` says why).
 * - Every other field of the ends (the counts and flags the planner carries) is kept.
 * - Exchanging twice gives the ends back; `declaredLabelOf` is the reading's stored label for an inverse name and the label itself otherwise.
 *
 * ## Seen red
 *
 * Expected before the helper exists: `schema/dist/internal.js does not export endTypesAsDeclared`.
 *
 * Run: npm run build in schema/, then node --test testing/standalone/the-end-types-of-an-inverse-name-row-turn-in-one-helper.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as pkg from '../../schema/dist/internal.js';

const { endTypesAsDeclared, declaredLabelOf, labelReadings } = pkg;
const readings = labelReadings?.({ owns: { inverseOf: 'ownedBy' }, knows: {} });

describe('the end types of an inverse-name row turn in one helper', () => {
  it('the helper and its sibling are exported', () => {
    assert.equal(typeof endTypesAsDeclared, 'function', 'schema/dist/internal.js does not export endTypesAsDeclared');
    assert.equal(typeof declaredLabelOf, 'function', 'schema/dist/internal.js does not export declaredLabelOf');
  });

  it('a flipped reading exchanges the two types, a plain one keeps them, an absent end stays absent and null stays null', () => {
    const ends = { fromType: 'pet', toType: 'person', functionalCount: 2 };
    assert.deepEqual(endTypesAsDeclared(ends, true), { fromType: 'person', toType: 'pet', functionalCount: 2 }, 'the two types were not exchanged, or another field was lost');
    assert.equal(endTypesAsDeclared(ends, false), ends, 'a reading that is not flipped changed the ends');
    assert.deepEqual(endTypesAsDeclared({ fromType: 'pet' }, true), { toType: 'pet' }, 'an end not looked at came back as looked at');
    assert.deepEqual(endTypesAsDeclared({ fromType: null, toType: 'person' }, true), { fromType: 'person', toType: null }, 'an untyped end was lost');
    assert.deepEqual(endTypesAsDeclared({}, true), {}, 'ends nothing was looked at gained a type');
  });

  it('exchanging twice gives the ends back', () => {
    const ends = { fromType: 'pet', toType: 'person', n: 1 };
    assert.deepEqual(endTypesAsDeclared(endTypesAsDeclared(ends, true), true), ends);
  });

  it('declaredLabelOf names the stored label for an inverse name and the label itself otherwise', () => {
    assert.ok(readings, 'schema/dist/internal.js does not export labelReadings');
    assert.equal(declaredLabelOf(readings.of('ownedBy'), 'ownedBy'), 'owns', 'an inverse name was not read as its stored label');
    assert.equal(declaredLabelOf(readings.of('owns'), 'owns'), 'owns');
    assert.equal(declaredLabelOf(readings.of('unknown'), 'unknown'), 'unknown');
    assert.equal(declaredLabelOf(undefined, undefined), undefined);
  });
});
