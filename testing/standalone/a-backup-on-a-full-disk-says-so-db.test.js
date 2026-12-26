/**
 * A backup whose disk is full fails as a backup: `dumpDatabase` (`server/src/db/dump.ts`) rejects with the disk's own error.
 *
 * ## What is held
 *
 * - The dump rejects with the disk's error, by its code.
 * - What it leaves has no `manifest.json`, so no list of backups and no restore takes it for a backup.
 * - The same dump to a disk with room holds every record, and its manifest says so.
 *
 * The full disk is a real one: the file of one collection is a link to the system's full device.
 *
 * Run: node --test testing/standalone/a-backup-on-a-full-disk-says-so-db.test.js (a Mongo the harness accepts; a prior `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason, testMongoUri } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();

const SUITE = 'fulldisk';
const COLLECTION = 'general_facts';
/** Far more than a write stream holds back before it writes, so the refusal comes while the collection is still being read. */
const RECORDS = 5_000;
const TEXT = 'a fact that takes some room on the disk '.repeat(10);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-full-disk-'));

describe('a backup on a full disk', { skip }, () => {
  let dumpDatabase;
  before(async () => {
    const mongo = await openTestMongo(SUITE);
    ({ dumpDatabase } = await import('../../server/dist/db/dump.js'));
    await mongo.col(COLLECTION).insertMany(Array.from({ length: RECORDS }, (_, i) => ({ _id: `f${i}`, spaceId: 'general', fact: TEXT, tags: [], seq: i + 1 })));
  });
  after(async () => {
    await closeTestMongo();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const uri = () => testMongoUri(`ythril_harness_${SUITE}`);

  it('is refused with the disk\'s own error, and leaves nothing that passes for a backup', async () => {
    const dest = path.join(root, 'full');
    fs.mkdirSync(dest);
    fs.symlinkSync('/dev/full', path.join(dest, `${COLLECTION}.ndjson`));
    await assert.rejects(dumpDatabase(uri(), dest), { code: 'ENOSPC' });
    assert.equal(fs.existsSync(path.join(dest, 'manifest.json')), false, 'a dump that failed says it is whole');
  });

  it('to a disk with room holds every record, and its manifest says so', async () => {
    const dest = path.join(root, 'room');
    const manifest = await dumpDatabase(uri(), dest);
    assert.equal(manifest.collections.find((c) => c.name === COLLECTION)?.count, RECORDS);
    const lines = fs.readFileSync(path.join(dest, `${COLLECTION}.ndjson`), 'utf8').trimEnd().split('\n');
    assert.equal(lines.length, RECORDS);
    const records = lines.map((line) => JSON.parse(line));
    assert.equal(new Set(records.map((record) => record._id)).size, RECORDS, 'a record is written twice, so another one is missing');
    assert.deepEqual(new Set(records.map((record) => record.fact)), new Set([TEXT]));
  });
});
