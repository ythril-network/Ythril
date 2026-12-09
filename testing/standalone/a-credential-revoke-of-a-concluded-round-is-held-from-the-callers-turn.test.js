/**
 * The revocation of a peer's credentials that a concluded round asks for is background work from the turn of the call that concluded it
 * (bundle-446 fix round, finding F17).
 *
 * ## What it prevents
 *
 * A rejected joiner (a vetoed or expired `join` round) and an ejected member (a passed `remove` round) have their credentials revoked a tick after
 * the round concludes, so the caller's `saveConfig` and the member notice run first. The call that revoked (`revokePeerCredentialsBehind`) held its
 * work only when that tick ran, so a wait or a shutdown drain made right after the round concluded found nothing, and closed the store under a
 * revocation that was about to start.
 *
 * ## The case
 *
 * Each round is concluded, and the work of kind `peer-credential-revoke` is read in the same turn: it is there, and it ends.
 *
 * Run: node --test testing/standalone/a-credential-revoke-of-a-concluded-round-is-held-from-the-callers-turn.test.js (after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backgroundSettled } from '../_shared/background-settled.mjs';

const SELF = 'aaaaaaaa-0000-4000-8000-000000005e1f';
const P1 = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const P2 = 'aaaaaaaa-0000-4000-8000-0000000000a2';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-revoke-held-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');

const NOW = Date.parse('2026-10-09T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

before(async () => {
  const loader = await import('../../server/dist/config/loader.js');
  fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
    instanceId: SELF, instanceLabel: 'self', tokens: [], networks: [],
    spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [] }],
  }), { mode: 0o600 });
  loader.loadConfig();
});
after(() => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ } });

const member = (instanceId) => ({ instanceId, label: instanceId.slice(-2), url: `http://${instanceId.slice(-2)}` });
const net = (members) => ({ id: 'n', label: 'N', type: 'closed', spaces: ['general'], members: members.map(member), pendingRounds: [], votingDeadlineHours: 24 });
const cast = (instanceId, vote) => ({ instanceId, vote, castAt: iso(NOW - 120_000) });
const round = (over) => ({
  roundId: 'r1', subjectLabel: 'Subject', subjectUrl: '', openedAt: iso(NOW - 3_600_000), deadline: iso(NOW + 3_600_000), votes: [], concluded: false, ...over,
});

describe('the revocation a concluded round asks for is held from the caller\'s turn', () => {
  it('a vetoed join round: the joiner\'s credentials are being revoked as work of the instance, in the turn that concluded it', async () => {
    const { concludeRoundIfReady } = await import('../../server/dist/sync/governance.js');
    const work = await import('../../server/dist/util/background-work.js');
    const r = round({ type: 'join', subjectInstanceId: P2, votes: [cast(P1, 'yes'), cast(SELF, 'veto')] });
    assert.equal(concludeRoundIfReady(net([P1]), r, NOW), false);
    assert.equal(r.outcome, 'vetoed', 'the round did not end vetoed: the case does not reach what it asks');
    assert.equal(work.backgroundWorkInFlight({ kind: 'peer-credential-revoke' }).length, 1, 'the revocation is not held until its tick: a wait made now finds nothing');
    await backgroundSettled({ kind: 'peer-credential-revoke' }, { what: 'the revocation of the rejected joiner' });
  });

  it('a passed remove round: the ejected member\'s credentials are being revoked as work of the instance, in the turn that concluded it', async () => {
    const { concludeRoundIfReady } = await import('../../server/dist/sync/governance.js');
    const work = await import('../../server/dist/util/background-work.js');
    const r = round({ type: 'remove', subjectInstanceId: P2, votes: [cast(P1, 'yes'), cast(SELF, 'yes')] });
    assert.equal(concludeRoundIfReady(net([P1, P2]), r, NOW), true);
    assert.equal(work.backgroundWorkInFlight({ kind: 'peer-credential-revoke' }).length, 1, 'the revocation is not held until its tick: a wait made now finds nothing');
    await backgroundSettled({ kind: 'peer-credential-revoke' }, { what: 'the revocation of the ejected member' });
  });
});
