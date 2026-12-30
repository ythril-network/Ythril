/**
 * Parts of an upload that do not fit together say nothing about the file: the door drops them and asks for the file again, and never blames its bytes.
 *
 * ## The rule (`UploadPartsDoNotFit`, `files/chunks.ts`), at the last step of an upload in parts, for a person and for a member alike
 *
 *  1. Parts that leave a gap or overlap are answered `409` with `code: "upload_parts_do_not_fit"`. Nothing is stored, and a file that stands at the path stays
 *     as it is.
 *  2. The parts are gone after that answer, so the same file sent again from its first part is stored, whole.
 *  3. The sending member takes that answer for a failure of the moment and never for a refusal of the bytes, so it offers the file again: the sender of
 *     this release, and the one of the release line before it, which is run as it shipped.
 *  4. A part that this server cannot read back any more (damaged on the disk, or written under another key) is no reason to refuse the file either: the
 *     answer is the server's fault it is, every part is dropped, and the file sent again is stored.
 *
 * Parts of two sizes meet when a try ends early and the next one cuts the file differently, for example after the receiver's limit was changed.
 *
 * Run: node --test testing/standalone/parts-that-do-not-fit-are-sent-again-db.test.js   (requires a prior build of server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { peerToken } from './_push-door.mjs';
import { openPullDoor, PEER } from './_pull-door.mjs';
import { openByteDoor, USER_TOKEN } from './_byte-door.mjs';
import { loadRelease, releaseSkipReason } from './_previous-release.mjs';

/** The sender a member on the release line before this one runs. */
const EARLIER_RELEASE = 'v6.5.15';
const SENDER = 'server/src/sync/file-push.ts';

const skip = (await mongoSkipReason()) || privateAddressSkipReason() || releaseSkipReason(EARLIER_RELEASE);

const S = 'partsfit';
const FILE = 'plan.bin';
const CODE = 'upload_parts_do_not_fit';
/** The file, and how the two tries cut it: the first ends after its third part, the second one sends larger parts. */
const TEXT = 'abcdefghijkl';
const EARLIER = [[0, 1], [2, 4], [5, 7]];
const NOW = [[0, 1], [2, 7], [8, 11]];

describe('parts of an upload that do not fit together', { skip }, () => {
  let door, bytes;
  const at = () => path.join(door.localFilesRoot(S), FILE);
  const stored = () => (fs.existsSync(at()) ? fs.readFileSync(at(), 'utf8') : null);
  const staged = () => {
    const root = path.join(process.env['DATA_ROOT'], '.chunks', S);
    return fs.existsSync(root) ? fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).length : 0;
  };
  const part = (token, [from, to]) => bytes.post({
    space: S, path: FILE, token, bytes: Buffer.from(TEXT.slice(from, to + 1)), range: `bytes ${from}-${to}/${TEXT.length}`,
  });

  /** Send `parts` in order until an answer is not "received so far": that answer, or the last one. */
  async function send(token, parts) {
    let answer;
    for (const p of parts) {
      answer = await part(token, p);
      if (answer.code !== 202 || answer.body?.sha256 !== undefined) break;
    }
    return answer;
  }

  before(async () => {
    door = await openPullDoor({ suite: 'partsfit', spaces: [S], files: true, meta: { [S]: { suppressEmbeddings: true } } });
    bytes = await openByteDoor();
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => {
    await door.reset();
    fs.rmSync(path.join(process.env['DATA_ROOT'], '.chunks', S), { recursive: true, force: true });
  });

  for (const [who, token] of [['a person', USER_TOKEN], ['a member', peerToken(PEER)]]) {
    it(`${who}: they are dropped and asked for again, and the next try is stored whole`, async () => {
      for (const p of EARLIER) assert.equal((await part(token, p)).code, 202, 'fixture: a part of the earlier try was not taken');
      const answer = await send(token, NOW);
      assert.deepEqual({ status: answer.code, code: answer.body?.code, stored: stored(), staged: staged() },
        { status: 409, code: CODE, stored: null, staged: 0 }, JSON.stringify(answer.body));
      const again = await send(token, NOW);
      assert.equal(typeof again.body?.sha256, 'string', `the file sent again was not taken: ${again.code} ${JSON.stringify(again.body)}`);
      assert.equal(stored(), TEXT);
    });

    it(`${who}: a file that stands at the path stays as it is`, async () => {
      const whole = await bytes.post({ space: S, path: FILE, token, bytes: Buffer.from('an older version') });
      assert.ok(whole.code === 201 || whole.code === 202, `fixture: ${whole.code} ${JSON.stringify(whole.body)}`);
      for (const p of EARLIER) await part(token, p);
      const answer = await send(token, NOW);
      assert.equal(answer.code, 409, JSON.stringify(answer.body));
      assert.equal(stored(), 'an older version');
    });
  }

  it('a part that cannot be read back is dropped with the others, and the next try is stored whole', async () => {
    const [first, second, last] = NOW;
    for (const p of [first, second]) assert.equal((await part(USER_TOKEN, p)).code, 202, 'fixture: a part was not taken');
    const [upload] = fs.readdirSync(path.join(process.env['DATA_ROOT'], '.chunks', S));
    const name = path.join(process.env['DATA_ROOT'], '.chunks', S, upload, `${second[0]}-${second[1] - second[0] + 1}.bin`);
    assert.ok(fs.existsSync(name), 'fixture: the part is not staged under this name');
    const { encryptChunked } = await import('../../server/dist/config/secretbox.js');
    fs.writeFileSync(name, encryptChunked(Buffer.from('cdefgh'), { key: randomBytes(32), kdf: 'raw' }));

    const answer = await part(USER_TOKEN, last);
    assert.equal(answer.code, 500, `fixture: the part was read: ${JSON.stringify(answer.body)}`);
    assert.deepEqual({ stored: stored(), staged: staged() }, { stored: null, staged: 0 }, 'the part that cannot be read stays, and ends every later try');
    const again = await send(USER_TOKEN, NOW);
    assert.equal(typeof again.body?.sha256, 'string', `the file sent again was not taken: ${again.code} ${JSON.stringify(again.body)}`);
    assert.equal(stored(), TEXT);
  });

  for (const [who, load] of [
    ['this release', async () => ({ sender: await import('../../server/dist/sync/file-push.js'), cleanup: () => {} })],
    [`the release line before it (${EARLIER_RELEASE})`, async () => {
      const { modules, cleanup } = await loadRelease([SENDER], { tag: EARLIER_RELEASE });
      return { sender: modules[SENDER], cleanup };
    }],
  ]) {
    it(`the sender of ${who} takes the door's answer for a failure of the moment, not for a refusal of the bytes`, async () => {
      for (const p of EARLIER) assert.equal((await part(peerToken(PEER), p)).code, 202, 'fixture: a part of the earlier try was not taken');
      const { code: status, body: json } = await send(peerToken(PEER), NOW);
      assert.ok(status >= 400, `fixture: the parts were taken: ${status} ${JSON.stringify(json)}`);
      const { sender, cleanup } = await load();
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'partsfit-'));
      try {
        fs.writeFileSync(path.join(dir, FILE), TEXT);
        const outcome = await sender.pushStoredFile({
          peerId: 'a-member-of-this-case', abs: path.join(dir, FILE), size: TEXT.length, sha256: 'a'.repeat(64), send: async () => ({ status, json }),
        });
        assert.equal(outcome.kind, 'failed', `the file is not offered again: ${JSON.stringify(outcome)}`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        cleanup();
      }
    });
  }
});
