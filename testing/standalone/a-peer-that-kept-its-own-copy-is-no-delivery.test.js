/**
 * Which answers to an upload are a delivery: only the member's own answer that it stored these bytes, or that it makes the file itself.
 *
 * Every success answer a release has given to the request that completes an upload is read as what it says, on the single body and on the last range of a
 * chunked one. A success status with any other body is no delivery.
 *
 * Run: node --test testing/standalone/a-peer-that-kept-its-own-copy-is-no-delivery.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-b508-kept-'));
process.env['DATA_ROOT'] = root;

let push;
before(async () => { push = await import('../../server/dist/sync/file-push.js'); });
after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ } });
beforeEach(() => { push.forgetPeerBodyLimits(); });

const fileOf = (name, bytes) => {
  const abs = path.join(root, name);
  fs.writeFileSync(abs, bytes);
  return { abs, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
};
/** A peer that answers every range `202` and the last one `last`. */
const peerAnswering = (last) => async (req) => {
  const range = req.headers['Content-Range'];
  if (!range) return last;
  const [, end, total] = /bytes \d+-(\d+)\/(\d+)/.exec(range);
  return Number(end) + 1 >= Number(total) ? last : { status: 202, json: { received: Number(end) + 1 } };
};

/** Stands in the answers below for the hash of the file being sent, which `naming` puts in. */
const HASH = 'a'.repeat(64);
const naming = (answer, sha256) => (answer.json.sha256 === undefined ? answer : { ...answer, json: { ...answer.json, sha256 } });
/** One read as a failure is sent again at every cycle, for good. */
const RELEASED = [
  ['stored', { status: 201, json: { path: 'f.bin', sha256: HASH } }, 'delivered'],
  ['stored, its search entry still being made', { status: 202, json: { path: 'f.bin', sha256: HASH, embeddingStatus: 'pending' } }, 'delivered'],
  ['ignored, because the peer makes the file itself', { status: 200, json: { ignored: 'instance-local' } }, 'delivered'],
  ['erased there by a deletion', { status: 200, json: { tombstoned: true } }, 'tombstoned'],
  ['the peer kept its own copy, ours lies beside it', { status: 200, json: { path: 'f.bin', sha256: HASH, conflict: { path: 'f_copy.bin' } } }, 'kept'],
  ['the peer kept its own copy, ours is older', { status: 200, json: { path: 'f.bin', sha256: HASH, skipped: 'older' } }, 'kept'],
];
/** A success status with a body no release sends for a stored file. */
const SAYS_NOTHING = [
  ['an empty body', { status: 200, json: {} }],
  ['a body that is only `ok`', { status: 200, json: { status: 'ok' } }],
  ['a range received and nothing completed', { status: 202, json: { path: 'f.bin', received: 1 } }],
];

/** A member that still holds the ranges of an earlier try has the whole file with the first range of this one, and answers for the file then. */
describe('an answer for the whole file ends the upload, whichever range it comes to', () => {
  for (const [what, answer, kind] of RELEASED) {
    it(`first range: "${what}" is ${kind}, and no further range is sent`, async () => {
      const file = fileOf('early.bin', Buffer.alloc(64 * 1024 * 3, 7));
      let requests = 0;
      const out = await push.pushStoredFile({ peerId: 'p7', ...file, send: async () => { requests++; return naming(answer, file.sha256); } });
      assert.equal(out.kind, kind, `read as ${out.kind}`);
      assert.equal(requests, 1, 'the rest of the file was sent after the member had answered for all of it');
    });
  }
});

describe('only the member\'s own answer that it stored the bytes is a delivery', () => {
  for (const [door, bytes] of [['single body', Buffer.from('small')], ['last range', Buffer.alloc(64 * 1024 * 3, 9)]]) {
    for (const [what, answer, kind] of RELEASED) {
      it(`${door}: "${what}" is ${kind}`, async () => {
        const file = fileOf('released.bin', bytes);
        const out = await push.pushStoredFile({ peerId: 'p4', ...file, send: peerAnswering(naming(answer, file.sha256)) });
        assert.equal(out.kind, kind, `read as ${out.kind}: a real answer of a member is misread`);
      });
    }
    it(`${door}: the hash of other bytes than the ones sent is no delivery`, async () => {
      const out = await push.pushStoredFile({ peerId: 'p6', ...fileOf('other.bin', bytes), send: peerAnswering({ status: 201, json: { path: 'f.bin', sha256: HASH } }) });
      assert.equal(out.kind, 'failed', `read as ${out.kind}: the member holds other bytes than the agreement would say`);
      assert.match(out.error, /other bytes/);
    });
    for (const [what, answer] of SAYS_NOTHING) {
      it(`${door}: ${what} is no delivery, whatever the status says`, async () => {
        const out = await push.pushStoredFile({ peerId: 'p5', ...fileOf('silent.bin', bytes), send: peerAnswering(answer) });
        assert.equal(out.kind, 'failed', `read as ${out.kind}: an agreement is recorded that the member never made`);
      });
    }
  }
});
