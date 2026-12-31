/**
 * A file write that loses its race, or whose record write is refused, leaves the stored file as its record describes: the OLD bytes, with the
 * size and sha256 the row names, and the answer `409 write_race_lost` says nothing was written (bundle-380, Q-979; the 409 itself is bundle-378, Q-976).
 *
 * ## The defect this holds
 *
 * Every door that writes a file put the new bytes INTO the tree first and wrote the row second. When the row write then missed the row's version on
 * every attempt (`RecordWriteRaceLost`, `brain/write-at-read-version.ts`), the old bytes were already gone: the tree held bytes the row did not
 * describe, a later read served them under the old size and hash, and the 409 had to say "the new bytes of the file were stored". Now each door
 * STAGES the bytes outside the tree, writes the row, and renames the staged file into place only after the row write committed and only while the
 * live row still names those bytes (`commitStaged` with `stillValid`, under the path lock); a refusal discards the staged file.
 *
 * ## The rule
 *
 * 1-3. REST whole upload, REST chunked upload and MCP `write_file`, lost race: `409`, `{ code: 'write_race_lost' }`, the sentence says nothing was
 *      written (one sentence on all three), the row is as it was, the disk holds the OLD bytes whose size and sha256 are the row's, and no staged
 *      `.tmp` is left in the stored-bytes temp area.
 * 5.   The same with a master secret: the old bytes read back, still encrypted at rest.
 * 6.   A FIRST write whose row write is refused: nothing at the path, no `.tmp`, the refusal rethrown.
 * 7-8. Two writers of one path, one held between its row write and its commit until the other finished: the disk and the row both carry the
 *      LAST row's bytes, whichever order (the first writer's commit is discarded, not renamed over the second's bytes).
 * 8a.  Two FIRST writes of one path, where each finds no record: both are saved, the later record is a rewrite with a version of its own, and the
 *      disk carries its bytes. The path is asked for twice and no more: a name that is taken each time is the failure it is.
 * 9.   The processing dispatch sees the committed bytes: at the instant before it, the disk's sha256 is the row's (overwrite and first write).
 * 10.  A delete of the path between the row write and the commit: nothing is renamed into the tree, and the staged file is discarded.
 * 11.  Controls: an overwrite with no race stores the new bytes on every door; the file-meta `PATCH` writes nothing on its own lost race.
 *
 * The race is made deterministic by a file row whose `seq` is stored as text: no version filter matches it, so every attempt misses. The
 * interleavings use the store's step seam (`setStoreFileStepsForTest`, `files/store-file.ts`), which runs inside the row step.
 *
 * ## Seen red
 *
 * On 071d2481c: 1 fails on the sentence ("the new bytes of the file were stored"), and with it the disk holds the NEW bytes; 2, 3 and 5 the same;
 * 6-10 fail on the missing step seam (`setStoreFileStepsForTest` is not exported).
 *
 * Run: node --test testing/standalone/a-file-write-that-loses-its-race-keeps-the-old-bytes-on-every-door-db.test.js  (a server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor } from './_push-door.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
import { parkWrites, settleWithin } from './_write-faults.mjs';

const skip = await mongoSkipReason();
const S = 'b380frace';
const CODE = 'write_race_lost';
const OLD = 'old bytes';
const NEW = 'new bytes!';
const P = 'p.txt';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

describe('a file write that loses its race keeps the old bytes on every door', { skip }, () => {
  let door; let server; let adminKey; let callTool; let rights; let diskPath; let stored; let store; let deleteFileCascade;

  before(async () => {
    door = await openPushDoor({ suite: 'b380_frace', spaces: [{ id: S, label: 'FRace', folders: [], meta: { suppressEmbeddings: true } }] });
    server = await listenApp();
    const tokens = await import('../../server/dist/auth/tokens.js');
    adminKey = (await tokens.createToken({ name: 'admin', admin: true })).plaintext;
    ({ callTool } = await import('../../server/dist/mcp/call-tool.js'));
    const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
    rights = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
    const { spaceRoot } = await import('../../server/dist/files/sandbox.js');
    diskPath = path.join(spaceRoot(S), P);
    stored = await import('../../server/dist/files/stored-bytes.js');
    store = await import('../../server/dist/files/store-file.js');
    ({ deleteFileCascade } = await import('../../server/dist/files/delete-cascade.js'));
  });
  after(async () => { await server?.close?.(); await door?.close(); });

  /** A file row no version filter matches (its `seq` stored as text), naming the old bytes that are under it. */
  beforeEach(async () => {
    await door.coll(S, 'files').deleteMany({});
    const now = new Date().toISOString();
    await door.coll(S, 'files').insertOne({ _id: P, spaceId: S, path: P, tags: ['kept'], description: 'kept', createdAt: now, updatedAt: now,
      sizeBytes: OLD.length, sha256: sha(OLD), seq: '5', pos: 5, posAtSeq: 5, author: { instanceId: 'x' } });
    fs.mkdirSync(path.dirname(diskPath), { recursive: true });
    fs.writeFileSync(diskPath, OLD);
  });
  afterEach(() => { store.setStoreFileStepsForTest?.(null); });

  const row = () => door.coll(S, 'files').findOne({ _id: P });
  const rest = async (method, url, { body, headers } = {}) => {
    const res = await fetch(`${server.url}${url}`, { method, headers: { Authorization: `Bearer ${adminKey}`, ...headers }, ...(body !== undefined ? { body } : {}),
      signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, body: json, text };
  };
  const octet = { 'Content-Type': 'application/octet-stream' };
  const upload = (content = NEW, p = P) => rest('POST', `/api/files/${S}?path=${p}`, { body: Buffer.from(content), headers: octet });
  const chunked = async (content = NEW) => {
    const bytes = Buffer.from(content); const mid = Math.floor(bytes.length / 2);
    const first = await rest('POST', `/api/files/${S}?path=${P}`, { body: bytes.subarray(0, mid), headers: { ...octet, 'Content-Range': `bytes 0-${mid - 1}/${bytes.length}` } });
    assert.equal(first.status, 202, `the first range was not staged: ${first.status} ${first.text}`);
    return rest('POST', `/api/files/${S}?path=${P}`, { body: bytes.subarray(mid), headers: { ...octet, 'Content-Range': `bytes ${mid}-${bytes.length - 1}/${bytes.length}` } });
  };
  const mcpWrite = async (content = NEW) => {
    const out = await callTool({ name: 'write_file', args: { space: S, path: P, content },
      caller: { rights, ip: '127.0.0.1', authMethod: 'pat', oidcSubject: null, transport: 'mcp', tokenId: 'b380frace', tokenLabel: 'b380frace' } });
    return { status: out.status, error: out.result.isError === true, body: out.result.structuredContent ?? null,
      text: (out.result.content ?? []).map(c => c.text ?? '').join('') };
  };
  const DOORS = { 'REST whole upload': upload, 'REST chunked upload': chunked, 'MCP write_file': mcpWrite };

  /** The `.tmp` entries the stored-bytes temp area holds now: a staged file nobody committed or discarded is one. */
  const tmpEntries = () => { try { return fs.readdirSync(stored.storedTmpDir()).filter(n => n.endsWith('.tmp')); } catch { return []; } };
  /** What a reader of the path gets (decrypted when the file is encrypted at rest). */
  const diskText = async () => (await stored.readStored(diskPath)).toString('utf8');
  const sawSeam = () => assert.equal(typeof store.setStoreFileStepsForTest, 'function', 'the store has no step seam (setStoreFileStepsForTest): the row step cannot be interleaved');

  /** The state a lost race must leave: the row as it was, and under it the OLD bytes, whose size and sha256 are the row's. */
  async function assertOldKept(before, out, label) {
    assert.deepEqual(await row(), before, `${label}: the file row changed`);
    const text = await diskText();
    assert.equal(text, OLD, `${label}: a lost race replaced the stored bytes, so the tree holds bytes the row does not describe (${out.text})`);
    assert.equal(sha(text), before.sha256, `${label}: the disk's sha256 is not the row's`);
    assert.equal(Buffer.byteLength(text), before.sizeBytes, `${label}: the disk's size is not the row's`);
    assert.deepEqual(tmpEntries(), [], `${label}: a staged file was left in the stored-bytes temp area`);
  }

  for (const [label, send] of Object.entries(DOORS)) {
    it(`${label}, lost race: 409 write_race_lost, "nothing was written", and the old bytes with the row's size and sha256`, async () => {
      const before = await row();
      const out = await send();
      if (out.error !== undefined) assert.equal(out.error, true, `${label} answered success: ${out.text}`);
      assert.equal(out.status, 409, `${label}: a lost race answered ${out.status} ${out.text}`);
      assert.equal(out.body?.code, CODE, `${label}: the 409 names its reason: ${out.text}`);
      assert.match(out.body?.error ?? '', /nothing was written/, `${label}: the sentence says what was left: ${out.text}`);
      await assertOldKept(before, out, label);
    });
  }

  it('all three doors give one sentence for a lost race', async () => {
    const sentences = [];
    for (const send of Object.values(DOORS)) {
      const out = await send();
      sentences.push(out.body?.error);
      fs.writeFileSync(diskPath, OLD);   // whatever the door left, the next door meets the old bytes again
    }
    assert.ok(sentences[0], 'the whole upload gave no sentence');
    assert.deepEqual(sentences, [sentences[0], sentences[0], sentences[0]], 'the doors answer one failure in different words');
    assert.match(sentences[0], /nothing was written/);
  });

  it('whole upload, lost race, with a master secret: the old bytes read back and stay encrypted at rest', async () => {
    const env = { YTHRIL_MASTER_KEY: crypto.randomBytes(32).toString('base64') };
    Object.assign(process.env, env);
    stored.resetStoredKeyCacheForTests();
    try {
      await stored.writeStored(diskPath, OLD);
      assert.equal(await stored.isStoredEncrypted(diskPath), true, 'fixture: the old bytes were not written encrypted');
      const before = await row();
      const out = await upload();
      assert.equal(out.status, 409, `${out.status} ${out.text}`);
      await assertOldKept(before, out, 'encrypted');
      assert.equal(await stored.isStoredEncrypted(diskPath), true, 'the old bytes are no longer encrypted at rest');
    } finally {
      delete process.env.YTHRIL_MASTER_KEY;
      stored.resetStoredKeyCacheForTests();
      fs.writeFileSync(diskPath, OLD);
    }
  });

  /** No row and no bytes at the path: a first write. */
  async function clearPath() {
    await door.coll(S, 'files').deleteMany({});
    fs.rmSync(diskPath, { force: true });
  }
  /** A live row at a real version naming the old bytes, written through the door itself. */
  async function seedLive() {
    await clearPath();
    const out = await upload(OLD);
    assert.ok(out.status === 201 || out.status === 202, `fixture: the seed upload was refused: ${out.status} ${out.text}`);
    assert.equal((await row())?.sha256, sha(OLD), 'fixture: the seed row does not name the old bytes');
  }

  it('a first write whose row write is refused: nothing at the path, no staged file, and the refusal rethrown', async () => {
    sawSeam();
    await clearPath();
    const refusal = new Error('b380: the row write is refused');
    store.setStoreFileStepsForTest({ beforeRow: async () => { throw refusal; } });
    await assert.rejects(() => store.storeFile(S, P, Buffer.from(NEW), { actor: { tokenLabel: 'b380' } }), (err) => err === refusal);
    assert.equal(fs.existsSync(diskPath), false, 'the bytes of a write whose row was refused landed at the path');
    assert.equal(await row(), null, 'fixture: a row was written');
    assert.deepEqual(tmpEntries(), [], 'a staged file was left in the stored-bytes temp area');
  });

  /**
   * Two writers of one path: `held` is stopped between its row write and its commit until `other` has answered. `other`'s row is then the last
   * row write, so the disk and the row must both carry `other`'s bytes: `held`'s commit finds the row naming another write's bytes and discards.
   */
  async function crossed(held, other) {
    sawSeam();
    await seedLive();
    let heldRowWritten; const rowWritten = new Promise((r) => { heldRowWritten = r; });
    let otherAnswered; const otherDone = new Promise((r) => { otherAnswered = r; });
    store.setStoreFileStepsForTest({
      afterRow: async ({ sha256 }) => { if (sha256 === sha(held)) { heldRowWritten(); await otherDone; } },
    });
    const heldOut = upload(held);
    await rowWritten;
    const otherOut = await upload(other);
    otherAnswered();
    const heldRes = await heldOut;
    assert.ok([201, 202].includes(otherOut.status), `the second writer was refused: ${otherOut.status} ${otherOut.text}`);
    assert.ok([201, 202].includes(heldRes.status), `the held writer was refused: ${heldRes.status} ${heldRes.text}`);
    const r = await row();
    assert.equal(r?.sha256, sha(other), 'fixture: the row is not the last row write\'s');
    assert.equal(sha(await diskText()), r.sha256, 'two writers ended crossed: the row names one writer\'s bytes and the disk holds the other\'s');
    assert.deepEqual(tmpEntries(), [], 'the discarded commit left its staged file');
  }

  it('two writers of one path, A held after its row write: the disk and the row both carry B\'s bytes', async () => {
    await crossed('writer A bytes', 'writer B bytes, longer');
  });

  it('the same with the order reversed, B held: the disk and the row both carry A\'s bytes', async () => {
    await crossed('writer B bytes, longer', 'writer A bytes');
  });

  /** What a deletion leaves at the path of a file: a row that says when, and no file. */
  async function deletedPath() {
    await seedLive();
    await deleteFileCascade(S, P);
    assert.equal((await row())?.feedMarker, true, 'fixture: the deletion left no mark at the path');
  }

  for (const [label, prepare] of [['where no file was', clearPath], ['where a file was deleted', deletedPath]]) {
    it(`two first writes of one path, ${label}: both are saved, and one record names the bytes on the disk`, async () => {
      await prepare();
      const park = parkWrites(Object.getPrototypeOf(door.mongo.col('x')));
      let gate; let held;
      try {
        gate = park.arm(`${S}_files`);
        held = upload('writer A bytes');
        const stopped = await settleWithin(gate.reached, 10_000);
        assert.ok(stopped.settled, 'fixture: the first writer never came to its record');
        const other = await upload('writer B bytes, longer');
        assert.ok([201, 202].includes(other.status), `the second writer was refused: ${other.status} ${other.text}`);
        const between = await row();
        assert.equal(between?.sha256, sha('writer B bytes, longer'), 'fixture: the second writer has no record');
        gate.release();
        const res = await held;
        assert.ok([201, 202].includes(res.status), `the first writer was refused: ${res.status} ${res.text}`);
        const rows = await door.coll(S, 'files').find({}).toArray();
        assert.equal(rows.length, 1, 'the path has no record, or two');
        const [r] = rows;
        assert.equal(r.sha256, sha('writer A bytes'), 'the record is not the last write\'s');
        assert.equal(sha(await diskText()), r.sha256, 'the record names one writer\'s bytes and the disk holds the other\'s');
        assert.ok(r.seq > between.seq, `the rewrite has the version ${r.seq}, and the record it replaced has ${between.seq}`);
        assert.equal(r.createdAt, between.createdAt, 'the rewrite is a new record');
        assert.deepEqual(tmpEntries(), [], 'a staged file was left');
      } finally { gate?.release(); park.restore(); await held; }
    });
  }

  it('a path whose record is refused as taken at each try: asked for twice, then the failure goes out and nothing is stored', async () => {
    await clearPath();
    const proto = Object.getPrototypeOf(door.mongo.col('x'));
    const original = proto.insertOne;
    let asked = 0;
    proto.insertOne = async function refused(...args) {
      if (this.collectionName !== `${S}_files`) return original.apply(this, args);
      asked += 1;
      throw Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
    };
    try {
      await assert.rejects(() => store.storeFile(S, P, Buffer.from(NEW), {}), (err) => err.code === 11000);
    } finally { proto.insertOne = original; }
    assert.equal(asked, 2);
    assert.equal(fs.existsSync(diskPath), false, 'the bytes of a write without a record landed at the path');
    assert.deepEqual(tmpEntries(), [], 'a staged file was left');
  });

  for (const [label, prepare] of [['an overwrite', seedLive], ['a first write', clearPath]]) {
    it(`the processing dispatch sees the committed bytes, for ${label}`, async () => {
      sawSeam();
      await prepare();
      const seen = [];
      store.setStoreFileStepsForTest({
        beforeDispatch: async () => { seen.push({ disk: sha(await diskText()), row: (await row())?.sha256 }); },
      });
      const out = await upload(NEW);
      assert.ok([201, 202].includes(out.status), `${out.status} ${out.text}`);
      assert.equal(seen.length, 1, 'the dispatch step was not reached once');
      assert.equal(seen[0].row, sha(NEW), 'fixture: the row did not name the new bytes at dispatch');
      assert.equal(seen[0].disk, seen[0].row, 'the dispatcher ran while the disk held other bytes than the row names');
    });
  }

  it('a delete of the path between the row write and the commit: nothing is renamed into the tree, and the staged file is discarded', async () => {
    sawSeam();
    await seedLive();
    store.setStoreFileStepsForTest({ afterRow: async () => { await deleteFileCascade(S, P); } });
    await upload(NEW);
    assert.equal(fs.existsSync(diskPath), false, 'the write\'s bytes were renamed into the tree after the path was deleted');
    assert.deepEqual(tmpEntries(), [], 'the staged file was left in the stored-bytes temp area');
  });

  for (const [label, send] of Object.entries(DOORS)) {
    it(`control, ${label}: an overwrite with no race stores the new bytes`, async () => {
      await seedLive();
      const out = await send(NEW);
      if (out.error !== undefined) assert.equal(out.error, false, `${label}: ${out.status} ${out.text}`);
      else assert.ok(out.status === 201 || out.status === 202, `${label}: ${out.status} ${out.text}`);
      assert.equal(await diskText(), NEW, `${label}: the overwrite did not store its bytes`);
      assert.equal((await row())?.sha256, sha(NEW), `${label}: the row does not name the new bytes`);
    });
  }

  it('control, the file-meta PATCH: 409 write_race_lost, and nothing was written', async () => {
    const before = await row();
    const out = await rest('PATCH', `/api/brain/spaces/${S}/files?path=${P}`, { body: JSON.stringify({ tags: ['changed'] }), headers: { 'Content-Type': 'application/json' } });
    assert.equal(out.status, 409, `a lost race answered ${out.status} ${out.text}`);
    assert.equal(out.body?.code, CODE, out.text);
    assert.match(out.body?.error ?? '', /nothing was written/);
    assert.deepEqual(await row(), before, 'a lost race writes nothing');
    assert.equal(fs.readFileSync(diskPath, 'utf8'), OLD, 'a metadata write touches no bytes');
  });
});
