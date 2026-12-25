/**
 * A token that could join no network, whatever the inviter answers, is refused before the inviter is called (Q-1225).
 *
 * ## Why
 *
 * Which spaces a join touches is known only from the inviter's answer. For a token that holds no right to share or create any space the answer
 * changes nothing, so this instance calls no address for it.
 *
 * ## The rule
 *
 *  - Refused at once, on `join-remote`, `join-by-key` and the two tools: a token that may share none of the spaces here and may land a join on no new one.
 *  - Every other token is judged as before, by the spaces the inviter names. What it may not touch is refused then (`a-remote-join-needs-the-networks-rung`).
 *
 * ## How it is told apart
 *
 * The address in every call is a name that never resolves (`.invalid`). A join that calls it answers 502, so a 403 was given before any call.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-token-that-may-join-no-network-calls-no-inviter-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { mongoSkipReason, openTestMongo, closeTestMongo } from './_mongo-harness.mjs';
import { tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';
import { openMountedDoor } from './_mounted-door.mjs';

const skip = await mongoSkipReason();
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT', 'SKIP_SYNC_RATE_LIMIT']) process.env[k] = 'true';
const dir = tempInstanceDir('ythril-join-right-q1225-');
const SPACE = 'jr-one';

const DATA = (rung) => ({ knowledge: rung, files: rung, schema: rung, dataQuality: rung });
const rights = (over) => ({ instanceAdmin: false, createSpaces: false, floor: null, perSpace: {}, ...over });

const MAY_JOIN_NOTHING = {
  'data write and networks read': rights({ perSpace: { [SPACE]: { ...DATA('write'), networks: 'read' } } }),
  'create spaces, and no right on networks': rights({ createSpaces: true, perSpace: { [SPACE]: { ...DATA('write'), networks: 'none' } } }),
};
const MAY_JOIN_SOMETHING = {
  'networks write on a space here': rights({ perSpace: { [SPACE]: { ...DATA('write'), networks: 'write' } } }),
  'the administrator of a space here': rights({ spaceAdmin: { floor: false, spaces: [SPACE] } }),
  'create spaces, and networks write on a space that is not here yet': rights({
    createSpaces: true, perSpace: { [SPACE]: { ...DATA('write'), networks: 'none' }, 'jr-later': { ...DATA('write'), networks: 'write' } },
  }),
  'an instance administrator': 'admin',
};

const URLS = { inviter: 'https://inviter.invalid', mine: 'https://me.invalid' };
const REMOTE = () => ({
  handshakeId: randomUUID(), networkId: randomUUID(), inviteUrl: `${URLS.inviter}/api/invite/apply`, rsaPublicKeyPem: 'k'.repeat(120), myUrl: URLS.mine,
});
const BY_KEY = () => ({ publisherUrl: URLS.inviter, inviteKey: `ythril_invite_${'k'.repeat(32)}`, myUrl: URLS.mine });

describe('a token that may join no network calls no inviter', { skip }, () => {
  let door, loader;
  before(async () => {
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
      instanceId: 'join-right', instanceLabel: 'self', tokens: [], networks: [],
      spaces: [{ id: SPACE, label: 'One', folders: [], meta: { suppressEmbeddings: true } }],
    }, null, 2), { mode: 0o600 });
    await openTestMongo('joinright');
    loader = await import('../../server/dist/config/loader.js');
    loader.loadConfig();
    const { initSpace } = await import('../../server/dist/spaces/lifecycle.js');
    await initSpace(SPACE);
    door = await openMountedDoor();
  });
  after(async () => {
    await door?.close();
    await loader?.flushConfig();
    await closeTestMongo();
    removeInstanceDir(dir);
  });

  /** The four answers of one token: the sentence each door gives, and the status of the two that have one. */
  async function answers(key) {
    const remote = await door.rest(key, 'POST', '/api/networks/join-remote', REMOTE());
    const byKey = await door.rest(key, 'POST', '/api/networks/join-by-key', BY_KEY());
    const tools = [await door.mcp(key, 'network_join_remote', REMOTE()), await door.mcp(key, 'network_join_by_key', BY_KEY())];
    for (const t of tools) assert.equal(t.isError, true, `a tool answered a join that cannot succeed: ${t.text}`);
    return { status: [remote.status, byKey.status], said: [remote.body?.error, byKey.body?.error, ...tools.map(t => t.text)] };
  }

  for (const [who, held] of Object.entries(MAY_JOIN_NOTHING)) {
    it(`refused before any call on all four doors: ${who}`, async () => {
      const { key } = await door.mint(`jr ${who}`, held);
      const { status, said } = await answers(key);
      assert.deepEqual(status, [403, 403], `the inviter was called first: ${JSON.stringify(said)}`);
      for (const s of said) assert.match(String(s), /This token may not join a network/, 'a door gives another reason');
    });
  }

  for (const [who, held] of Object.entries(MAY_JOIN_SOMETHING)) {
    it(`control, judged by the inviter's spaces and so not refused before the call: ${who}`, async () => {
      const { key } = await door.mint(`jr ${who}`, held);
      const { status, said } = await answers(key);
      assert.deepEqual(status, [502, 502], JSON.stringify(said));
    });
  }
});
