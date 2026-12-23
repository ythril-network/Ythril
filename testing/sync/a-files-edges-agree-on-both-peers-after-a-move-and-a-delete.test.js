/**
 * Between real instances: the edges that name a file agree on both peers after one of them moves the file, and after it deletes the file (Q-894, Q-1141).
 *
 * An edge written on the instance that moves the file is stored under a new id, with a tombstone for the old one; an edge the OTHER instance wrote is
 * changed in place and keeps its id, because a tombstone for it would be refused at its author. A delete takes the first kind and leaves the second
 * (ADR 05). Each is one rule applied on one instance and carried by the sync, so what is asked here is the outcome: both hold the same edges.
 *
 * Run:  node --test testing/sync/a-files-edges-agree-on-both-peers-after-a-move-and-a-delete.test.js
 * Pre-requisite: npm run test:up:rebuild (the A/B stack, built from this tree), which runs testing/sync/setup.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'url';
import { INSTANCES, post, del, get, reqJson, readCollection, createTestSpace, mirroredNetwork, syncUntil } from './helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIGS = path.join(__dirname, 'configs');

let tokenA, tokenB, space, net, person;

const fileUrl = (p) => `/api/files/${space.id}?path=${encodeURIComponent(p)}`;
const rootOf = async (base, token) => (await get(base, token, `/api/sync/merkle?spaceId=${space.id}`)).body?.root;
/** The edges an instance holds as `id: from -> to`, sorted. */
const edgesOn = async (base, token) => ((await readCollection(base, token, space.id, 'edges', { limit: 200 })).results ?? [])
  .map(e => `${e._id}: ${e.from} -> ${e.to}`).sort();
const bothEdges = async () => ({ a: await edgesOn(INSTANCES.a, tokenA), b: await edgesOn(INSTANCES.b, tokenB) });

/** An edge from the person to the file `p`, made through an instance's own door; returns its id. */
async function cite(base, token, p, label) {
  const r = await post(base, token, `/api/brain/spaces/${space.id}/edges`, { from: person, to: p, toKind: 'file', label });
  assert.ok(r.status === 201 || r.status === 200, `the edge was refused: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body._id;
}

/** Cycle until both instances hold the same edges and one space hash, and `holds` of A's edges. */
const settled = (holds, what) => syncUntil(INSTANCES.a, tokenA, net.networkId, async () => {
  const { a, b } = await bothEdges();
  return JSON.stringify(a) === JSON.stringify(b) && holds(a) && (await rootOf(INSTANCES.a, tokenA)) === (await rootOf(INSTANCES.b, tokenB));
}, what, { timeoutMs: 60_000, onTimeout: async () => JSON.stringify({ ...await bothEdges(), roots: [await rootOf(INSTANCES.a, tokenA), await rootOf(INSTANCES.b, tokenB)] }) });

/** A file on A, held by both, that A and B each cite once. Returns the two edges' ids. */
async function citedByBoth(p) {
  const w = await post(INSTANCES.a, tokenA, fileUrl(p), { content: `the text of ${p}`, encoding: 'utf8' });
  assert.ok(w.status === 200 || w.status === 201, `the file was refused: ${w.status} ${JSON.stringify(w.body)}`);
  await syncUntil(INSTANCES.a, tokenA, net.networkId, async () => (await get(INSTANCES.b, tokenB, `/api/sync/filemeta/${encodeURIComponent(p)}?spaceId=${space.id}`)).status === 200
    && (await get(INSTANCES.b, tokenB, `/api/brain/spaces/${space.id}/entities/${person}`)).status === 200, `B to hold ${p} and the person`, { timeoutMs: 60_000 });
  const ofA = await cite(INSTANCES.a, tokenA, p, 'cites');
  const ofB = await cite(INSTANCES.b, tokenB, p, 'mentions');
  await settled(a => a.includes(`${ofA}: ${person} -> ${p}`) && a.includes(`${ofB}: ${person} -> ${p}`), `both instances to hold both edges of ${p}`);
  return { ofA, ofB };
}

describe('the edges of a moved and of a deleted file agree on both peers, between real instances', () => {
  before(async () => {
    tokenA = fs.readFileSync(path.join(CONFIGS, 'a', 'token.txt'), 'utf8').trim();
    tokenB = fs.readFileSync(path.join(CONFIGS, 'b', 'token.txt'), 'utf8').trim();
    space = await createTestSpace('file-edges', [[INSTANCES.a, tokenA], [INSTANCES.b, tokenB]]);
    net = await mirroredNetwork({ label: `File edges ${Date.now()}`, spaces: [space.id], a: [INSTANCES.a, tokenA], b: [INSTANCES.b, tokenB] });
    const e = await post(INSTANCES.a, tokenA, `/api/brain/spaces/${space.id}/entities`, { name: 'A reader', type: 'person' });
    assert.ok(e.status === 201 || e.status === 200, JSON.stringify(e.body));
    person = e.body._id;
  });
  after(async () => {
    await net?.remove();
    await space?.remove();
  });

  it('A moves the file: both name it at the new path, A\'s edge under a new id and B\'s under its own', async () => {
    const { ofA, ofB } = await citedByBoth('notes/moved.md');
    const m = await reqJson(INSTANCES.a, tokenA, fileUrl('notes/moved.md'), { method: 'PATCH', body: JSON.stringify({ destination: 'archive/moved.md' }) });
    assert.ok(m.status >= 200 && m.status < 300, `the move was refused: ${m.status} ${JSON.stringify(m.body)}`);

    await settled(a => a.filter(e => e.endsWith('-> archive/moved.md')).length === 2 && !a.some(e => e.endsWith('-> notes/moved.md')),
      'both instances to name the file at its new path only');
    const { a } = await bothEdges();
    assert.ok(a.includes(`${ofB}: ${person} -> archive/moved.md`), `B's edge lost its id: ${JSON.stringify(a)}`);
    assert.ok(!a.some(e => e.startsWith(`${ofA}: `)), `A's edge is still under the id of its old end: ${JSON.stringify(a)}`);
  });

  it('A deletes the file: A\'s edge is gone on both, and B\'s stays on both', async () => {
    const { ofA, ofB } = await citedByBoth('notes/deleted.md');
    const d = await del(INSTANCES.a, tokenA, fileUrl('notes/deleted.md'));
    assert.ok(d.status >= 200 && d.status < 300, `the delete was refused: ${d.status} ${JSON.stringify(d.body)}`);

    await settled(a => !a.some(e => e.startsWith(`${ofA}: `)), 'both instances to have dropped the edge A wrote');
    assert.ok((await edgesOn(INSTANCES.b, tokenB)).includes(`${ofB}: ${person} -> notes/deleted.md`), 'the delete on A took the edge B wrote');
  });
});
