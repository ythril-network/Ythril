/**
 * Integration: a space with the D-75 declarations round-trips through OWL over the live routes, by the project's driver
 * `scripts/owl-round-trip.mjs` (bundle-277, Q-777; design 4B, amendments A6, A31; interfaces §7).
 *
 * ## What it proves
 *
 * The driver reads the source space's schema (`GET /api/spaces/:id/schema-rdf`) and records (`GET /api/brain/spaces/:id/export/rdf?format=trig`),
 * imports both into an empty strict space with RDF on (`POST /api/brain/spaces/:id/import/rdf?schema=generate&from=declared,shacl&sourceBase=`
 * the source's base), polls the import (`GET .../import/rdf/:importId`) under a bound, and compares the meta, the records and the traversal
 * answers. This test holds that the comparison is equal for a space that declares an inverse name, a symmetric and a transitive label, a
 * sub-type, an equivalent and a disjoint type, and holds a sameAs edge and an edge written under its inverse name (stored turned round, A6:
 * the traversal answers must match for it too). The script's contract, chosen here (interfaces.md names none):
 *
 * - `owlRoundTrip({ instance, token, source, target, timeoutMs })` resolves `{ equal, differences }`, `differences` a list of texts;
 * - `node scripts/owl-round-trip.mjs --instance <url> --token-file <path> --source <id> --target <id>` exits 0 when equal and 1 naming each
 *   difference; without its arguments it prints its usage and exits 2.
 *
 * Its own checks beside the driver's: the target's schema holds the readings, and its edges are stored as the source's are, so an equal
 * that compared nothing cannot pass.
 *
 * ## Seen red
 *
 * Expected on 05fb57eb7: scripts/owl-round-trip.mjs does not exist.
 *
 * What it needs up: the integration stack (`npm run test:up`), with instance A built from this checkout.
 *
 * Run: node --test testing/integration/owl-round-trip.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { INSTANCES, post, patch, get, readCollection } from '../sync/helpers.js';
import { testChildEnv } from '../_shared/test-child-env.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'owl-round-trip.mjs');
const TOKEN_FILE = path.join(__dirname, '..', 'sync', 'configs', 'a', 'token.txt');
const RUN = Date.now();
const SOURCE = `owl-rt-src-${RUN}`;
const TARGET = `owl-rt-dst-${RUN}`;
const CLI_TARGET = `owl-rt-cli-${RUN}`;
const base = (s) => `https://rdf.example.org/ld/${s}/`;
const SCHEMA = {
  entity: {
    Person: { propertySchemas: { age: { type: 'number' } } }, Pet: {}, Cat: { subTypeOf: ['Pet'] }, Dog: { subTypeOf: ['Pet'] },
    Human: { equivalentTo: ['Person'] }, Robot: { disjointWith: ['Person'] },
  },
  edge: { owns: { inverseOf: 'ownedBy' }, marriedTo: { symmetric: true }, ancestorOf: { transitive: true } },
};

let token;
const made = [];
const ids = {};

async function createSpace(id, meta) {
  const sp = await post(INSTANCES.a, token, '/api/spaces', { id, label: id });
  assert.equal(sp.status, 201, `create ${id}: ${JSON.stringify(sp.body)}`);
  made.push(id);
  const on = await patch(INSTANCES.a, token, `/api/spaces/${id}`, { meta: { validationMode: 'strict', rdf: { enabled: true, base: base(id) }, ...meta } });
  assert.ok(on.status < 300, `RDF on ${id}: ${on.status} ${JSON.stringify(on.body)}`);
}

async function owlRoundTripOf() {
  const mod = await import('../../scripts/owl-round-trip.mjs').catch(() => ({}));
  assert.equal(typeof mod.owlRoundTrip, 'function', 'scripts/owl-round-trip.mjs does not export owlRoundTrip');
  return mod.owlRoundTrip;
}

before(async () => {
  token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  await createSpace(SOURCE, { typeSchemas: SCHEMA });
  await createSpace(TARGET, {});
  await createSpace(CLI_TARGET, {});
  const P = async (rest, body) => {
    const r = await post(INSTANCES.a, token, `/api/brain/spaces/${SOURCE}${rest}`, body);
    assert.ok(r.status < 300 && r.body?._id, `${rest}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body._id;
  };
  ids.ada = await P('/entities', { name: 'Ada', type: 'Person', properties: { age: 36 } });
  ids.adaTwo = await P('/entities', { name: 'Ada two', type: 'Human' });
  ids.bob = await P('/entities', { name: 'Bob', type: 'Person' });
  ids.fluffy = await P('/entities', { name: 'Fluffy', type: 'Cat' });
  ids.rex = await P('/entities', { name: 'Rex', type: 'Dog' });
  ids.robo = await P('/entities', { name: 'Robo', type: 'Robot' });
  await P('/edges', { from: ids.ada, to: ids.fluffy, label: 'owns' });
  await P('/edges', { from: ids.rex, to: ids.bob, label: 'ownedBy' }); // stored as Bob owns Rex (A6)
  await P('/edges', { from: ids.bob, to: ids.ada, label: 'marriedTo' });
  await P('/edges', { from: ids.ada, to: ids.bob, label: 'ancestorOf' });
  await P('/edges', { from: ids.ada, to: ids.adaTwo, label: 'sameAs' });
});

after(async () => {
  for (const id of made) {
    await fetch(`${INSTANCES.a}/api/spaces/${id}`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }),
    }).catch(() => {});
  }
});

/**
 * The edges of `space` as `fromName -label-> toName`, read through `filter` (the list routes of the collections no longer exist: `readCollection`
 * is the one way a test reads a page). A read that is not a 200 fails the test with its status, never reads as an empty space.
 */
async function edgesByName(space) {
  const page = async (collection) => {
    const r = await readCollection(INSTANCES.a, token, space, collection, { limit: 500 });
    assert.equal(r.status, 200, `reading the ${collection} of ${space} answered ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    return r.results;
  };
  const names = new Map((await page('entities')).map(e => [e._id, e.name]));
  return (await page('edges')).map(e => `${names.get(e.from)} -${e.label}-> ${names.get(e.to)}`).sort();
}

describe('a space round-trips through OWL over the live routes', () => {
  it('the driver finds the round trip equal: meta, records and traversal answers, the flipped edge and the sameAs edge included', async () => {
    const owlRoundTrip = await owlRoundTripOf();
    const result = await owlRoundTrip({ instance: INSTANCES.a, token, source: SOURCE, target: TARGET, timeoutMs: 120_000 });
    assert.deepEqual(result.differences, [], `the round trip differs:\n${(result.differences ?? []).join('\n')}`);
    assert.equal(result.equal, true);

    const meta = await get(INSTANCES.a, token, `/api/spaces/${TARGET}/meta`);
    assert.equal(meta.status, 200, JSON.stringify(meta.body));
    const types = meta.body?.typeSchemas ?? {};
    assert.equal(types.edge?.owns?.inverseOf, 'ownedBy', `the inverse name did not come back: ${JSON.stringify(types.edge)}`);
    assert.equal(types.edge?.marriedTo?.symmetric, true);
    assert.equal(types.edge?.ancestorOf?.transitive, true);
    assert.deepEqual(types.entity?.Cat?.subTypeOf, ['Pet']);
    assert.deepEqual(types.entity?.Human?.equivalentTo, ['Person']);
    assert.deepEqual(types.entity?.Robot?.disjointWith, ['Person']);
    assert.equal(types.edge?.sameAs, undefined, 'a fixed label came back as an own edge type');
    assert.deepEqual(await edgesByName(TARGET), await edgesByName(SOURCE), 'the edges are not stored as the source stores them');
    assert.ok((await edgesByName(TARGET)).includes('Bob -owns-> Rex'), 'the edge written under its inverse name is not stored turned round');
  });

  it('the script run from the repo root exits 0 on an equal round trip, and 2 with its usage when an argument is missing', () => {
    assert.ok(fs.existsSync(SCRIPT), 'scripts/owl-round-trip.mjs does not exist');
    const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, env: testChildEnv(), encoding: 'utf8', timeout: 180_000 });
    const ok = run(['--instance', INSTANCES.a, '--token-file', TOKEN_FILE, '--source', SOURCE, '--target', CLI_TARGET]);
    assert.equal(ok.status, 0, `the round trip into an empty space: exit ${ok.status}\n${ok.stdout}\n${ok.stderr}`);
    const usage = run(['--instance', INSTANCES.a]);
    assert.equal(usage.status, 2, `a missing argument: exit ${usage.status}\n${usage.stdout}\n${usage.stderr}`);
    assert.match(`${usage.stdout}${usage.stderr}`, /--source/, 'the usage names its arguments');
  });
});
