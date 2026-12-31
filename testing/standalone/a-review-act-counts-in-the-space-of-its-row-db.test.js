/**
 * An act of Review counts as a write in the space whose row it settled, once, through every door (Q-1214).
 *
 * ## What was wrong
 *
 * Resolving a conflict or a contradiction, merging a duplicate, dismissing and reopening are someone tending a space's own knowledge, and the
 * usage figures of a space say that they count as writes. None did: the call names the row and no space, and the counting only knew spaces a
 * request names. A space that a person had cleaned up for a week looked untouched.
 *
 * ## The rule
 *
 * The space is the one whose queue held the row, which only the act learns, when it finds it. So each act hands it over once it has settled
 * something there: a bulk act in every space where it settled at least one row, and an act that is refused or finds nothing nowhere.
 *
 * Driven through the real application: the REST route, `POST /api/<tool>` and `POST /mcp`, each on freshly seeded rows.
 *
 * Run: a Mongo the harness accepts, `npm run build:server`, then
 *      node --test --test-timeout=120000 testing/standalone/a-review-act-counts-in-the-space-of-its-row-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openViewDoors } from './_view-doors.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const [A, B, CONTROL] = ['ra-a', 'ra-b', 'ra-control'];
const T0 = '2026-09-01T00:00:00.000Z';
const [LEFT, RIGHT] = ['bbbbbbbb-0000-4000-8000-0000000000a1', 'bbbbbbbb-0000-4000-8000-0000000000b2'];
const PARTS = ['entities', 'edges', 'tombstones', 'conflicts', 'linkViolations', 'dupeCandidates', 'contradictionCandidates'];

let d, activity, tender, reader, control;
const at = (space, part) => d.col(d.spaceCollection(space, part));

const counted = () => Object.fromEntries(activity.peekSpaceActivity().filter(r => r.space !== CONTROL)
  .map(r => [`${r.space}/${r.cls}`, r.totals.n]));
/** A route counts when its response has ended, which a client may see first: once a later call of another token is counted, so is every earlier one. */
async function settled() {
  const a = await d.rest(control.key, 'GET', `/api/brain/spaces/${CONTROL}/forks`);
  assert.equal(a.status, 200, `fixture check: the control read was answered ${a.status}`);
  await waitFor(() => activity.peekSpaceActivity().some(r => r.space === CONTROL), 5_000, 5, undefined, { what: 'the control read to be counted' });
}

const conflict = (space, _id) => at(space, 'conflicts').insertOne({
  _id, spaceId: space, kind: 'metadata', originalPath: 'notes/a.md', losing: { tags: [] }, seq: 3,
  peerInstanceId: 'peer-1', peerInstanceLabel: 'A peer', detectedAt: T0,
});
const violation = (space, _id) => at(space, 'linkViolations').insertOne({ _id, spaceId: space, detectedAt: T0 });
async function pair(space, part, status) {
  await at(space, 'entities').insertMany([[LEFT, 'Acme Ltd'], [RIGHT, 'Acme Limited']].map(([_id, name], i) => (
    { _id, spaceId: space, name, type: 'organisation', tags: [], properties: {}, seq: i + 1, createdAt: T0, updatedAt: T0 })));
  await at(space, part).insertOne({
    _id: 'row', spaceId: space, type: 'entity', aId: LEFT, aSummary: 'Acme Ltd', aSeq: 1, bId: RIGHT, bSummary: 'Acme Limited', bSeq: 2,
    score: 0.97, basis: 'nli', confidence: 0.9, status, detectedAt: T0, updatedAt: T0,
  });
}
const duplicate = (status = 'open') => () => pair(B, 'dupeCandidates', status);
const contradiction = (status = 'open') => () => pair(B, 'contradictionCandidates', status);
const write = (...spaces) => Object.fromEntries(spaces.map(s => [`${s}/write`, 1]));

/** Every act of Review, by its tool: how its row is seeded, what the tool is sent, the REST route that is its twin, and where it counts. */
const ACTS = {
  resolve_conflict: { seed: () => conflict(B, 'row'), args: { id: 'row', action: 'keep-incoming' }, route: ['POST', '/api/conflicts/row/resolve'], want: write(B) },
  bulk_resolve_conflicts: {
    seed: async () => { await conflict(A, 'row-a'); await conflict(B, 'row-b'); await conflict(B, 'row-c'); },
    args: { ids: ['row-a', 'row-b', 'row-c', 'no-such-row'], action: 'keep-incoming' }, route: ['POST', '/api/conflicts/bulk-resolve'], want: write(A, B),
  },
  delete_link_violation: { seed: () => violation(B, 'row'), args: { id: 'row' }, route: ['DELETE', '/api/conflicts/link-violations/row'], want: write(B) },
  clear_link_violations: { seed: () => violation(B, 'row'), args: {}, route: ['DELETE', '/api/conflicts/link-violations'], want: write(B) },
  merge_duplicate: { seed: duplicate(), args: { id: 'row' }, route: ['POST', '/api/duplicates/row/merge'], want: write(B) },
  dismiss_duplicate: { seed: duplicate(), args: { id: 'row' }, route: ['POST', '/api/duplicates/row/dismiss'], want: write(B) },
  reopen_duplicate: { seed: duplicate('dismissed'), args: { id: 'row' }, route: ['POST', '/api/duplicates/row/reopen'], want: write(B) },
  resolve_contradiction: {
    seed: contradiction(), args: { id: 'row', resolution: 'superseded', winner: 'a' }, route: ['POST', '/api/contradictions/row/resolve'], want: write(B),
  },
  dismiss_contradiction: { seed: contradiction(), args: { id: 'row' }, route: ['POST', '/api/contradictions/row/dismiss'], want: write(B) },
  reopen_contradiction: { seed: contradiction('dismissed'), args: { id: 'row' }, route: ['POST', '/api/contradictions/row/reopen'], want: write(B) },
};

/** Send `tool` through its route, the tool door and MCP, each on fresh rows and empty counters, and hold what was counted to `want`. */
async function countsOnEveryDoor(tool, { key, want, refused, seed = ACTS[tool].seed, args = ACTS[tool].args }) {
  const { route: [method, url] } = ACTS[tool];
  for (const [door, send] of [
    ['its route', () => d.rest(key, method, url, method === 'POST' ? args : undefined)],
    ['the tool door', () => d.rest(key, 'POST', `/api/${tool}`, args)],
    ['MCP', () => d.mcp(key, tool, args)],
  ]) {
    for (const space of [A, B]) for (const part of PARTS) await at(space, part).deleteMany({});
    await seed();
    activity.drainSpaceActivity();
    const a = await send();
    assert.equal(a.status >= 400 || !!a.isError, refused, `fixture check: ${tool} through ${door} was answered ${a.status} ${a.text.slice(0, 300)}`);
    await settled();
    assert.deepEqual(counted(), want, `${tool} through ${door}`);
  }
}

describe('an act of Review counts in the space of its row (real routes, real MongoDB)', { skip }, () => {
  before(async () => {
    process.env['SKIP_GLOBAL_RATE_LIMIT'] = 'true';
    process.env['SKIP_AUTH_RATE_LIMIT'] = 'true';
    d = await openViewDoors({ suite: 'q1214-review', spaces: [A, B, CONTROL] });
    activity = await import('../../server/dist/metrics/space-activity.js');
    const all = (rung) => d.row({ knowledge: rung, files: rung, dataQuality: rung });
    tender = await d.mint('ra-tender', { [A]: all('write'), [B]: all('write') });
    reader = await d.mint('ra-reader', { [A]: all('write'), [B]: all('read') });
    control = await d.mint('ra-control', { [CONTROL]: d.row({ knowledge: 'read' }) });
  });
  after(async () => { await d?.close(); });

  for (const tool of Object.keys(ACTS)) {
    it(`${tool}: one write where a row was settled, none in the other spaces`, async () => {
      await countsOnEveryDoor(tool, { key: tender.key, want: ACTS[tool].want, refused: false });
    });
  }

  // `reader` may tend A, which holds no row, and only read B, which holds it: the act looks and finds nothing it may settle.
  for (const tool of Object.keys(ACTS).filter(t => !['bulk_resolve_conflicts', 'clear_link_violations'].includes(t))) {
    it(`${tool}: a row the token may not settle counts nowhere`, async () => {
      await countsOnEveryDoor(tool, { key: reader.key, want: {}, refused: true });
    });
  }
  // Sent again, each of these is answered `200` as the first time was, and there is nothing left to settle.
  for (const [tool, seed] of [
    ['dismiss_duplicate', duplicate('dismissed')],
    ['dismiss_contradiction', contradiction('dismissed')],
    ['resolve_contradiction', async () => {
      await contradiction('resolved')();
      await at(B, 'contradictionCandidates').updateOne({ _id: 'row' }, { $set: { resolution: 'superseded', supersededId: RIGHT } });
    }],
  ]) {
    it(`${tool}: a row that is settled that way already counts nowhere`, async () => {
      await countsOnEveryDoor(tool, { key: tender.key, want: {}, refused: false, seed });
    });
  }

  describe('a conflict over a file', () => {
    const copy = 'notes/a.conflict-2.md';
    const seedCopy = (olderCopies) => async () => {
      const file = path.join(process.env['DATA_ROOT'], 'files', B, copy);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'incoming');
      await at(B, 'conflicts').insertOne({
        _id: 'row', spaceId: B, originalPath: 'notes/a.md', conflictPath: copy, seq: 3,
        peerInstanceId: 'peer-1', peerInstanceLabel: 'A peer', detectedAt: T0, ...(olderCopies ? { olderCopies } : {}),
      });
    };
    it('saved to another space counts in the space of the conflict alone', async () => {
      await countsOnEveryDoor('resolve_conflict', { key: tender.key, want: write(B), refused: false,
        // The copy that the door before this one saved is gone with its record: a name with a record is taken.
        seed: async () => {
          fs.rmSync(path.join(process.env['DATA_ROOT'], 'files', A), { recursive: true, force: true });
          await at(A, 'files').deleteMany({});
          await seedCopy()();
        },
        args: { id: 'row', action: 'save-to-space', targetSpaceId: A } });
    });
    it('settled only in part counts: a person worked on it, and part of it is done', async () => {
      // The older copy's path leaves the space, so it cannot be deleted and stays open.
      await countsOnEveryDoor('resolve_conflict', { key: tender.key, want: write(B), refused: false,
        seed: seedCopy([{ path: '../outside.md', detectedAt: T0 }]), args: { id: 'row', action: 'keep-local' } });
      assert.equal(await at(B, 'conflicts').countDocuments({ _id: 'row' }), 1, 'fixture check: the conflict was settled whole, so nothing was tested');
    });
  });

  it('the bulk acts count only where they settled something', async () => {
    await countsOnEveryDoor('bulk_resolve_conflicts', { key: reader.key, want: write(A), refused: false });
    await countsOnEveryDoor('clear_link_violations', { key: reader.key, want: {}, refused: false });
  });
});
