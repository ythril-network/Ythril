/**
 * A save that lands while little room is left says so, on every door that takes one, before the first save is refused (Q-982).
 *
 * ## What it holds
 *
 * - Each row of `_storage-limit-writes.mjs` is sent while the space's own limit is used to nine tenths, while one of the instance's hard limits is, and
 *   while a soft limit of the instance is passed. Each time it is taken, and the answer carries `storageWarning: true` and the sentence in
 *   `storageWarningText`, which names what is nearly full. On MCP the text says it too: a caller that reads only the text would not learn it. It stands
 *   in a block of its own, because many tools give JSON as their text and a sentence behind it would leave nothing that parses.
 * - A large upload says it as a small one does. Its body arrives in many pieces, and the notes are bound to the request that began before them.
 * - Another member of a network is told nothing when it uploads a file: how much this instance holds is not its business. Its token reaches no other of
 *   these doors.
 * - With room, and without a limit, an answer has neither field.
 * - `POST /api/<tool>` carries both in `data`, where everything else the tool says is.
 * - Two settings say it as well: a limit that is set at or below what the space holds, and RDF switched on in a space with a limit, because its index
 *   counts in it. Whoever does either would otherwise learn it from the first refused save.
 *
 * ## Why a table
 *
 * The warning was written by the doors that remembered it: a new fact and an upload said it, an entity, an edge, an update and a batch did not.
 *
 * Run: node --test testing/standalone/a-save-near-a-storage-limit-says-so-on-every-door-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { build } from './_push-door.mjs';
import { baseOf } from './_rdf-import-doors.mjs';
import { BESIDE, openStorageLimitDoors, S, writesOf } from './_storage-limit-doors.mjs';
import { DOORS, WRITES } from './_storage-limit-writes.mjs';

const skip = await mongoSkipReason();
const GiB = 1024 ** 3;
/** What stands in the space: a file of 1 GiB that takes no room on the disk. Beside it the records and what a round adds are nothing. */
const HELD_GIB = 1;
const NEAR = HELD_GIB / 0.92;
const ONE_BYTE = 1 / GiB;

const inSpace = (set) => (cfg) => set(cfg.spaces.find(s => s.id === S));
const noLimit = (cfg) => { delete cfg.storage; delete cfg.spaces.find(s => s.id === S).maxGiB; };
/**
 * The rounds. A row that updates writes the key of its round over the one before it, and only a write that makes something bigger says how much room is
 * left: so each key is longer than the one before.
 */
const NEARLY_FULL = [
  { key: 'space', says: new RegExp(`Space '${S}'.*92(\\.\\d+)? %`), title: 'the space has used nine tenths of its own limit',
    set: inSpace((space) => { space.maxGiB = NEAR; }) },
  { key: 'instance', says: /This instance.*9[2-9](\.\d+)? %/, title: 'the instance has used nine tenths of a hard limit',
    set: (cfg) => { cfg.storage = { total: { softLimitGiB: NEAR, hardLimitGiB: NEAR } }; } },
  { key: 'instance-soft', says: /soft limit/, title: 'the instance is past a soft limit and far from the hard one',
    set: (cfg) => { cfg.storage = { total: { softLimitGiB: HELD_GIB / 2, hardLimitGiB: HELD_GIB * 4 } }; } },
];

describe('a save near a storage limit says so on every door (real routes, real MCP, real MongoDB)', { skip, timeout: 300_000 }, () => {
  let d;
  before(async () => {
    d = await openStorageLimitDoors({ suite: 'storage-warning-doors', rounds: [...NEARLY_FULL.map(n => n.key), 'room'] });
    const folder = path.join(process.env['DATA_ROOT'], 'files', S);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'large.bin'), '');
    fs.truncateSync(path.join(folder, 'large.bin'), HELD_GIB * GiB);
    // An empty space holds nothing, and a limit of one byte is above that.
    await d.door.coll(BESIDE, 'facts').insertOne(build.fact(BESIDE, 'held-beside', 1));
    // What the instance held before the file was there may still be kept.
    (await import('../../server/dist/quota/quota.js')).invalidateUsageCache();
  });
  after(async () => { await d?.close(); });

  const said = ({ storageWarning, storageWarningText }) => ({ storageWarning, storageWarningText });
  function assertSays(body, says, text) {
    assert.equal(body?.storageWarning, true, `the answer says nothing of the room that is left: ${text.slice(0, 400)}`);
    assert.match(body.storageWarningText ?? '', says, 'the sentence does not say what is nearly full');
  }

  for (const at of NEARLY_FULL) {
    describe(`while ${at.title}`, () => {
      before(() => d.loader.mutateConfig(at.set));
      after(() => d.loader.mutateConfig(noLimit));

      for (const { title, write, door, mark } of writesOf(at.key, (w) => at.key !== 'space' || !w.makesTheSpace)) {
        it(title, async () => {
          const answer = await d.taken(door, write, mark, at.key);
          assertSays(answer.body, at.says, answer.text);
          if (door !== 'mcp') return;
          const { storageWarningText } = answer.body;
          const saying = answer.blocks.filter(b => b.includes(storageWarningText));
          assert.deepEqual(saying, [`⚠️ Storage warning: ${storageWarningText}`], `the text does not say it in a block of its own: ${answer.text.slice(0, 400)}`);
          assert.ok(answer.blocks.length > 1, 'the sentence stands in the place of what the tool says');
        });
      }

      it('a file of 5 MB, whose body arrives in many pieces', async () => {
        const upload = { query: { path: `large-${at.key}.bin` }, raw: Buffer.alloc(5 * 1024 ** 2), contentType: 'application/octet-stream' };
        const a = await d.send({ route: 'POST /api/files/:spaceId' }, upload, at.key);
        assert.ok(a.status < 300, `the upload is wrong, not the limit: ${a.status} ${a.text.slice(0, 400)}`);
        assertSays(a.body, at.says, a.text);
      });

      it('the tool over REST, POST /api/save_fact', async () => {
        const a = await d.send({ route: 'POST /api/save_fact' }, { body: { space: S, fact: `over-rest-${at.key}`, checkDuplicates: false } }, at.key);
        assertSays(a.body?.data, at.says, a.text);
      });

      it('a file of another member of the network: taken, and it is told nothing of what this instance holds', async () => {
        const { key } = await d.mint(`member-${at.key}`, { [S]: d.row({ files: 'write', knowledge: 'write' }) }, { peerInstanceId: 'another-member' });
        const upload = { query: { path: `from-a-member-${at.key}.txt` }, raw: 'from a member', contentType: 'text/plain', headers: { Authorization: `Bearer ${key}` } };
        const sent = await d.send({ route: 'POST /api/files/:spaceId' }, upload, at.key);
        assert.ok(sent.status < 300, `the upload is wrong, not the limit: ${sent.status} ${sent.text.slice(0, 400)}`);
        assert.deepEqual(said(sent.body), { storageWarning: undefined, storageWarningText: undefined });
      });
    });
  }

  describe('with room', () => {
    after(() => d.loader.mutateConfig(noLimit));
    const newFact = WRITES.find(w => w.tool === 'save_fact');
    const farBelow = (cfg) => {
      inSpace((space) => { space.maxGiB = HELD_GIB * 2; })(cfg);
      cfg.storage = { total: { softLimitGiB: HELD_GIB * 3, hardLimitGiB: HELD_GIB * 4 } };
    };
    for (const [title, set] of [['far below every limit', farBelow], ['without a limit', noLimit]]) {
      for (const door of DOORS) {
        it(`${title}, ${door} says nothing`, async () => {
          d.loader.mutateConfig(noLimit);
          d.loader.mutateConfig(set);
          const { body } = await d.taken(door, newFact, `${title} ${door}`, 'room');
          assert.deepEqual(said(body), { storageWarning: undefined, storageWarningText: undefined });
        });
      }
    }
  });

  describe('a setting that leaves little room', () => {
    const settings = (body) => d.send({ route: 'PATCH /api/spaces/:id' }, { params: { id: BESIDE }, body }, 'room');
    const taken = (a) => { assert.equal(a.status, 200, a.text.slice(0, 400)); return a.body; };

    it('a limit below what the space holds', async () => {
      const a = await settings({ maxGiB: ONE_BYTE });
      assertSays(taken(a), new RegExp(`Space '${BESIDE}'`), a.text);
    });

    it('a limit with room says nothing', async () => {
      assert.deepEqual(said(taken(await settings({ maxGiB: HELD_GIB }))), { storageWarning: undefined, storageWarningText: undefined });
    });

    it('RDF switched on where there is a limit, on both doors', async () => {
      const rdf = (enabled) => ({ enabled, base: baseOf(BESIDE) });
      taken(await settings({ maxGiB: HELD_GIB }));
      const rest = await settings({ meta: { rdf: rdf(true) } });
      assertSays(taken(rest), /RDF index/, rest.text);
      const off = await d.call('schema_update', { space: BESIDE, rdf: rdf(false) }, 'room');
      assert.equal(off.refused, false, off.text.slice(0, 400));
      assert.deepEqual(said(off.body), { storageWarning: undefined, storageWarningText: undefined }, 'switching it off takes no room');
      const mcp = await d.call('schema_update', { space: BESIDE, rdf: rdf(true) }, 'room');
      assert.equal(mcp.refused, false, mcp.text.slice(0, 400));
      assertSays(mcp.body, /RDF index/, mcp.text);
    });
  });
});
