/**
 * Between real instances: two members whose usual unit for one quantity differs hold different converted values for the same record
 * (`_converted`, Q-992), and their space hashes still agree.
 *
 * ## The scenario
 *
 * Each member gives the space its own type before the network exists (as `a-record-keeps-its-writers-schema-fingerprint` does), so each
 * is its own variation: on A `Box.weight` is a quantity in kg, on B the same property is a quantity in g. A writes a box of 300 g. After
 * the cycle A holds `_converted.weight` 0.3 and B holds 300, each by its own table and its own usual unit, and `GET /api/sync/merkle`
 * agrees on both: the converted value is local, so it is no part of the record hash and never crosses.
 *
 * Seen red: on 2ae64541e no member stores `_converted` (the first assertion names A's missing value). Run by the lead in the Full run.
 *
 * Run:  node --test testing/sync/members-agree-while-their-converted-values-differ.test.js
 * Pre-requisite: npm run test:up:rebuild (the A/B stack, built from this tree), which runs testing/sync/setup.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'url';
import { INSTANCES, post, get, patch, createTestSpace, mirroredNetwork, syncUntil } from './helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIGS = path.join(__dirname, 'configs');
const RUN = Date.now();

let tokenA, tokenB, space, net;

const boxIn = (unit) => ({ entity: { Box: { propertySchemas: { weight: { type: 'number', carries: { kind: 'quantity', unit } } } } } });
/**
 * Validation `warn`, not the strict default: a strict space refuses the companion key `weight@unit` ("Not declared on this type") until Q-993
 * (bundle-389) exempts companions from the undeclared-property check. This test is about the converted value, not about that refusal; once Q-993
 * has merged the spaces may go back to strict.
 */
const META = (unit) => ({ typeSchemas: boxIn(unit), validationMode: 'warn' });
const rootOf = async (base, token) => (await get(base, token, `/api/sync/merkle?spaceId=${encodeURIComponent(space.id)}`)).body?.root;

/** The stored `_converted` of one entity, read in the member's own database: no answer carries it, by design. */
function convertedOn(member, id) {
  const js = `const d = db.getCollection(${JSON.stringify(`${space.id}_entities`)}).findOne({ _id: ${JSON.stringify(id)} }); print(JSON.stringify(d ? (d._converted ?? null) : 'absent'))`;
  const out = execFileSync('docker', ['exec', `ythril-mongo-${member}`, 'mongosh', '-u', 'ythril', '-p', 'ythril-test-pw',
    '--authenticationDatabase', 'admin', '--quiet', 'ythril', '--eval', js], { encoding: 'utf8' });
  return JSON.parse(out.trim().split('\n').at(-1));
}

describe('members agree on the space hash while their converted values differ', () => {
  before(async () => {
    tokenA = fs.readFileSync(path.join(CONFIGS, 'a', 'token.txt'), 'utf8').trim();
    tokenB = fs.readFileSync(path.join(CONFIGS, 'b', 'token.txt'), 'utf8').trim();
    space = await createTestSpace('converted', [[INSTANCES.a, tokenA], [INSTANCES.b, tokenB]]);
    const a = await patch(INSTANCES.a, tokenA, `/api/spaces/${space.id}`, { meta: META('kg') });
    assert.ok(a.status < 300, `own type on A: ${a.status} ${JSON.stringify(a.body)}`);
    const b = await patch(INSTANCES.b, tokenB, `/api/spaces/${space.id}`, { meta: META('g') });
    assert.ok(b.status < 300, `own type on B: ${b.status} ${JSON.stringify(b.body)}`);
    net = await mirroredNetwork({ label: `converted-${RUN}`, spaces: [space.id], a: [INSTANCES.a, tokenA], b: [INSTANCES.b, tokenB], merkle: true });
  });

  after(async () => {
    await net?.remove();
    await space?.remove();
  });

  it('A holds 0.3 kg, B holds 300 g, and the roots agree', async () => {
    const r = await post(INSTANCES.a, tokenA, `/api/brain/spaces/${space.id}/entities`, {
      name: `Crate ${RUN}`, type: 'Box', properties: { weight: 300, 'weight@unit': 'g' },
    });
    assert.ok(r.status < 300, `the entity was not written on A: ${r.status} ${JSON.stringify(r.body)}`);
    const id = r.body?._id ?? r.body?.entity?._id;
    assert.ok(id, `no id in A's answer: ${JSON.stringify(r.body)}`);
    assert.deepEqual(convertedOn('a', id), { weight: 0.3 }, 'A stored no converted value in its own usual unit');

    await syncUntil(INSTANCES.a, tokenA, net.networkId, async () => convertedOn('b', id) !== 'absent'
      && (await rootOf(INSTANCES.a, tokenA)) === (await rootOf(INSTANCES.b, tokenB)), 'B to hold the box and the roots to agree', {
      timeoutMs: 40_000,
      onTimeout: async () => JSON.stringify({ a: convertedOn('a', id), b: convertedOn('b', id), roots: [await rootOf(INSTANCES.a, tokenA), await rootOf(INSTANCES.b, tokenB)] }),
    });

    assert.deepEqual(convertedOn('b', id), { weight: 300 }, 'B holds A\'s value, or none, rather than its own in g');
    assert.deepEqual(convertedOn('a', id), { weight: 0.3 }, 'A\'s value changed across the cycle');
    assert.equal(await rootOf(INSTANCES.a, tokenA), await rootOf(INSTANCES.b, tokenB), 'the space hashes differ over a local value');
  });
});
