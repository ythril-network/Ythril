/**
 * After a restore of a space, and after config.json was written by another hand, a new record and a new file deletion take a place above everything that
 * stands there now.
 *
 * ## The rule
 *
 * The places of records and of file deletions come from two clocks that are read once per space and process, from the highest place that is stored and the
 * highest one that a member confirmed. They can lie ahead of the wall clock. A restore puts other stored places there, and a reload other records of the
 * members, so both clocks are read again (`rereadPositionClocks`). A place below one that a member has passed is never sent to it, and a prune takes such a
 * deletion for a confirmed one.
 *
 * The clock itself is held by `a-position-clock-read-again-only-rises.test.js`; this file holds that the two acts ask for it, through their own doors.
 *
 * Run: node --test testing/standalone/the-position-clocks-are-read-again-after-a-restore-and-a-reload-db.test.js   (requires a prior build of server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mongoSkipReason, openTestMongo, closeTestMongo } from './_mongo-harness.mjs';
import { tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';
import { clearActEntries, resetRunnerForTest } from './_space-act-harness.mjs';
import { restoreModules, takeBackup, restoreAsActs, settleRestoreActs } from './_restore-act.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';

const skip = await mongoSkipReason();
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT', 'SKIP_SYNC_RATE_LIMIT']) process.env[k] = 'true';
const dir = tempInstanceDir('ythril-clock-read-again-');
const FILE = process.env['CONFIG_PATH'];
const SUITE = 'clockreadagain';
const SPACES = ['restored', 'reloaded'];
const HOUR_MS = 3_600_000;
const inHours = (h) => new Date(Date.now() + h * HOUR_MS).toISOString();
const microseconds = (iso) => Date.parse(iso) * 1000;

describe('the position clocks are read again after a restore and a reload', { skip }, () => {
  let mongo, loader, server, headers;
  const coll = (space, name) => mongo.col(`${space}_${name}`);

  before(async () => {
    fs.writeFileSync(FILE, JSON.stringify({
      instanceId: 'clock-read-again', instanceLabel: 'self', tokens: [],
      networks: [{ id: 'net', label: 'net', type: 'club', origin: 'created', syncSchedule: '', spaces: ['reloaded'], votes: [], votingDeadlineHours: 24,
        members: [{ instanceId: 'a-member', label: 'A member', url: 'https://member.example', tokenHash: 'x', direction: 'both' }] }],
      spaces: ['general', ...SPACES].map(id => ({ id, label: id, folders: [], meta: { suppressEmbeddings: true }, ...(id === 'general' ? { builtIn: true } : {}) })),
    }, null, 2), { mode: 0o600 });
    mongo = await openTestMongo(SUITE);
    loader = await import('../../server/dist/config/loader.js');
    loader.loadConfig();
    const { initSpace } = await import('../../server/dist/spaces/lifecycle.js');
    for (const id of ['general', ...SPACES]) await initSpace(id);
    const tokens = await import('../../server/dist/auth/tokens.js');
    headers = { Authorization: `Bearer ${(await tokens.createToken({ name: 'clock-admin', admin: true })).plaintext}`, 'Content-Type': 'application/json' };
    server = await listenApp();
    loader.stopConfigWatcher(); // only the route reloads: its reload is the one under test
    await loader.flushConfig();
  });
  after(async () => {
    await server?.close();
    await loader?.flushConfig();
    await closeTestMongo();
    removeInstanceDir(dir);
  });

  async function ask(method, url, body) {
    const r = await fetch(`${server.url}${url}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await r.text();
    assert.ok(r.ok, `${method} ${url} was answered ${r.status}: ${text}`);
    return text === '' ? undefined : JSON.parse(text);
  }
  /** A record and a file deletion made through the doors now: the places they took. */
  async function placesTakenIn(space, mark) {
    await ask('POST', `/api/brain/spaces/${space}/facts`, { fact: `a fact ${mark}` });
    await ask('POST', `/api/files/${space}?path=${mark}.txt`, { content: `content ${mark}`, encoding: 'utf8' });
    await ask('DELETE', `/api/files/${space}?path=${mark}.txt`);
    const fact = await coll(space, 'facts').findOne({ fact: `a fact ${mark}` });
    const deletion = await coll(space, 'file_tombstones').findOne({ path: `${mark}.txt` });
    assert.ok(typeof fact?.pos === 'number' && typeof deletion?.positionAt === 'string', `fixture: no place was taken: ${JSON.stringify({ fact, deletion })}`);
    return { pos: fact.pos, positionAt: deletion.positionAt };
  }

  it('after a restore both lie above the highest restored place', async () => {
    const S = 'restored';
    const mods = await restoreModules();
    resetRunnerForTest(mods.runner);
    clearActEntries(mods.loader);
    const first = await placesTakenIn(S, 'before'); // both clocks are read from here on
    const ahead = inHours(1);
    assert.ok(first.positionAt < ahead, 'fixture: the clock lies ahead already');
    await coll(S, 'facts').updateOne({ fact: 'a fact before' }, { $set: { pos: microseconds(ahead) } });
    await coll(S, 'file_tombstones').updateOne({ path: 'before.txt' }, { $set: { positionAt: ahead } });
    const backup = await takeBackup(SUITE, `clock-${Date.now()}`);
    await restoreAsActs(mods, { backupId: backup.id });
    for (const r of await settleRestoreActs(mods.runner, mods.loader)) assert.equal(r.ok, true, `the restore did not complete: ${JSON.stringify(r)}`);
    assert.equal((await coll(S, 'file_tombstones').findOne({ path: 'before.txt' }))?.positionAt, ahead, 'fixture: the deletion was not restored');
    const { pos, positionAt } = await placesTakenIn(S, 'after');
    assert.ok(positionAt > ahead, `the deletion's place ${positionAt} is not above ${ahead}`);
    assert.ok(pos > microseconds(ahead), `the record's place ${pos} is not above ${microseconds(ahead)}`);
    resetRunnerForTest(mods.runner);
  });

  it('after a reload both lie above what the file says a member has confirmed', async () => {
    const S = 'reloaded';
    await placesTakenIn(S, 'before');
    await loader.flushConfig();
    const ahead = inHours(2);
    const written = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    Object.assign(written.networks[0].members[0], { lastPosPushed: { [S]: microseconds(ahead) }, lastFileTombstoneAckedAt: { [S]: ahead } });
    fs.writeFileSync(FILE, JSON.stringify(written, null, 2), { mode: 0o600 });
    await ask('POST', '/api/admin/reload-config');
    assert.equal(loader.getConfig().networks[0].members[0].lastFileTombstoneAckedAt?.[S], ahead, 'fixture: the reload did not take the record of the member');
    const { pos, positionAt } = await placesTakenIn(S, 'after');
    assert.ok(positionAt > ahead, `the deletion's place ${positionAt} is not above ${ahead}`);
    assert.ok(pos > microseconds(ahead), `the record's place ${pos} is not above ${microseconds(ahead)}`);
  });
});
