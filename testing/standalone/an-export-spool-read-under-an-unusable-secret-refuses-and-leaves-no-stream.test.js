/**
 * An encrypted export spool read under a master secret that cannot be resolved is refused, and the refusal leaves no read stream behind (bundle-440, fix round 6).
 *
 * ## What it prevents
 *
 * `plainFrom` in `server/src/sync/export-stream.ts` makes the chunked decryptor with `resolveMasterSecret()`, and that call throws when the configured
 * secret is unusable (a `YTHRIL_MASTER_KEY` that is not 32 bytes; an absent secret does not throw there, the decryptor refuses at its first chunk).
 * When the read stream was made first, the throw left it behind: it still opened its descriptor on a later tick, and the failed open of a file removed
 * right after the refusal had no listener, so the process raised an uncaught ENOENT. The decryptor is now made BEFORE the stream. This file holds that
 * order through the exported caller `indexExportBody` (its first read of the body is `plainFrom(file, 0)`): the refusal is raised, the spool is removed
 * at once, and nothing reaches the process afterwards.
 *
 * Red on the code before fix round 6 (35058bc64~1): the late ENOENT of the stream left behind reaches `uncaughtException`.
 * The sister case for the stored-file read is in `a-stored-file-read-keeps-its-refusals-and-its-stream.test.js`.
 *
 * No database. Run: node --test testing/standalone/an-export-spool-read-under-an-unusable-secret-refuses-and-leaves-no-stream.test.js
 * (requires a prior `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { elapse } from '../_shared/sleep.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-b440-spool-'));

let box, exportStream;
before(async () => {
  box = await import('../../server/dist/config/secretbox.js');
  exportStream = await import('../../server/dist/sync/export-stream.js');
});
after(() => {
  for (const k of ['YTHRIL_MASTER_KEY', 'YTHRIL_MASTER_PASSPHRASE']) delete process.env[k];
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
});

/** Put exactly this secret in force (or none). */
function withSecret(env) {
  for (const k of ['YTHRIL_MASTER_KEY', 'YTHRIL_MASTER_PASSPHRASE']) delete process.env[k];
  Object.assign(process.env, env);
}

/** An encrypted spool of a valid export body, written under a fresh key. */
function encryptedSpool(name) {
  const body = Buffer.from(JSON.stringify({ exportedAt: '2026-11-01T00:00:00.000Z', spaceId: 's', facts: [{ _id: 'a', spaceId: 's', fact: 'a', tags: [], seq: 1 }] }));
  const abs = path.join(root, name);
  fs.writeFileSync(abs, box.encryptChunked(body, box.deriveKey({ kind: 'key', key: crypto.randomBytes(32) })));
  return abs;
}

describe('an encrypted export spool read under an unusable master secret', () => {
  it('is refused, and a spool removed at once raises nothing later: no read stream exists until the decryptor has been made', async () => {
    const abs = encryptedSpool('locked.spool');
    assert.ok(box.isChunkedEnvelope(fs.readFileSync(abs).subarray(0, 128), fs.statSync(abs).size), 'fixture: the spool is not a chunked envelope');
    withSecret({ YTHRIL_MASTER_KEY: 'not-32-bytes' });
    const late = [];
    const onUncaught = (e) => late.push(e);
    process.on('uncaughtException', onUncaught);
    try {
      await assert.rejects(exportStream.indexExportBody(abs), (e) => /YTHRIL_MASTER_KEY/.test(String(e?.message)), 'the read under an unusable key was not refused for the key');
      fs.rmSync(abs, { force: true });
      // A stream made before the refusal opens its descriptor on a later tick; the open of a removed file then fails with nobody listening.
      await elapse(100, 'absence window: the open of the removed spool would fail on a tick after the refusal, and its error would reach the process by then');
    } finally { process.off('uncaughtException', onUncaught); }
    assert.deepEqual(late.map((e) => e?.message), [], 'a refused read left a read stream behind: its late open error reached the process');
  });
});
