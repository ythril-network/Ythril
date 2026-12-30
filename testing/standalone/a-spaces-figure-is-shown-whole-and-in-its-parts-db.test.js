/**
 * The spaces list shows the figure a storage limit is compared with, whole and in its parts, on REST and on MCP (Q-982).
 *
 * ## The rules
 *
 *  1. `usageGiB` is all a space holds, and `usageFilesGiB`, `usageUploadsGiB`, `usageRecordsGiB` and `usagePendingGiB` add up to it. It used to be the
 *     files alone, so the bar beside `maxGiB` stood near nothing in a space whose records filled it.
 *  2. `GET /api/spaces` and MCP `list_spaces` answer the same figures.
 *  3. The list is loaded with every overview page, so the store is asked for sizes at most once in 30 s. What moves or frees a file's room is seen at once:
 *     a delete, the last part of an upload, a new id of the space.
 *  4. A store that does not say its sizes costs the list nothing but the records' part: the files still stand in the figure, `usageIncomplete` says in
 *     words of ours why it is a floor, and no text of the driver is passed on. A size that cannot be right is such a reason too. What failed is not kept:
 *     the next list asks again.
 *  5. A store that hangs holds the list for 5 s and no longer, holds the next list not at all, however many spaces there are, and is asked again once a
 *     minute has passed. Until it answers, what is known of the other spaces stands in the list, however old it is by then.
 *
 * What counts as a part, and how it is measured, is `a-write-that-does-not-fit-its-space-never-starts-db.test.js`'s.
 *
 * Run: node --test testing/standalone/a-spaces-figure-is-shown-whole-and-in-its-parts-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { backgroundSettled } from '../_shared/background-settled.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openViewDoors } from './_view-doors.mjs';
import { build } from './_push-door.mjs';

const skip = await mongoSkipReason();
const { Db } = createRequire(path.resolve('server/package.json'))('mongodb');
const S = 'partsspace';
const EMPTY = 'emptyspace';
const MOVED = 'oldname', MOVED_TO = 'newname';
/** Together more spaces than a list measures at one moment (four), so one that hangs has not begun with all of them. */
const MORE = ['more1', 'more2', 'more3'];
const GiB = 1024 ** 3;
const FILE_BYTES = 5000, UPLOAD_BYTES = 3000, WAITING = 10;
const PARTS = ['usageFilesGiB', 'usageUploadsGiB', 'usageRecordsGiB', 'usagePendingGiB'];
/** What the driver would say of a store that does not answer: no answer of ours may hold it. */
const DRIVER_SAYS = 'connection 7 to 172.16.0.9:27017 timed out';

describe('what a space holds, in the list of spaces', { skip, timeout: 120_000 }, () => {
  let d, key, quota;
  const realCommand = Db.prototype.command;
  /** How often the store was asked for a size since the case began, and what it does then: `true` it answers, `false` it fails, or a function of its answer. */
  let asked = 0, answers = true;

  before(async () => {
    d = await openViewDoors({ suite: 'space-parts', spaces: [S, EMPTY, MOVED, ...MORE] });
    key = (await d.mint('parts', {}, { admin: true })).key;
    quota = await import('../../server/dist/quota/quota.js');
    await d.door.coll(S, 'facts').insertMany(Array.from({ length: 50 }, (_, i) => build.fact(S, `f${i}`, i + 1, { fact: 'x'.repeat(1000) })));
    await d.col(d.spaceCollection(S, 'embedJobs')).insertMany(Array.from({ length: WAITING }, (_, i) => ({ _id: `f${i}`, status: 'pending', priority: 0 })));
    write('files', S, 'kept.bin', FILE_BYTES);
    write('.chunks', S, path.join('upload', `0-${UPLOAD_BYTES}.bin`), UPLOAD_BYTES);
    Db.prototype.command = async function command(what, ...rest) {
      if (what?.dataSize === undefined) return realCommand.call(this, what, ...rest);
      asked++;
      if (!answers) throw new Error(DRIVER_SAYS);
      const said = await realCommand.call(this, what, ...rest);
      return answers === true ? said : answers(what.dataSize, said);
    };
  });
  after(async () => { Db.prototype.command = realCommand; await d?.close(); });
  beforeEach(() => { quota.invalidateUsageCache(); asked = 0; answers = true; });

  function write(root, space, name, bytes) {
    const at = path.join(process.env['DATA_ROOT'], root, space, name);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, Buffer.alloc(bytes));
  }
  const LISTS = {
    rest: async () => {
      const a = await d.rest(key, 'GET', '/api/spaces');
      assert.equal(a.status, 200, a.text.slice(0, 300));
      return { rows: a.body.spaces, text: a.text };
    },
    mcp: async () => {
      const a = await d.mcp(key, 'list_spaces', {});
      assert.equal(a.isError, false, a.text.slice(0, 300));
      return { rows: JSON.parse(a.text), text: a.text };
    },
  };
  /** The usage fields of one space, as `door` lists them. */
  const listed = async (door, id = S) => {
    const row = (await LISTS[door]()).rows.find((s) => s.id === id);
    return Object.fromEntries(['usageGiB', ...PARTS, 'usageIncomplete'].map((field) => [field, row[field]]));
  };
  const bytes = (gib) => Math.round(gib * GiB);

  for (const door of Object.keys(LISTS)) {
    it(`${door}: the whole, and the four parts it is made of`, async () => {
      const seen = await listed(door);
      assert.equal(bytes(seen.usageFilesGiB), FILE_BYTES);
      assert.equal(bytes(seen.usageUploadsGiB), UPLOAD_BYTES);
      assert.ok(bytes(seen.usageRecordsGiB) > 50 * 1000, `${bytes(seen.usageRecordsGiB)} bytes for 50 facts of 1000`);
      assert.ok(bytes(seen.usagePendingGiB) > WAITING * 1000, `${bytes(seen.usagePendingGiB)} bytes for ${WAITING} vectors to come`);
      assert.equal(bytes(seen.usageGiB), PARTS.reduce((sum, part) => sum + bytes(seen[part]), 0), 'the parts do not add up to the whole');
      assert.equal(seen.usageIncomplete, undefined);
    });
  }

  it('both doors answer the same figures', async () => {
    assert.deepEqual(await listed('mcp'), await listed('rest'));
    assert.deepEqual(await listed('mcp', EMPTY), await listed('rest', EMPTY));
  });

  it('asks the store once in 30 seconds, and sees a deleted file at once', async (t) => {
    write('files', S, 'gone.bin', 7000);
    const before = await listed('rest');
    assert.ok(asked > 0, 'the store was never asked for a size');
    asked = 0;
    await listed('rest'); await listed('mcp');
    assert.equal(asked, 0, 'a second list within 30 s asked again');
    const gone = await d.rest(key, 'DELETE', `/api/files/${S}?path=gone.bin`);
    assert.ok(gone.status < 300, gone.text.slice(0, 300));
    assert.equal(bytes((await listed('rest')).usageFilesGiB), bytes(before.usageFilesGiB) - 7000);
    asked = 0;
    // The kept figure is aged by the clock it is read with, so nothing is waited for.
    const real = Date.now;
    t.mock.method(Date, 'now', () => real() + quota.LISTING_USAGE_MAX_AGE_MS + 1_000);
    await listed('rest');
    assert.ok(asked > 0, 'a list after 30 s shows the old figure');
  });

  it('sees the last part of an upload at once: it is a file, and no longer an unfinished upload', async () => {
    const half = 2000, whole = half * 2;
    const part = (start) => fetch(`${d.server.url}/api/files/${S}?path=in-parts.bin`, {
      method: 'POST', signal: AbortSignal.timeout(60_000), body: Buffer.alloc(half),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/octet-stream', 'Content-Range': `bytes ${start}-${start + half - 1}/${whole}` },
    });
    const shown = async () => { const { usageFilesGiB, usageUploadsGiB } = await listed('rest'); return { files: bytes(usageFilesGiB), uploads: bytes(usageUploadsGiB) }; };
    assert.equal((await part(0)).status, 202);
    const begun = await shown();
    assert.equal(begun.uploads, UPLOAD_BYTES + half, 'fixture: the first part is not listed');
    const last = await part(half);
    assert.ok(last.ok, `${last.status} ${await last.text()}`);
    assert.deepEqual(await shown(), { files: begun.files + whole, uploads: UPLOAD_BYTES });
  });

  it('sees the files of a space under its new id at once', async () => {
    write('files', MOVED, 'moves.bin', FILE_BYTES);
    assert.equal(bytes((await listed('rest', MOVED)).usageFilesGiB), FILE_BYTES);
    const a = await d.rest(key, 'PATCH', `/api/spaces/${MOVED}/rename`, { newId: MOVED_TO });
    assert.ok(a.status < 300, a.text.slice(0, 300));
    assert.equal(bytes((await listed('rest', MOVED_TO)).usageFilesGiB), FILE_BYTES);
  });

  it('a store that did not say its sizes is asked again by the next list', async () => {
    answers = false;
    assert.equal((await listed('rest')).usageIncomplete?.length, 1);
    answers = true;
    const { usageIncomplete, usageRecordsGiB } = await listed('rest');
    assert.deepEqual([usageIncomplete, bytes(usageRecordsGiB) > 50 * 1000], [undefined, true]);
  });

  it('a store that hangs holds one list for a moment and the next not at all, and is asked again after a minute', async (t) => {
    let goOn;
    const hangs = new Promise((resolve) => { goOn = resolve; });
    answers = (_, said) => hangs.then(() => said);
    try {
      const late = (row) => assert.match(row.usageIncomplete?.join() ?? '', /not measured in time/);
      late(await listed('rest'));
      const askedFirst = asked;
      const isAnsweredAtOnce = async (when) => {
        const list = listed('rest');
        // clock-limit: that such a list does not wait the 5 s of the first is what the case is about; it asks nothing of the store.
        const inTime = await Promise.race([list.then(() => true), new Promise((resolve) => { setTimeout(resolve, 4_000, false).unref(); })]);
        assert.equal(inTime, true, `${when} a list waits anew for a measurement that hangs`);
        late(await list);
        assert.equal(asked, askedFirst, `${when} a store that hangs is asked once more`);
      };
      await isAnsweredAtOnce('the second time');
      quota.invalidateUsageCache();
      await isAnsweredAtOnce('after a file was deleted');
      const real = Date.now;
      t.mock.method(Date, 'now', () => real() + 61_000);
      late(await listed('rest'));
      assert.ok(asked > askedFirst, 'a measurement that hangs is shared for ever, so the list never shows the records again');
    } finally { goOn(); }
    await backgroundSettled({ kind: 'storage-measurement' }, { what: 'the measurements that hung' });
  });

  it('while the store hangs over one space, what is known of the others stays in the list, however old it is', async (t) => {
    let goOn;
    const hangs = new Promise((resolve) => { goOn = resolve; });
    answers = (collection, said) => (collection.includes(`.${EMPTY}_`) ? hangs.then(() => said) : said);
    try {
      assert.match((await listed('rest', EMPTY)).usageIncomplete?.join() ?? '', /not measured in time/, 'fixture: the store answers for every space');
      const askedFirst = asked, real = Date.now;
      let later = quota.LISTING_USAGE_MAX_AGE_MS + 5_000;
      t.mock.method(Date, 'now', () => real() + later);
      const isKnown = async (when) => {
        const { usageIncomplete, usageRecordsGiB } = await listed('rest');
        assert.deepEqual([usageIncomplete, bytes(usageRecordsGiB) > 50 * 1000], [undefined, true], `${when} the records of a space that was measured are gone from the list`);
      };
      await isKnown('while one space hangs');
      assert.equal(asked, askedFirst, 'a store that hangs is asked for more');
      // It goes on for so long that the store is asked again, and by now it hangs over every space.
      answers = (_, said) => hangs.then(() => said);
      later = 61_000;
      await isKnown('when the store is asked again');
      assert.ok(asked > askedFirst, 'fixture: the store is not asked again');
    } finally { goOn(); }
    await backgroundSettled({ kind: 'storage-measurement' }, { what: 'the measurements that hung' });
  });

  for (const door of Object.keys(LISTS)) {
    it(`${door}: a size that cannot be right leaves a floor that names the records it belongs to`, async () => {
      answers = (collection, said) => (collection.endsWith(`.${S}_facts`) ? { ...said, size: -5 } : said);
      const row = await listed(door);
      assert.equal(row.usageIncomplete?.length, 1, JSON.stringify(row.usageIncomplete));
      assert.match(row.usageIncomplete[0], /^records: .*facts/);
      assert.ok(bytes(row.usageRecordsGiB) < 50 * 1000, 'fixture: the facts are still counted');
    });

    it(`${door}: a store that does not say its sizes leaves a floor with its reason`, async () => {
      answers = false;
      const { rows, text } = await LISTS[door]();
      const row = rows.find((s) => s.id === S);
      assert.ok(bytes(row.usageGiB) >= FILE_BYTES + UPLOAD_BYTES, `${bytes(row.usageGiB)} bytes: the files are gone from the figure`);
      assert.equal(row.usageIncomplete?.length, 1, JSON.stringify(row.usageIncomplete));
      assert.match(row.usageIncomplete[0], /records/);
      assert.ok(!text.includes('172.16.0.9'), 'the list passes on what the driver said');
    });
  }
});
