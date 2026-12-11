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
import { SYNTHETIC_TYPES, seedSyntheticGraph } from '../_shared/synthetic-graph-seed.mjs';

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

  it('and the y-flows mix is what it draws: record i of type i mod 10, in the mix\'s order', async () => {
    const { bulk, sent } = recordingBulk();
    await seedSyntheticGraph(bulk, SHAPE);
    const types = sent.flat().map((r) => r.type);
    assert.deepEqual(types.slice(0, SYNTHETIC_TYPES.length), SYNTHETIC_TYPES);
    assert.ok(types.every((t, i) => t === SYNTHETIC_TYPES[i % SYNTHETIC_TYPES.length]));
  });
});
