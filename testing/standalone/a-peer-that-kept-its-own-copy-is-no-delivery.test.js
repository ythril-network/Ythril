/**
 * A push the peer answered by keeping its own copy is not a delivery (bundle-47, Q-410, review finding F1).
 *
 * ## What was true before
 *
 * The receiver decides a push over a live file as the pull decides it: other bytes over a file that is not the agreed version land beside it
 * as a conflict copy (`200 { conflict: { path } }`), and the agreed version sent again after the receiver moved on stores nothing
 * (`200 { skipped: 'older' }`). The sender read every 2xx without `tombstoned` as `delivered`, so it recorded the receiver as holding
 * its bytes. Its next pull then found the receiver's own version, took its own copy for the agreed one and replaced it: the sender's
 * edit was overwritten on the sender, kept only as the receiver's instance-local conflict copy.
 *
 * ## What holds now
 *
 * Both answers are `kept` (the peer kept its own copy): no agreed hash is recorded for them, and the caller does not send the same bytes
 * again while they are unchanged. A completed upload (`201 { path, sha256 }`) is still `delivered`, on the single body and the chunked door.
 *
 * Run: node --test testing/standalone/a-peer-that-kept-its-own-copy-is-no-delivery.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripComments } from './_strip-comments.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-b47-kept-'));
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

describe('a push the peer answered by keeping its own copy is not a delivery', () => {
  for (const [what, json] of [['a conflict copy', { path: 'a.txt', sha256: 'x', conflict: { path: 'a_2026_peer.txt' } }], ['an older version', { path: 'a.txt', sha256: 'x', skipped: 'older' }]]) {
    it(`single body: ${what} is kept, not delivered`, async () => {
      const f = fileOf(`single-${what.length}.bin`, Buffer.from(`bytes for ${what}`));
      const out = await push.pushStoredFile({ peerId: 'p1', ...f, send: peerAnswering({ status: 200, json }) });
      assert.equal(out.kind, 'kept', `read as ${out.kind}: the sender records an agreement the receiver never made, and its next pull overwrites its own edit`);
    });

    it(`chunked: ${what} on the completing range is kept, not delivered`, async () => {
      const f = fileOf(`chunked-${what.length}.bin`, Buffer.alloc(push.PROBE_BYTES * 3, 5));
      const out = await push.pushStoredFile({ peerId: 'p2', ...f, send: peerAnswering({ status: 200, json }) });
      assert.equal(out.kind, 'kept', `read as ${out.kind}`);
    });
  }

  it('a completed upload is still delivered, single and chunked (control)', async () => {
    const small = fileOf('small.bin', Buffer.from('small'));
    const big = fileOf('big.bin', Buffer.alloc(push.PROBE_BYTES * 3, 9));
    const one = await push.pushStoredFile({ peerId: 'p3', ...small, send: peerAnswering({ status: 201, json: { path: 'small.bin', sha256: small.sha256 } }) });
    const many = await push.pushStoredFile({ peerId: 'p3', ...big, send: peerAnswering({ status: 201, json: { path: 'big.bin', sha256: big.sha256 } }) });
    assert.deepEqual([one.kind, many.kind], ['delivered', 'delivered']);
  });

  // Every success answer a release has given to the request that completes an upload. One read as a failure is sent again at every cycle, for good.
  const HASH = 'a'.repeat(64);
  const RELEASED = [
    ['stored', { status: 201, json: { path: 'f.bin', sha256: HASH } }, 'delivered'],
    ['stored, its search entry still being made', { status: 202, json: { path: 'f.bin', sha256: HASH, embeddingStatus: 'pending' } }, 'delivered'],
    ['ignored, because the peer makes the file itself', { status: 200, json: { ignored: 'instance-local' } }, 'delivered'],
    ['erased there by a deletion', { status: 200, json: { tombstoned: true } }, 'tombstoned'],
  ];
  /** Stands in the answers above for the hash of the file being sent, which this puts in. */
  const naming = (answer, sha256) => (answer.json.sha256 === undefined ? answer : { ...answer, json: { ...answer.json, sha256 } });
  // A member that still holds the ranges of an earlier try has the whole file with the first range of this one, and answers for the file then.
  for (const [what, answer, kind] of [...RELEASED, ['a conflict copy', { status: 200, json: { sha256: 'x', conflict: { path: 'f_2026_peer.bin' } } }, 'kept']]) {
    it(`first range: "${what}" is ${kind}, and no further range is sent`, async () => {
      const file = fileOf('early.bin', Buffer.alloc(push.PROBE_BYTES * 3, 7));
      let requests = 0;
      const out = await push.pushStoredFile({ peerId: 'p7', ...file, send: async () => { requests++; return naming(answer, file.sha256); } });
      assert.equal(out.kind, kind, `read as ${out.kind}`);
      assert.equal(requests, 1, 'the rest of the file was sent after the member had answered for all of it');
    });
  }
  // The ranges of an earlier try make up another version of the file. The member finds that out with the first range of this one, and drops them all.
  const WRONG_HASH = { status: 422, json: { error: 'the assembled upload is not the file promised' } };
  it('a wrong hash that the member finds before the last range is about ranges of an earlier try: this file is offered again', async () => {
    const out = await push.pushStoredFile({ peerId: 'p8', ...fileOf('after-another.bin', Buffer.alloc(push.PROBE_BYTES * 3, 3)), send: async () => WRONG_HASH });
    assert.equal(out.kind, 'failed', `read as ${out.kind}: the file is not offered again, although the member never got to see it`);
    assert.equal(out.status, 422);
  });
  it('control: a wrong hash after the last range is a refusal of these bytes, and so is a malformed request at any range', async () => {
    const file = fileOf('refused.bin', Buffer.alloc(push.PROBE_BYTES * 3, 4));
    const last = await push.pushStoredFile({ peerId: 'p9', ...file, send: peerAnswering(WRONG_HASH) });
    const malformed = await push.pushStoredFile({ peerId: 'p9', ...file, send: async () => ({ status: 400, json: { error: 'malformed' } }) });
    assert.deepEqual([last.kind, last.about, malformed.kind, malformed.about], ['refused', 'bytes', 'refused', 'bytes']);
  });
  // Every release gives its reason with these two statuses. One without a reason comes from something in between, such as a proxy's error page.
  for (const status of [400, WRONG_HASH.status]) {
    it(`a ${status} that gives no reason is not the member's refusal of these bytes: the file is offered again`, async () => {
      const out = await push.pushStoredFile({ peerId: 'p10', ...fileOf('between.bin', Buffer.from('small')), send: async () => ({ status, json: {} }) });
      assert.deepEqual([out.kind, out.status], ['failed', status], `read as ${out.kind}: the file is not offered again, although the member never refused it`);
    });
  }

  // A success status with a body no release sends for a stored file.
  const SAYS_NOTHING = [
    ['an empty body', { status: 200, json: {} }],
    ['a body that is only `ok`', { status: 200, json: { status: 'ok' } }],
    ['a range received and nothing completed', { status: 202, json: { path: 'f.bin', received: 1 } }],
  ];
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

  it('the file push records an agreed hash only for a delivery (source gate)', () => {
    const src = stripComments(readFileSync('server/src/sync/file-sync.ts', 'utf8'));
    const block = src.slice(src.indexOf('await pushStoredFile('), src.indexOf('await pushStoredFile(') + 2500);
    assert.match(block, /outcome\.kind === 'kept'/, 'the push loop has no branch for a peer that kept its own copy');
    const keptBranch = block.slice(block.indexOf("outcome.kind === 'kept'"), block.indexOf('} else', block.indexOf("outcome.kind === 'kept'")));
    assert.doesNotMatch(keptBranch, /recordSyncBase\(/, 'the kept branch records an agreed hash');
  });
});
