/**
 * What the token of another instance reaches here is one rule, and every door gives the same answer.
 *
 *  - A member reaches the spaces of the networks it is a member of now, those that its token names. The member list says who is one.
 *  - It writes where a network that carries the space lets it send: everywhere in a club, a closed and a democratic network; in a tree only the
 *    parent, in pub/sub only the publisher.
 *  - The answer follows the membership at the next call, and at the next event of a stream that is open.
 *  - An instance that no network and no join round names keeps the rights of its token. So does a token that an administrator gave administrator
 *    rights, when it was made or later. No step of the server gives them.
 *  - An instance that only receives still votes, announces itself, and is told when a space was left.
 *  - The start names each token that an administrator made or changed so that it holds more than it reaches.
 *
 * The doors are the mounted application's: REST, the file store, the tool door, MCP and the sync routes.
 *
 * Run: node --test testing/standalone/another-instance-reaches-the-spaces-it-shares-now-db.test.js
 * (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openViewDoors } from './_view-doors.mjs';
import { build } from './_push-door.mjs';
import { member, network } from './_governance-cycle.mjs';
import { logLinesDuring } from './_log-lines.mjs';

const skip = await mongoSkipReason();
const bcrypt = createRequire(new URL('../../server/package.json', import.meta.url))('bcrypt');
const PEER = 'ffffffff-0000-4000-8000-0000000000a2';
const THIRD = 'ffffffff-0000-4000-8000-0000000000b3';
const [FIRST, SECOND, NAMESAKE] = ['reach-first', 'reach-second', 'reach-namesake'];
const [ONE, TWO] = ['1', '2'].map(n => `dddddddd-0000-4000-8000-00000000000${n}`);

let d, admin;

before(async () => {
  if (skip) return;
  d = await openViewDoors({ suite: 'peer-reach', spaces: [FIRST, SECOND, NAMESAKE] });
  admin = await d.mint('admin', {}, { admin: true });
});
after(async () => { await d?.close(); });
beforeEach(() => { if (!skip) d.loader.mutateConfig(cfg => { cfg.networks = []; cfg.tokens = cfg.tokens.filter(t => t.id === admin.id); }); });

const arrange = (...networks) => d.loader.mutateConfig(cfg => { cfg.networks = networks; });
const carrying = (type, id, space, direction, extra = {}) => network(type, [member(PEER, { direction })], { id, spaces: [space], ...extra });
/** A token as an invite makes it: every right to write in the spaces it names. */
const handed = (spaces, opts = {}) => d.mint('peer', Object.fromEntries(spaces.map(s => [s, d.row({ networks: 'none' }, 'write')])), { peerInstanceId: PEER, ...opts });

const EVERY_AREA = Object.fromEntries(['knowledge', 'files', 'schema', 'dataQuality', 'networks'].map(a => [a, 'admin']));
/** What the dialog of the settings sends when an administrator ticks administrator rights. */
const ADMINISTRATOR = { instanceAdmin: true, createSpaces: true, floor: EVERY_AREA, perSpace: {} };

const served = (r) => {
  if (r.status >= 200 && r.status < 300 && !r.isError) return true;
  // A space a token does not reach is refused, or answered like one that is not there.
  assert.ok(r.isError || r.status === 403 || r.status === 404, `neither served nor refused: ${r.status} ${r.text}`);
  return false;
};
/** Every kind of door, asked for one space. */
const READS = {
  'POST /api/filter': (key, space) => d.rest(key, 'POST', '/api/filter', { space, collection: 'entities' }),
  'GET /api/files': (key, space) => d.rest(key, 'GET', `/api/files/${space}?path=/`),
  'MCP filter': (key, space) => d.mcp(key, 'filter', { space, collection: 'entities' }),
  'GET /api/sync/entities': (key, space) => d.rest(key, 'GET', `/api/sync/entities?spaceId=${space}`),
};
const WRITES = {
  'POST /api/brain entities': (key, space) => d.rest(key, 'POST', `/api/brain/spaces/${space}/entities`, { name: crypto.randomUUID(), type: 'concept' }),
  'POST /api/files': (key, space) => d.rest(key, 'POST', `/api/files/${space}?path=${crypto.randomUUID()}.txt`, { content: 'x' }),
  'MCP save_entity': (key, space) => d.mcp(key, 'save_entity', { space, name: crypto.randomUUID(), type: 'concept' }),
  'POST /api/sync/entities': (key, space) => d.rest(key, 'POST', `/api/sync/entities?spaceId=${space}`, build.entity(space, crypto.randomUUID(), 3)),
};
async function answers(key, space, { reads = READS, writes = WRITES } = {}) {
  const out = {};
  for (const [door, ask] of Object.entries({ ...reads, ...writes })) out[door] = served(await ask(key, space));
  return out;
}
const expected = (reach) => ({
  ...Object.fromEntries(Object.keys(READS).map(k => [k, reach !== 'none'])),
  ...Object.fromEntries(Object.keys(WRITES).map(k => [k, reach === 'write'])),
});
const assertReaches = async (key, space, reach, why) => assert.deepEqual(await answers(key, space), expected(reach), `${why}: expected '${reach}' in ${space}`);

/** Follow the event stream of a space: `next` waits for the entity of that id, and `ended` says whether the server closed the stream. */
async function follow(key, space) {
  const ac = new AbortController();
  const r = await fetch(`${d.server.url}/api/brain/spaces/${space}/events`, { headers: { Authorization: `Bearer ${key}` }, signal: ac.signal });
  if (r.status !== 200) assert.fail(`the stream was not opened: ${r.status} ${await r.text()}`);
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let text = '';
  /** Read until the stream carries `id` or ends. The bound is only for a stream that does neither, which is the failure. */
  async function next(id) {
    const bound = AbortSignal.timeout(15_000);
    const late = new Promise((_, reject) => { bound.addEventListener('abort', () => reject(new Error(`the stream neither carried ${id} nor ended`))); });
    while (!text.includes(id)) {
      const { done, value } = await Promise.race([reader.read(), late]);
      if (done) return 'ended';
      text += dec.decode(value, { stream: true });
    }
    return 'carried';
  }
  return { next, close: () => ac.abort() };
}
async function created(space) {
  const r = await d.rest(admin.key, 'POST', `/api/brain/spaces/${space}/entities`, { name: crypto.randomUUID(), type: 'concept' });
  assert.equal(r.status, 201, r.text);
  return r.body._id;
}

describe('what another instance reaches here', { skip }, () => {
  // A child is stored with `push` (this instance sends to it), a parent with `pull`; pub/sub the same with subscriber and publisher.
  const KINDS = [
    ['a member of a club', [['club', 'both']], 'write'],
    ['a member of a closed network', [['closed', 'both']], 'write'],
    ['a member of a democratic network', [['democratic', 'both']], 'write'],
    ['the parent of this instance in a tree', [['braintree', 'pull', { myParentInstanceId: PEER }]], 'write'],
    ['a child of this instance in a tree', [['braintree', 'push']], 'read'],
    ['the publisher', [['pubsub', 'pull']], 'write'],
    ['a subscriber', [['pubsub', 'push']], 'read'],
    ['a subscriber that is in a club with the same space', [['pubsub', 'push'], ['club', 'both']], 'write'],
  ];
  for (const [who, kinds, reach] of KINDS) {
    it(`${who}: ${reach === 'write' ? 'reads and writes' : 'only reads'} the shared space, and nothing of another one`, async () => {
      arrange(...kinds.map(([type, direction, extra], i) => carrying(type, [ONE, TWO][i], FIRST, direction, extra)));
      const { key } = await handed([FIRST, SECOND]);
      await assertReaches(key, FIRST, reach, who);
      await assertReaches(key, SECOND, 'none', who);
    });
  }

  it('a space with another id in the network is the one that is stored for it, not the one of the same name', async () => {
    arrange(carrying('club', ONE, FIRST, 'both', { spaceMap: { [NAMESAKE]: FIRST } }));
    const { key } = await handed([FIRST, NAMESAKE]);
    const ordinary = { reads: { ...READS }, writes: { ...WRITES } };
    delete ordinary.reads['GET /api/sync/entities'];
    delete ordinary.writes['POST /api/sync/entities'];
    assert.deepEqual([...new Set(Object.values(await answers(key, FIRST, ordinary)))], [true]);
    assert.deepEqual([...new Set(Object.values(await answers(key, NAMESAKE, ordinary)))], [false]);
    const id = await created(FIRST);
    const r = await d.rest(key, 'GET', `/api/sync/entities/${id}?spaceId=${NAMESAKE}&networkId=${ONE}`);
    assert.equal(r.status, 200, r.text);
  });

  it('the token bounds it: what a member may only read, and what it does not name, stays so', async () => {
    arrange(carrying('club', ONE, FIRST, 'both'), carrying('club', TWO, SECOND, 'both'));
    const { key } = await d.mint('reader', { [FIRST]: d.row({}, 'read') }, { peerInstanceId: PEER });
    await assertReaches(key, FIRST, 'read', 'a token that may only read');
    await assertReaches(key, SECOND, 'none', 'a token that does not name the space');
  });

  it('rights for every space, and to administer every space, hold in the shared spaces', async () => {
    arrange(carrying('club', ONE, FIRST, 'both'));
    const rights = { instanceAdmin: false, createSpaces: false, perSpace: {}, floor: d.row({}, 'write'), spaceAdmin: { floor: true, spaces: [] } };
    const { key } = await d.mint('by hand', {}, { peerInstanceId: PEER, rights });
    await assertReaches(key, FIRST, 'write', 'the shared space');
    await assertReaches(key, SECOND, 'none', 'another space');
    const settings = async (space) => (await d.rest(key, 'PATCH', `/api/spaces/${space}`, { label: 'x' })).status;
    assert.deepEqual([await settings(FIRST), await settings(SECOND)], [200, 403]);
  });

  it('an instance that no network and no join round names has the rights of its token', async () => {
    const { key } = await handed([FIRST]);
    await assertReaches(key, FIRST, 'write', 'a token for an instance that is not configured here');
    await assertReaches(key, SECOND, 'none', 'a space its token does not name');
  });

  it('a token that an administrator gave administrator rights keeps them, made or edited so, and a right to create spaces stays', async () => {
    arrange(carrying('club', ONE, FIRST, 'both'));
    const edited = await handed([FIRST]);
    const edit = await d.rest(admin.key, 'PATCH', `/api/tokens/${edited.id}`, { rights: ADMINISTRATOR });
    assert.equal(edit.status, 200, edit.text);
    for (const { key } of [await d.mint('root by hand', {}, { peerInstanceId: PEER, admin: true }), edited]) {
      assert.equal(served(await READS['POST /api/filter'](key, SECOND)), true);
      assert.equal((await d.rest(key, 'GET', '/api/tokens')).status, 200);
      assert.equal(served(await READS['GET /api/sync/entities'](key, SECOND)), false, 'it syncs as its instance');
    }
    const maker = await d.mint('maker by hand', {}, { peerInstanceId: PEER, rights: { instanceAdmin: false, createSpaces: true, floor: null, perSpace: {} } });
    const r = await d.rest(maker.key, 'POST', '/api/spaces', { id: 'reach-made', label: 'Made' });
    assert.equal(r.status, 201, r.text);
  });

  it('a token with administrator rights loses nothing with one of two networks, and ends with the last', async () => {
    arrange(carrying('club', ONE, FIRST, 'both'), carrying('club', TWO, SECOND, 'both'));
    const { key } = await d.mint('root by hand', {}, { peerInstanceId: PEER, admin: true });
    const leaves = async (id) => assert.equal((await d.rest(admin.key, 'DELETE', `/api/networks/${id}/members/${PEER}`)).status, 204);
    await leaves(ONE);
    assert.equal(served(await READS['POST /api/filter'](key, FIRST)), true);
    await leaves(TWO);
    assert.equal((await d.rest(key, 'GET', '/api/tokens')).status, 401);
  });

  // What makes such a token gives none either: `an-unfinished-handshake-ends-when-its-instance-joins-db.test.js`.
  it('no step of the server adds administrator rights to it: not one more space, not a new secret, not its own request', async () => {
    arrange(carrying('club', ONE, FIRST, 'both'), carrying('pubsub', TWO, NAMESAKE, 'push'));
    const { key, id } = await handed([FIRST]);
    const added = await d.rest(admin.key, 'POST', `/api/networks/${TWO}/spaces`, { spaceId: SECOND });
    assert.equal(added.status, 200, added.text);
    for (const [method, url, body] of [['PATCH', `/api/tokens/${id}`, { rights: ADMINISTRATOR }], ['POST', `/api/tokens/${id}/regenerate`], ['POST', '/api/tokens', { name: 'x', rights: ADMINISTRATOR }]]) {
      assert.equal((await d.rest(key, method, url, body)).status, 403, `${method} ${url}`);
    }
    const anew = await d.rest(admin.key, 'POST', `/api/tokens/${id}/regenerate`);
    assert.equal(anew.status, 200, anew.text);
    await assertReaches(anew.body.plaintext, SECOND, 'read', 'the space that joined its network');
    const stored = d.loader.getConfig().tokens.find(t => t.id === id).rights;
    assert.deepEqual([stored.instanceAdmin, stored.createSpaces, stored.spaceAdmin ?? null, stored.floor], [false, false, null, null]);
    assert.equal((await d.rest(anew.body.plaintext, 'GET', '/api/tokens')).status, 403);
  });

  it('it renews the secret of no token, also when it administers the space or everything', async () => {
    arrange(carrying('club', ONE, FIRST, 'both'));
    const steward = { rights: { instanceAdmin: false, createSpaces: false, floor: null, perSpace: { [FIRST]: d.row({}, 'write') }, spaceAdmin: { floor: false, spaces: [FIRST] } } };
    const person = await d.mint('person', { [FIRST]: d.row({}, 'read') });
    const renews = (key) => d.rest(key, 'POST', `/api/tokens/${person.id}/regenerate`);
    for (const opts of [steward, { admin: true }]) {
      const r = await renews((await d.mint('by hand', {}, { peerInstanceId: PEER, ...opts })).key);
      assert.equal(r.status, 403, r.text);
      assert.match(r.body.error, /cannot renew a token.*Use your own access token/);
      assert.equal(served(await READS['POST /api/filter'](person.key, FIRST)), true, 'the secret of that token was replaced');
    }
    assert.equal((await renews((await d.mint('of a person', {}, steward)).key)).status, 200, 'an administrator of the space, who is no instance');
  });
});

describe('it follows the membership', { skip }, () => {
  it('a member that is removed from one network reaches its space no more at the next call, and goes on in the other', async () => {
    arrange(carrying('club', ONE, FIRST, 'both'), carrying('club', TWO, SECOND, 'both'));
    const { key } = await handed([FIRST, SECOND]);
    await assertReaches(key, FIRST, 'write', 'before the removal');
    assert.equal((await d.rest(admin.key, 'DELETE', `/api/networks/${ONE}/members/${PEER}`)).status, 204);
    await assertReaches(key, FIRST, 'none', 'after the removal');
    await assertReaches(key, SECOND, 'write', 'the network it is still in');
  });

  it('a parent that leaves the tree reaches its space no more, although the tree goes on naming it as the parent', async () => {
    arrange(carrying('braintree', ONE, FIRST, 'pull', { myParentInstanceId: PEER }), carrying('club', TWO, SECOND, 'both'));
    const { key } = await handed([FIRST, SECOND]);
    await assertReaches(key, FIRST, 'write', 'the parent');
    const left = await d.rest(key, 'POST', '/api/notify', { networkId: ONE, instanceId: PEER, event: 'member_departed' });
    assert.equal(left.status, 204, left.text);
    assert.equal(d.loader.getConfig().networks.find(n => n.id === ONE).myParentInstanceId, PEER);
    await assertReaches(key, FIRST, 'none', 'after it left');
    await assertReaches(key, SECOND, 'write', 'the network it is still in');
  });

  it('an instance that this one took as its parent for a time reaches the space as a parent does', async () => {
    arrange(network('braintree', [member(THIRD, { direction: 'pull' })], { id: ONE, spaces: [FIRST], myParentInstanceId: THIRD }));
    const { key } = await handed([FIRST, SECOND]);
    const moved = await d.rest(admin.key, 'POST', `/api/networks/${ONE}/reparent-self`, {
      newParentInstanceId: PEER, newParentLabel: 'Above', newParentUrl: 'https://above.example', tokenForNewParent: 'ythril_for-the-one-above', originalParentInstanceId: THIRD,
    });
    assert.equal(moved.status, 200, moved.text);
    await assertReaches(key, FIRST, 'write', 'the parent for a time');
    await assertReaches(key, SECOND, 'none', 'the parent for a time');
  });

  it('an open stream ends at the first event after the removal and does not carry it', async () => {
    arrange(carrying('club', ONE, FIRST, 'both'), carrying('club', TWO, SECOND, 'both'));
    const { key } = await handed([FIRST, SECOND]);
    const stream = await follow(key, FIRST);
    try {
      assert.equal(await stream.next(await created(FIRST)), 'carried');
      assert.equal((await d.rest(admin.key, 'DELETE', `/api/networks/${ONE}/members/${PEER}`)).status, 204);
      assert.equal(await stream.next(await created(FIRST)), 'ended');
    } finally { stream.close(); }
  });

  it('a stream that opens while its member is removed ends at its first event', async (t) => {
    arrange(carrying('club', ONE, FIRST, 'both'));
    const { key } = await handed([FIRST]);
    assert.equal((await d.rest(admin.key, 'GET', '/api/tokens')).status, 200);   // the administrator is signed in, so its next call compares nothing
    const { compare } = bcrypt;
    let removal;
    t.mock.method(bcrypt, 'compare', async (...args) => {
      const same = await compare.apply(bcrypt, args);
      removal ??= await d.rest(admin.key, 'DELETE', `/api/networks/${ONE}/members/${PEER}`);
      return same;
    });
    const stream = await follow(key, FIRST);
    try {
      assert.equal(removal?.status, 204, 'nobody was removed, so this case asks nothing');
      assert.equal(await stream.next(await created(FIRST)), 'ended');
    } finally { stream.close(); }
  });

  it('a stream of a token that was deleted ends in the same way', async () => {
    const person = await d.mint('person', { [FIRST]: d.row({}, 'read') });
    const stream = await follow(person.key, FIRST);
    try {
      assert.equal(await stream.next(await created(FIRST)), 'carried');
      assert.equal((await d.rest(admin.key, 'DELETE', `/api/tokens/${person.id}`)).status, 204);
      assert.equal(await stream.next(await created(FIRST)), 'ended');
    } finally { stream.close(); }
  });

  it('a ticket for the stream is worth what the token is worth when it is shown', async () => {
    arrange(carrying('club', ONE, FIRST, 'both'), carrying('club', TWO, SECOND, 'both'));
    const { key } = await handed([FIRST, SECOND]);
    const ticket = await d.rest(key, 'POST', `/api/brain/spaces/${FIRST}/events/ticket`);
    assert.equal(ticket.status, 200, ticket.text);
    assert.equal((await d.rest(admin.key, 'DELETE', `/api/networks/${ONE}/members/${PEER}`)).status, 204);
    const ac = new AbortController();
    const r = await fetch(`${d.server.url}/api/brain/spaces/${FIRST}/events?ticket=${encodeURIComponent(ticket.body.ticket)}`, { signal: ac.signal });
    ac.abort();
    assert.equal(r.status, 403);
  });
});

describe('an instance that only receives keeps its part in the network', { skip }, () => {
  const round = (over = {}) => ({
    roundId: 'round-of-the-tree', type: 'join', subjectInstanceId: THIRD, subjectLabel: 'Third', subjectUrl: 'https://third.example',
    openedAt: new Date().toISOString(), deadline: new Date(Date.now() + 3_600_000).toISOString(), votes: [], ...over,
  });

  for (const type of ['braintree', 'pubsub']) {
    it(`${type}: it announces itself and its vote is taken`, async () => {
      arrange(carrying(type, ONE, FIRST, 'push', { pendingRounds: [round()] }));
      const { key } = await handed([FIRST]);
      const announced = await d.rest(key, 'POST', `/api/sync/networks/${ONE}/members`, { instanceId: PEER, label: 'New label' });
      assert.equal(announced.status, 200, announced.text);
      assert.equal(d.loader.getConfig().networks[0].members[0].label, 'New label');
      const voted = await d.rest(key, 'POST', `/api/sync/networks/${ONE}/votes/round-of-the-tree`, { vote: 'yes', instanceId: PEER });
      assert.equal(voted.status, 200, voted.text);
    });
  }

  it('a member that asks for a space this instance left is told so at both sync doors', async () => {
    arrange(network('pubsub', [member(PEER, { direction: 'pull' })], { id: ONE, spaces: [], dismissedSpaces: [FIRST] }));
    const { key } = await handed([FIRST]);
    for (const ask of [READS['GET /api/sync/entities'], WRITES['POST /api/sync/entities']]) {
      const r = await ask(key, FIRST);
      assert.deepEqual([r.status, r.body?.code], [423, 'space_declined'], r.text);
    }
  });

  it('a token that may only read still relays nothing', async () => {
    arrange(carrying('club', ONE, FIRST, 'both', { pendingRounds: [round()] }));
    const { key } = await d.mint('reader', { [FIRST]: d.row({}, 'read') }, { peerInstanceId: PEER });
    assert.equal((await d.rest(key, 'POST', `/api/sync/networks/${ONE}/members`, { instanceId: PEER, label: 'New label' })).status, 403);
    assert.equal((await d.rest(key, 'POST', `/api/sync/networks/${ONE}/votes/round-of-the-tree`, { vote: 'yes', instanceId: PEER })).status, 403);
  });
});

describe('the start names what an administrator has to know', { skip }, () => {
  const start = async () => {
    const { settleHandshakes } = await import('../../server/dist/networks/handshakes-at-start.js');
    return (await logLinesDuring(settleHandshakes)).lines;
  };
  /** The lines about one token. */
  const about = (lines, token) => lines.filter(l => l.includes(token.id));

  it('each hand-made token for a member that holds more than it reaches, once, by name and id and never by its value', async () => {
    arrange(carrying('club', ONE, FIRST, 'both'));
    const every = await d.mint('every space', {}, { peerInstanceId: PEER, rights: { instanceAdmin: false, createSpaces: false, floor: d.row({}, 'write'), perSpace: {} } });
    const more = await handed([FIRST, SECOND]);
    const maker = await d.mint('maker', {}, { peerInstanceId: PEER, rights: { instanceAdmin: false, createSpaces: true, floor: null, perSpace: { [FIRST]: d.row({}, 'write') } } });
    const root = await d.mint('root', {}, { peerInstanceId: PEER, admin: true });
    const edited = await d.mint('peer:Joiner (handshake)', { [FIRST]: d.row({}, 'write') }, { peerInstanceId: PEER });
    assert.equal((await d.rest(admin.key, 'PATCH', `/api/tokens/${edited.id}`, { rights: ADMINISTRATOR })).status, 200);
    const all = await start();
    const lines = all.filter(l => !/was made by an invite/.test(l));   // the other line of the start, about a second token of one instance
    for (const [token, says] of [[every, /every space/], [more, new RegExp(SECOND)], [maker, /create spaces/], [root, /administrator/], [edited, /administrator/]]) {
      const own = about(lines, token);
      assert.equal(own.length, 1, JSON.stringify(own));
      assert.match(own[0], says);
      assert.ok(own[0].includes(token.record.name));
    }
    for (const token of [every, more, maker, root, edited]) assert.ok(!all.some(l => l.includes(token.key) || l.includes(token.record.hash)), 'a line holds the value of a token');
  });

  it('no line for a token that reaches all it holds, for one an invite made, for one of a person, or for an instance no network names', async () => {
    const joined = 'ffffffff-0000-4000-8000-0000000000c4';
    arrange(network('club', [member(PEER), member(joined)], { id: ONE, spaces: [FIRST] }));
    const quiet = [
      await handed([FIRST]),
      await d.mint('peer:Joiner (handshake)', { [FIRST]: d.row({}, 'write'), [SECOND]: d.row({}, 'write') }, { peerInstanceId: joined }),
      await d.mint('person', {}, { rights: { instanceAdmin: false, createSpaces: true, floor: d.row({}, 'write'), perSpace: {} } }),
      await d.mint('not configured here', { [SECOND]: d.row({}, 'write') }, { peerInstanceId: THIRD }),
    ];
    const lines = await start();
    for (const token of quiet) assert.deepEqual(about(lines, token), []);
  });
});
