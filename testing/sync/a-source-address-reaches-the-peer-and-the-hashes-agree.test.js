/**
 * A record's source addresses reach the peer and the two space hashes agree (Q-967, design §5 T7, D9).
 *
 * ## The defect it prevents
 *
 * `sourceAddresses` is hashed (`brain/merkle.ts` hashes every field `DERIVED_FIELDS` does not name), so a member that dropped it on arrival would
 * differ from the writer for ever: a `MERKLE_DIVERGENCE` every cycle for a space where nothing is wrong. Declared on the four `Incoming*` schemas,
 * it lands on the peer as written, and the roots agree.
 *
 * ## What this spec holds
 *
 * - A file imported on A: the record lands on B with the same `sourceAddresses`, and the two merkle roots of the space are equal.
 * - Two copies of one record at one seq, A holding the addresses and B lacking them (planted through each instance's sync door): B takes the
 *   addresses, no fork is made, and the roots agree (the equal-seq fill of the third fix round, finding 8).
 *
 * Run: the sync suite (the A/B/C stack), `npm run test:sync`.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'url';
import { INSTANCES, req, patch, get, post, getInstanceId, createTestSpace, mirroredNetwork, syncUntil, readCollection, readRecord } from './helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIGS = path.join(__dirname, 'configs');
const RUN = Date.now();
const SOURCE = 'http://bsbm.example.org/instances/Product1';

let tokenA, tokenB, space, network;

const rootOn = async (base, token, id) => (await get(base, token, `/api/sync/merkle?spaceId=${encodeURIComponent(id)}`)).body?.root;
const entitiesOn = async (base, token, id) => (await readCollection(base, token, id, 'entities', { filter: { name: 'Alpha' }, limit: 5 })).results ?? [];
const listOf = (rows) => rows;

before(async () => {
  tokenA = fs.readFileSync(path.join(CONFIGS, 'a', 'token.txt'), 'utf8').trim();
  tokenB = fs.readFileSync(path.join(CONFIGS, 'b', 'token.txt'), 'utf8').trim();
});

after(async () => {
  await network?.remove?.();
  await space?.remove?.();
});

describe('a source address reaches the peer, and the space hashes agree', () => {
  before(async () => {
    space = await createTestSpace('srcaddr', [[INSTANCES.a, tokenA], [INSTANCES.b, tokenB]]);
    const base = `https://srcaddr-${RUN}.example.org/ld/${space.id}/`;
    for (const [inst, token] of [[INSTANCES.a, tokenA], [INSTANCES.b, tokenB]]) {
      const r = await patch(inst, token, `/api/spaces/${space.id}`, {
        meta: { validationMode: 'warn', typeSchemas: { entity: { product: {} } }, rdf: { enabled: true, base, vocab: `${base}vocab/` } },
      });
      assert.ok(r.status < 300, `RDF on for ${inst}: ${r.status} ${JSON.stringify(r.body)}`);
    }
    network = await mirroredNetwork({ label: `srcaddr-${RUN}`, spaces: [space.id], a: [INSTANCES.a, tokenA], b: [INSTANCES.b, tokenB], merkle: true });
  });

  it('a record imported on A reaches B with its source address, and the roots agree', async () => {
    const meta = (await get(INSTANCES.a, tokenA, `/api/spaces/${space.id}/meta`)).body;
    const vocab = meta?.rdf?.vocab;
    assert.ok(typeof vocab === 'string', `A's space has RDF on: ${JSON.stringify(meta?.rdf)}`);
    const turtle = `<${SOURCE}> a <${vocab}entity/product> ; <http://www.w3.org/2000/01/rdf-schema#label> "Alpha" .\n`;
    const imported = await req(INSTANCES.a, tokenA, `/api/brain/spaces/${space.id}/import/rdf`, { method: 'POST', headers: { 'Content-Type': 'text/turtle' }, body: turtle });
    assert.equal(imported.status, 200, `import on A: ${imported.status} ${JSON.stringify(imported.body ?? imported.text).slice(0, 400)}`);
    await syncUntil(INSTANCES.b, tokenB, network.networkId, async () => {
      const on = listOf(await entitiesOn(INSTANCES.b, tokenB, space.id)).find(e => e.name === 'Alpha');
      return Array.isArray(on?.sourceAddresses) && on.sourceAddresses.includes(SOURCE);
    }, 'the imported record reaches B with its source address');
    const onA = listOf(await entitiesOn(INSTANCES.a, tokenA, space.id)).find(e => e.name === 'Alpha');
    const onB = listOf(await entitiesOn(INSTANCES.b, tokenB, space.id)).find(e => e.name === 'Alpha');
    assert.deepEqual(onB.sourceAddresses, onA.sourceAddresses);
    assert.equal(await rootOn(INSTANCES.b, tokenB, space.id), await rootOn(INSTANCES.a, tokenA, space.id), 'the two space hashes agree');
  });

  /** One entity at seq 5 stored through an instance's own sync door, the one door that keeps an author and a seq as sent. */
  async function plant(base, token, id, authorId, extra) {
    const now = new Date().toISOString();
    const r = await post(base, token, `/api/sync/batch-upsert?spaceId=${space.id}`, {
      entities: [{ _id: id, spaceId: space.id, name: 'Equal seq', type: 'product', tags: [], properties: {}, author: { instanceId: authorId, instanceLabel: authorId }, createdAt: now, updatedAt: now, seq: 5, ...extra }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body?.entities?.upserted, 1, `the fixture entity was not stored: ${JSON.stringify(r.body)}`);
  }
  const addressesOn = async (base, token, id) => (await readRecord(base, token, space.id, 'entities', id)).body?.sourceAddresses;

  it('A holds the addresses and B lacks them at one seq: after the cycle B holds them, both bodies agree, and the space hashes agree', async () => {
    const id = `eq-src-${RUN}`;
    await plant(INSTANCES.a, tokenA, id, getInstanceId('ythril-a'), { sourceAddresses: [SOURCE] });
    await plant(INSTANCES.b, tokenB, id, getInstanceId('ythril-a'), {});
    await syncUntil(INSTANCES.b, tokenB, network.networkId, async () => {
      const onB = await addressesOn(INSTANCES.b, tokenB, id);
      return Array.isArray(onB) && onB.includes(SOURCE) && (await rootOn(INSTANCES.b, tokenB, space.id)) === (await rootOn(INSTANCES.a, tokenA, space.id));
    }, 'the member lacking the addresses takes them, and both space hashes agree', {
      timeoutMs: 40_000,
      onTimeout: async () => JSON.stringify({ a: await addressesOn(INSTANCES.a, tokenA, id), b: await addressesOn(INSTANCES.b, tokenB, id) }),
    });
    assert.deepEqual(await addressesOn(INSTANCES.b, tokenB, id), [SOURCE]);
    assert.deepEqual(await addressesOn(INSTANCES.a, tokenA, id), [SOURCE], 'the holding member kept them');
    const forks = (await readCollection(INSTANCES.b, tokenB, space.id, 'entities', { filter: { forkOf: id }, limit: 5 })).results ?? [];
    assert.equal(forks.length, 0, 'a fork was made over a field nobody edited');
  });
});
