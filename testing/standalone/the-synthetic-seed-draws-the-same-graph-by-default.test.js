/**
 * The synthetic seeder, given no `types`, draws the graph it drew before `types` was added (Q-1061).
 *
 * ## What it prevents
 *
 * testing/_shared/synthetic-graph-seed.mjs gained a `types` option for the Data model bench's 120-type space. The graph-cloud bench and the
 * 20k size test pass none, and their budgets were set on the y-flows mix: a changed default would seed them another graph under the same name,
 * and a space reused from an earlier run would no longer match a fresh one. This seeds through a stub bulk door that records every call and
 * answers ids (no database, no instance), once with no `types` and once with `types: SYNTHETIC_TYPES`, and holds the two records equal, every
 * record's name, type and edges in call order.
 *
 * Run: node --test testing/standalone/the-synthetic-seed-draws-the-same-graph-by-default.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SYNTHETIC_TYPES, seedSyntheticGraph, syntheticTypeNames } from '../_shared/synthetic-graph-seed.mjs';

/** sha256 of every record the seeder at origin/main sent for SHAPE (name, type, edges, in call order). */
const MAIN_DIGEST = '2d871e36d89b1a72330fc192a62a541bccb9cf79c4baa347f275a2589b777944';

/** A bulk door that keeps what it was sent and answers each `$ref` with an id of its own. */
function recordingBulk() {
  const sent = [];
  const bulk = async (entities) => {
    sent.push(entities.map((e) => ({ name: e.name, type: e.type, edges: e.edges })));
    return { refs: Object.fromEntries(entities.map((e) => [e.$ref, { id: `id-${e.$ref}` }])) };
  };
  return { bulk, sent };
}

/** Records past the first group of calls, so later records carry edges: one call a group of 500. */
const SHAPE = { records: 1_200, inFlight: 1 };

describe('the synthetic seeder with no types', () => {
  it('draws the same records and edges as with the y-flows mix named', async () => {
    const byDefault = recordingBulk(), named = recordingBulk();
    const a = await seedSyntheticGraph(byDefault.bulk, SHAPE);
    const b = await seedSyntheticGraph(named.bulk, { ...SHAPE, types: SYNTHETIC_TYPES });
    assert.ok(a.edgeCount > 0, 'premise: the graph has edges');
    assert.equal(byDefault.sent.flat().length, SHAPE.records);
    assert.deepEqual(byDefault.sent, named.sent);
    assert.deepEqual(a, b);
  });

  it('draws, byte for byte, the graph main drew before `types` existed', async () => {
    // The digest of the seeder at origin/main (314e5db5b), before the `types` option, over this SHAPE: the two cases around this one compare
    // the seeder with itself, so a change to SYNTHETIC_TYPES or to the draw would pass them; this one holds the graph the budgets were set on.
    const { bulk, sent } = recordingBulk();
    await seedSyntheticGraph(bulk, SHAPE);
    assert.equal(createHash('sha256').update(JSON.stringify(sent)).digest('hex'), MAIN_DIGEST);
  });

  it('and the y-flows mix is what it draws: record i of type i mod 10, in the mix\'s order', async () => {
    const { bulk, sent } = recordingBulk();
    await seedSyntheticGraph(bulk, SHAPE);
    const types = sent.flat().map((r) => r.type);
    assert.deepEqual(types.slice(0, SYNTHETIC_TYPES.length), SYNTHETIC_TYPES);
    assert.ok(types.every((t, i) => t === SYNTHETIC_TYPES[i % SYNTHETIC_TYPES.length]));
  });
});

describe('syntheticTypeNames, the Data model bench\'s source of its 120 types (lens A3)', () => {
  it('draws 120 distinct names, the y-flows ten first and in their order', () => {
    const names = syntheticTypeNames(120);
    assert.equal(names.length, 120);
    assert.equal(new Set(names).size, 120, 'two types of the 120 share a name');
    assert.deepEqual(names.slice(0, SYNTHETIC_TYPES.length), SYNTHETIC_TYPES);
    assert.equal(names[SYNTHETIC_TYPES.length], 'Phase-2');
    assert.equal(names[SYNTHETIC_TYPES.length + 1], 'Gate-2');
    assert.deepEqual(syntheticTypeNames(SYNTHETIC_TYPES.length), SYNTHETIC_TYPES, 'a count of ten is not the y-flows mix itself');
  });

  it('refuses a count that is no positive whole number, so no bench is built on none or a fraction of a type', () => {
    for (const bad of [0, 1.5, -3, Number.NaN, '10', undefined]) assert.throws(() => syntheticTypeNames(bad), /positive integer/, `${String(bad)} was let through`);
    assert.equal(syntheticTypeNames(1).length, 1);
  });

  it('the seeder refuses an empty or missing list of types, and a list that is no array', async () => {
    const { bulk } = recordingBulk();
    for (const types of [[], 'Phase', null]) {
      await assert.rejects(seedSyntheticGraph(bulk, { ...SHAPE, types }), /non-empty list of type names/, `${JSON.stringify(types)} was let through`);
    }
  });
});
