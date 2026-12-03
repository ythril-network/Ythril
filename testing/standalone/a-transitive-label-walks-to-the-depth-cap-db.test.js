/**
 * A walk over transitive labels with no `maxDepth` walks to the depth cap, and says so (Q-766, D-75 row A2; bundle-274 design "Q-766 (A2)",
 * the Transitive and Answer bullets).
 *
 * ## The rule
 *
 * A label that declares `transitive: true` (Q-765) means "every step of the chain holds": `c0 partOf c1 partOf c2` says `c0 partOf c2`.
 * The closure is a walk, not a stored edge, so `graph_traverse` asked ONLY transitive labels (in every member of the call) and given no
 * `maxDepth` walks to the cap (10, the schema's maximum) instead of the default 3, and answers `transitiveDepth: true` so the caller knows
 * the depth was widened and why. `limit` and the hop budget still bound it (`limitReached`). An explicit `maxDepth` always wins, and a walk
 * that asks a label that is not transitive, or no label at all, keeps the default 3 and says nothing. An inverse name of a transitive label
 * reads transitive too (`hasPart` walks the chain from its other end).
 *
 * ## What each case would catch
 *
 * - the default: a handler that keeps 3 for a transitive walk stops at c3 (a chain of twelve answers four nodes).
 * - the answer: a widened walk that does not say `transitiveDepth: true` is a silent change of depth.
 * - `maxDepth` stated, a non-transitive label, a mix, no labels: a handler that widens whenever one label is transitive, or always.
 * - `limit`: a widened walk that ignores the node bound.
 * - the inverse name: a handler that asks the raw label's declaration and misses the inverse reading.
 * - the descriptions: `graph_traverse`'s `maxDepth` and `direction` say the transitive default and the inverse reading.
 *
 * Driven through `callTool`, the real dispatcher, as an MCP client reaches it.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-transitive-label-walks-to-the-depth-cap-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';

const skip = await mongoSkipReason();

const SUITE = 'transitivewalk';
const SPACE = 'tw-chain';
/** Twelve nodes in a chain: c0 → c1 → … → c11, once under `partOf` (transitive) and once under `next` (not). */
const CHAIN = Array.from({ length: 12 }, (_, i) => `eeeeeeee-0000-4000-8000-${String(i).padStart(12, '0')}`);
const node = (i) => CHAIN[i];
/** The nodes c0..cN, sorted: what a walk from c0 reaching depth N answers. */
const upTo = (n) => CHAIN.slice(0, n + 1).sort();

let door, callTool, ADMIN;

before(async () => {
  if (skip) return;
  door = await openPushDoor({
    suite: SUITE,
    spaces: [{ id: SPACE, label: SPACE, folders: [], meta: { suppressEmbeddings: true, typeSchemas: {
      edge: { partOf: { transitive: true, inverseOf: 'hasPart' }, next: {} },
    } } }],
  });
  ({ callTool } = await import('../../server/dist/mcp/call-tool.js'));
  const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
  ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
  await door.wipe(SPACE);
  await door.setCounter(SPACE, 100);
  await door.coll(SPACE, 'entities').insertMany(CHAIN.map((id, i) => build.entity(SPACE, id, 3, { name: `c${i}`, type: 'thing' })));
  await door.coll(SPACE, 'edges').insertMany(CHAIN.slice(1).flatMap((to, i) => [
    build.edge(SPACE, `tw-part-${i}`, 4, { from: node(i), to, label: 'partOf' }),
    build.edge(SPACE, `tw-next-${i}`, 4, { from: node(i), to, label: 'next' }),
  ]));
});

after(async () => { await door?.close(); });

async function traverse(args) {
  const caller = { rights: ADMIN, ip: '127.0.0.1', authMethod: 'pat', oidcSubject: null, transport: 'mcp', tokenId: 't', tokenLabel: 't' };
  const out = await callTool({ name: 'graph_traverse', args: { space: SPACE, includeChrono: false, ...args }, caller });
  const text = (out.result.content ?? []).map(c => c.text ?? '').join('\n');
  assert.notEqual(out.result.isError, true, `graph_traverse refused: ${text.slice(0, 400)}`);
  const body = out.result.structuredContent ?? {};
  return { body, ids: (body.nodes ?? []).map(n => n.id ?? n._id).sort(), text };
}

describe('a transitive walk with no maxDepth walks to the cap and says so', { skip }, () => {
  it('partOf with no maxDepth reaches c10 (depth 10, the cap), not c11, and answers transitiveDepth: true', async () => {
    const r = await traverse({ startId: node(0), edgeLabels: ['partOf'] });
    assert.deepEqual(r.ids, upTo(10), `the walk stopped short of the cap: ${r.text.slice(0, 300)}`);
    assert.equal(r.body.transitiveDepth, true, 'the walk was widened and did not say so');
  });

  it('the inverse name of a transitive label reads transitive: hasPart from c11 walks back to c1', async () => {
    const r = await traverse({ startId: node(11), edgeLabels: ['hasPart'] });
    assert.deepEqual(r.ids, CHAIN.slice(1).sort(), `the inverse name did not walk the chain: ${r.text.slice(0, 300)}`);
    assert.equal(r.body.transitiveDepth, true);
  });

  it('limit still bounds a widened walk: limit 5 answers five nodes, limitReached and transitiveDepth', async () => {
    const r = await traverse({ startId: node(0), edgeLabels: ['partOf'], limit: 5 });
    assert.deepEqual(r.ids, upTo(4));
    assert.equal(r.body.limitReached, true);
    assert.equal(r.body.transitiveDepth, true);
  });
});

describe('every other walk keeps the depth it was given, and says nothing', { skip }, () => {
  for (const [name, args, depth] of [
    ['an explicit maxDepth wins over the transitive default', { edgeLabels: ['partOf'], maxDepth: 2 }, 2],
    ['a label that is not transitive keeps the default 3', { edgeLabels: ['next'] }, 3],
    ['a transitive label asked beside one that is not keeps the default 3', { edgeLabels: ['partOf', 'next'] }, 3],
    ['no edgeLabels keeps the default 3', {}, 3],
  ]) {
    it(name, async () => {
      const r = await traverse({ startId: node(0), ...args });
      assert.deepEqual(r.ids, upTo(depth), r.text.slice(0, 300));
      assert.equal(r.body.transitiveDepth, undefined, 'a walk at its stated or default depth claims it was widened');
    });
  }
});

describe('graph_traverse says the transitive default and the inverse reading', { skip }, () => {
  it('maxDepth names the transitive default; direction names the inverse reading', async () => {
    const { graph_traverseTool } = await import('../../server/dist/mcp/tools/edge.js');
    const schema = graph_traverseTool.inputSchema({ requiredSpace: { type: 'string' }, optionalSpace: { type: 'string' } });
    assert.match(schema.properties.maxDepth.description, /transitive/i, 'maxDepth does not say a transitive walk goes to the cap');
    assert.match(schema.properties.maxDepth.description, /transitiveDepth/);
    assert.match(schema.properties.direction.description, /inverse/i, 'direction does not say how an inverse name reads');
  });
});
