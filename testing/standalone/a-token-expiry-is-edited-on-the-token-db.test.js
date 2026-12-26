/**
 * A token's expiry is edited on the token: `PATCH /api/tokens/:id` takes `expiresAt` (bundle-33, Q-122).
 *
 * ## The defect
 *
 * `expiresAt` was set at minting and only echoable afterwards: a PATCH with a different value was refused as "set when the token is
 * minted". Extending a token's life, or ending it, meant revoking it and minting a replacement, which rotates a secret every client holds.
 *
 * ## What is held, on the real application over loopback with a real bearer
 *
 * - A later date is stored and read back; `null` stores "never". A date in the past is refused on the edit by name (it would cut
 *   every client off at once; revoke is the door for ending a token now), while create keeps taking one; an expired token's stored
 *   past expiry sent back is an echo and still round-trips.
 * - A malformed date is refused with the body create gives for the same value: one validation for both routes.
 * - The stored value echoed back still round-trips; an echo alone is still "nothing to change".
 * - A peer-bound token's expiry is its network's (`adoptPeerToken` lifts it when the handshake completes; "no caller may lift a peer
 *   token's expiry by hand"): a changed `expiresAt` on one is refused by name and nothing is written.
 * - The `token.update` audit row records the expiry change, from and to.
 *
 * ## Seen red
 *
 * On 8d46febfa every edit of `expiresAt` answers 400 "Cannot change `expiresAt` on this route", and the audit allowlist has no
 * `expiresAt`. On 80353e8ca a past date on the edit answers 200 and is stored.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-token-expiry-is-edited-on-the-token-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { removeInstanceDir } from './_vote-round-instance.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
import { tempInstance, boot } from './_round-open-fixtures.mjs';
import { auditRowsOf } from './_audit-rows.mjs';
import { codeAtStep } from '../_shared/totp-codes.mjs';
import { keepEnv } from '../_shared/env-kept.mjs';
import { readFileSync, mkdirSync } from 'node:fs';
import { stripComments } from './_strip-comments.mjs';

const restoreEnv = keepEnv(['SKIP_AUTH_RATE_LIMIT', 'SKIP_GLOBAL_RATE_LIMIT']);
const dir = tempInstance('ythril-q122-expiry-');
const skip = await mongoSkipReason();

const LATER = '2099-06-30T00:00:00.000Z';
const PAST = '2001-01-01T00:00:00.000Z';
const MALFORMED = 'next tuesday';

describe('PATCH /api/tokens/:id edits a token\'s expiry (real app)', { skip }, () => {
  let server; let tokens; let loader; let mongo; let adminKey;
  before(async () => {
    mongo = await openTestMongo('q122expiry');
    await boot(dir, { networks: [] });
    loader = await import('../../server/dist/config/loader.js');
    tokens = await import('../../server/dist/auth/tokens.js');
    adminKey = (await tokens.createToken({ name: 'admin', admin: true })).plaintext;
    server = await listenApp();
  });
  after(async () => {
    await server?.close();
    await closeTestMongo();
    removeInstanceDir(dir);
  });

  async function call(method, path, body, key = adminKey) {
    const r = await fetch(`${server.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = { raw: text }; }
    return { status: r.status, body: json };
  }
  const patch = (id, body) => call('PATCH', `/api/tokens/${id}`, body);
  const stored = (id) => loader.getConfig().tokens.find(t => t.id === id);
  let serial = 0;
  const target = async (opts = {}) => tokens.createToken({ name: `target-${++serial}`, ...opts });

  it('a later date is stored and read back', async () => {
    const { record } = await target({ expiresAt: '2030-01-01T00:00:00.000Z' });
    const res = await patch(record.id, { expiresAt: LATER });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(stored(record.id).expiresAt, LATER, 'the later expiry was not stored');
    const list = await call('GET', '/api/tokens');
    assert.equal(list.body.tokens.find(t => t.id === record.id)?.expiresAt, LATER, 'the list does not read the later expiry back');
  });

  it('a date without seconds is a date, on create and on the edit alike', async () => {
    const minutes = '2099-06-30T00:00Z';
    const minted = await call('POST', '/api/tokens', { name: `create-minutes-${++serial}`, expiresAt: minutes });
    assert.equal(minted.status, 201, `create refuses a date without seconds: ${JSON.stringify(minted.body)}`);
    const { record } = await target({ expiresAt: '2030-01-01T00:00:00.000Z' });
    const res = await patch(record.id, { expiresAt: minutes });
    assert.equal(res.status, 200, `the edit refuses a date without seconds: ${JSON.stringify(res.body)}`);
    assert.equal(stored(record.id).expiresAt, minutes);
  });

  it('null stores never', async () => {
    const { record } = await target({ expiresAt: '2030-01-01T00:00:00.000Z' });
    const res = await patch(record.id, { expiresAt: null });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(stored(record.id).expiresAt, null, 'null did not clear the expiry');
    assert.equal(res.body.token.expiresAt, null);
  });

  it('a past date is refused on the edit by name, nothing is written and the token still authenticates; create still takes one', async () => {
    // Create keeps accepting a past date (testing/integration/auth.test.js mints an expired token on purpose); only the edit refuses it.
    const minted = await call('POST', '/api/tokens', { name: `create-past-${++serial}`, expiresAt: PAST });
    assert.equal(minted.status, 201, `create no longer takes a past date: ${JSON.stringify(minted.body)}`);
    const { record, plaintext } = await target({ expiresAt: '2030-01-01T00:00:00.000Z' });
    const res = await patch(record.id, { name: 'not-renamed', expiresAt: PAST });
    assert.equal(res.status, 400, `an edit to a past date was accepted: ${JSON.stringify(res.body)}`);
    // The malformed-date body's shape (`refusalOfParse`): `error`, and `issues` naming the field.
    assert.deepEqual(Object.keys(res.body).sort(), ['error', 'issues'], 'the refusal is not the malformed-date body\'s shape');
    assert.deepEqual(res.body.issues.map(i => i.path), [['expiresAt']], 'the refusal\'s issues do not name the field alone');
    assert.match(String(res.body.error), /^expiresAt: /, 'the refusal does not name the field as the malformed-date refusal does');
    assert.match(String(res.body.error), /past/i, 'the refusal does not say the date is in the past');
    assert.match(String(res.body.error), /revoke/i, 'the refusal does not point at revoke, the door for ending a token now');
    assert.equal(stored(record.id).expiresAt, '2030-01-01T00:00:00.000Z', 'a refused past date was stored');
    assert.equal(stored(record.id).name, record.name, 'a refused edit renamed the token');
    assert.equal((await call('GET', '/api/tokens/me', undefined, plaintext)).status, 200, 'the token stopped authenticating after a refused edit');
  });

  it('an expired token read back still round-trips: its stored past expiry is an echo, not an edit', async () => {
    const { record } = await target({ expiresAt: PAST });
    const res = await patch(record.id, { name: 'expired-renamed', expiresAt: PAST });
    assert.equal(res.status, 200, `an expired token read back no longer round-trips: ${JSON.stringify(res.body)}`);
    assert.equal(stored(record.id).name, 'expired-renamed');
  });

  it('a malformed date is refused with the body create gives for it, and nothing is written', async () => {
    const created = await call('POST', '/api/tokens', { name: `create-bad-${++serial}`, expiresAt: MALFORMED });
    assert.equal(created.status, 400, `control: create must refuse ${MALFORMED}`);
    const { record } = await target({ expiresAt: '2030-01-01T00:00:00.000Z' });
    const res = await patch(record.id, { expiresAt: MALFORMED });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, created.body, 'the update refuses a malformed expiry with a different body than create');
    assert.equal(stored(record.id).expiresAt, '2030-01-01T00:00:00.000Z');
  });

  it('the stored value echoed back still round-trips, and an echo alone changes nothing', async () => {
    const { record } = await target({ expiresAt: '2030-01-01T00:00:00.000Z' });
    const renamed = await patch(record.id, { name: 'renamed', expiresAt: '2030-01-01T00:00:00.000Z' });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(stored(record.id).name, 'renamed');
    const echo = await patch(record.id, { expiresAt: '2030-01-01T00:00:00.000Z' });
    assert.equal(echo.status, 400, 'an echo of the stored expiry alone was taken as an edit');
    assert.match(String(echo.body.error), /Provide/);
  });

  it('a peer-bound token\'s expiry is refused by name and nothing is written; its echo still passes', async () => {
    const { record } = await target({ peerInstanceId: randomUUID(), expiresAt: null });
    const res = await patch(record.id, { expiresAt: LATER });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.match(String(res.body.error), /peer/i, 'the refusal does not say the token is bound to a peer');
    assert.match(String(res.body.error), /expiresAt/, 'the refusal does not name the field');
    assert.equal(stored(record.id).expiresAt, null, 'a refused edit changed a peer token\'s expiry');
    const echo = await patch(record.id, { name: 'peer-renamed', expiresAt: null });
    assert.equal(echo.status, 200, `a peer token read back no longer round-trips: ${JSON.stringify(echo.body)}`);
  });

  it('the token.update audit row records the expiry change', async () => {
    const { record } = await target({ expiresAt: '2030-01-01T00:00:00.000Z' });
    const res = await patch(record.id, { expiresAt: LATER });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const rows = (await auditRowsOf(mongo, { operation: 'token.update' }))
      .filter(r => r.status === 200 && String(r.path ?? '').includes(record.id));
    assert.equal(rows.length, 1, `want one token.update row for the edit: ${JSON.stringify(rows)}`);
    assert.deepEqual((rows[0].changes ?? []).filter(c => c.field === 'expiresAt'),
      [{ field: 'expiresAt', from: '2030-01-01T00:00:00.000Z', to: LATER }],
      `the audit row does not record the expiry change: ${JSON.stringify(rows[0].changes)}`);
  });

  it('S4: the peer a token is bound to is read through peerBoundTo, the one reader, and not off the record', () => {
    const src = stripComments(readFileSync('server/src/api/tokens.ts', 'utf8'));
    assert.doesNotMatch(src, /previous\.peerInstanceId/, 'the PATCH route reads the peer off the record instead of through peerBoundTo');
    assert.match(src, /peerBoundTo\(previous\)/, 'the PATCH route does not ask peerBoundTo for the token\'s peer');
  });
});

describe('PATCH /api/tokens/:id: an exempt token cannot extend its own life without a live code (real app, MFA on)', { skip }, () => {
  let server; let tokens; let loader; let totp; let secret; let step = -2; let exemptKey; let exemptId;
  const SOON = new Date(Date.now() + 86_400_000).toISOString();
  before(async () => {
    Object.assign(process.env, { SKIP_AUTH_RATE_LIMIT: 'true', SKIP_GLOBAL_RATE_LIMIT: 'true' });
    mkdirSync(dir, { recursive: true }); // the first suite's `after` removed the instance directory this one shares
    await openTestMongo('q122exempt');
    await boot(dir, { networks: [] });
    loader = await import('../../server/dist/config/loader.js');
    tokens = await import('../../server/dist/auth/tokens.js');
    totp = await import('../../server/dist/auth/totp.js');
    ({ secret } = totp.enableMfa('Ythril', 'q122'));
    server = await listenApp();
  });
  after(async () => {
    restoreEnv();
    await server?.close();
    await closeTestMongo();
    removeInstanceDir(dir);
  });
  const nextCode = () => { assert.ok(step < 1, 'a case needs more than three correct codes'); return codeAtStep(secret, ++step); };
  async function patch(id, key, body, code) {
    const r = await fetch(`${server.url}/api/tokens/${id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(code ? { 'x-totp-code': code } : {}) },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }
  const storedExpiry = (id) => loader.getConfig().tokens.find(t => t.id === id).expiresAt;
  async function exemptAdmin() {
    const made = await tokens.createToken({ name: `exempt-${Math.random()}`, admin: true, mfa: 'exempt', expiresAt: SOON });
    return { key: made.plaintext, id: made.record.id };
  }

  it('S1: removing the expiry of an exempt token asks a live code, from the token itself too, and writes nothing without one', async () => {
    ({ key: exemptKey, id: exemptId } = await exemptAdmin());
    const res = await patch(exemptId, exemptKey, { expiresAt: null });
    assert.equal(res.status, 403, `an exempt token removed its own expiry with no code: ${res.status} ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, 'MFA_REQUIRED', JSON.stringify(res.body));
    assert.equal(storedExpiry(exemptId), SOON, 'a refused edit changed the expiry');
  });

  it('S1: the same edit with a current code is taken', async () => {
    const { key, id } = await exemptAdmin();
    const res = await patch(id, key, { expiresAt: null }, nextCode());
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(storedExpiry(id), null);
  });

  it('S1 controls: a rename of an exempt token, and an expiry edit of a token that is not exempt, ask no code', async () => {
    const { key, id } = await exemptAdmin();
    const renamed = await patch(id, key, { name: 'renamed-exempt' });
    assert.equal(renamed.status, 200, `a rename of an exempt token asked for a code: ${JSON.stringify(renamed.body)}`);
    const plain = await tokens.createToken({ name: 'plain', expiresAt: SOON });
    const edited = await patch(plain.record.id, key, { expiresAt: null });
    assert.equal(edited.status, 200, `an expiry edit of a token that is not exempt asked for a code: ${JSON.stringify(edited.body)}`);
  });
});
