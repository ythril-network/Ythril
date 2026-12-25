/**
 * A rename rewrites the `spaceId` of every document it moved, and never logs that as the repair of old damage.
 *
 * ## The finding
 *
 * A plain rename of a space with 3,000 records logged "repaired 3000 document(s) carrying a stale spaceId (left behind by a space rename, ...). They were
 * present but invisible": the words of the start's repair, for what the rename itself had done a moment before. An operator reads damage that never was.
 *
 * ## The rule
 *
 * The rename never logs the repair's warning, neither on its first attempt nor when it is repeated. On a repeat the documents that still carry the old id
 * were moved by the earlier attempt of the SAME rename, and the space was closed until it ended, so nobody was shown lists without them. The start's repair
 * keeps its warning: there the documents were invisible in a space that was being served.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-rename-does-not-warn-of-its-own-rewrite-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import {
  assertWhole, closeRefusedRenames, db, dirOf, failure, faults, forgetTheCaseBefore, idOf, openRefusedRenames, refused, strangerDir, whereIs,
} from './_refused-rename.mjs';

const skip = await mongoSkipReason();
const CASES = ['plain', 'again', 'started'];
const repairLines = (lines) => lines.filter(l => /carrying a stale spaceId/.test(l));

describe('a rename does not warn of its own rewrite', { skip }, () => {
  before(() => openRefusedRenames('rfquiet', CASES));
  after(closeRefusedRenames);
  beforeEach(forgetTheCaseBefore);

  it('a rename that goes through at once rewrites every document and warns of no repair', async () => {
    const r = await refused('plain', () => {});
    assert.equal(r.a.status, 200, `the rename did not go through: ${r.a.raw}`);
    assertWhole('plain', r.where, { home: r.newId, away: r.id, collections: r.collections });
    assert.deepEqual(repairLines(r.lines), [], 'the rename warns of a repair of documents it moved itself');
  });

  it('nor does the repeat that ends a rename whose collections an earlier attempt had left under the new name', async () => {
    const r = await refused('again', (newId, cols) => {
      strangerDir(newId);
      for (const c of cols) faults.fail('rename', `${newId}_${c}`, failure(`back-${c}`));
    });
    assert.equal(r.a.status, 500, `fixture: the first attempt answered ${r.a.status}: ${r.a.raw}`);
    assert.deepEqual(r.where[r.newId].allSpaceIds, [r.id], 'fixture: no document under the new name carries the old id, so the repeat has nothing to rewrite');
    faults.clear();
    fs.rmSync(dirOf(r.newId), { recursive: true, force: true });
    const { result, lines } = await logLinesDuring(r.ask);
    assert.equal(result.status, 200, `the repeat did not complete the rename: ${result.raw}`);
    assertWhole('again', await whereIs(r.id, r.newId), { home: r.newId, away: r.id, collections: r.collections });
    assert.deepEqual(repairLines(lines), [], 'the repeat warns of a repair of documents its own earlier attempt had moved');
  });

  it('control: the start\'s repair of a document that carries another space\'s id still warns, with the count', async () => {
    const { repairStaleSpaceIds } = await import('../../server/dist/spaces/_shared.js');
    const id = idOf('started');
    await db.collection(`${id}_facts`).insertOne({ _id: 'stale', spaceId: 'rf-elsewhere', fact: 'x', tags: [], seq: 1 });
    const { result, lines } = await logLinesDuring(() => repairStaleSpaceIds(id));
    assert.equal(result, 1);
    assert.equal(repairLines(lines).filter(l => l.includes(`Space '${id}': repaired 1 document(s)`)).length, 1, `the repair is silent: ${JSON.stringify(lines)}`);
  });
});
