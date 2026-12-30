/**
 * A write is asked for the room it adds, no more and no less, whatever it is made of (Q-982).
 *
 * ## What it holds
 *
 * - **What adds nothing is taken by a full space.** A record sent again with its id, tags and links; links that become fewer; a record whose type has no
 *   vector, sent again without naming the type; the schema that is stored already; a file that only moves to another space of a full instance. A space
 *   that refused them would refuse a client that repeats a request, which is how a client recovers.
 * - **What adds something is refused, also where it is easy to forget.** A longer label moves an edge to another id; a merge can be given a long value that
 *   neither record had; a replaced schema leaves its backup in the space; a copy of a file moves into a full space; a schema comes with an RDF import.
 *   Each is refused with the one answer of a full space, and what was there stays as it was.
 * - **What a member sends is asked for as what it becomes.** Its version of a file we changed too is stored beside ours, so it needs room of its own; its
 *   next version of a file we did not change takes the place of the one before it. Stored in either way, it waits for room no more. A version that was kept
 *   beside ours before is not stored again, so it asks for nothing, and neither does an older one than ours. That can change until the last part is here:
 *   ours is edited, the copy is deleted, or another version goes on in the place of the first one. So the file is asked for once more by what it is then.
 * - **The instance's room is everybody's.** An upload that nobody continues gives its room to a save in another space too, one that ends without a file
 *   gives it back at once, and a part of a sender that has left begins none.
 *
 * Every case first shows that the same space refuses a save (`isFull`), so none passes in a server without limits. The other half, what a limit may never
 * stop and what is refused as a whole, is `a-full-space-takes-what-makes-room-and-refuses-the-rest-whole-db`.
 *
 * Run: node --test testing/standalone/a-full-space-is-asked-for-what-a-write-adds-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import diagnostics from 'node:diagnostics_channel';
import fs from 'node:fs';
import path from 'node:path';
import { waitFor } from '../_shared/wait-for.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { rdfMeta } from './_rdf-import-doors.mjs';
import { build } from './_push-door.mjs';
import { KiB, GiB, id, text, inSpace, taken, refused, openFullSpaceDoors } from './_full-space-doors.mjs';

const skip = await mongoSkipReason();
const MiB = 1024 * KiB;

/** A schema of `n` types. */
const types = (n) => ({ entity: Object.fromEntries(Array.from({ length: n }, (_, i) => [`Type${i}`, { propertySchemas: { [`madeOf${i}`]: { type: 'string' } } }])) });

const SPACES = {
  again: {}, fewer: {}, schema: {}, merged: {}, labels: {}, from: {}, to: {}, left: {}, asks: {}, sent: {}, beside: {}, kept: {}, older: {}, ended: {}, quits: {},
  backed: {}, changes: {}, once: {},
  quiet: { suppressEmbeddings: false, typeSchemas: { fact: { quiet: { suppressEmbeddings: true } } } },
  loaded: rdfMeta('loaded', { validationMode: 'off' }),
};

describe('a full space is asked for what a write adds (real routes, real MongoDB)', { skip, timeout: 300_000 }, () => {
  let d, limit, coll, seed, send, save, leaveIdle;
  before(async () => {
    d = await openFullSpaceDoors({ suite: 'full_space_adds', spaces: SPACES });
    ({ limit, coll, seed, send, save, leaveIdle } = d);
  });
  after(async () => { await d?.close(); });

  const isFull = async (space) => { limit(space, 1); refused(await save(space, 1), 'a save into the full space'); };
  const holdsNow = async (space) => {
    // The copy of a new schema is stored behind the answer: a limit that was read before it would leave no room for the save it is meant for.
    const { untilBackgroundSettled } = await import('../../server/dist/util/background-work.js');
    await untilBackgroundSettled({ kind: 'kg-snapshot', key: space }, 10_000);
    const { files, brain } = await (await import('../../server/dist/spaces/space-figure.js')).measureSpaceFigure(space);
    return files + brain;
  };
  const ends = [id('e1'), id('e2'), id('e3')];
  const entities = (space) => seed(space, 'entities', ...ends.map((e, i) => build.entity(space, e, i + 1)));
  const inFiles = (space, ...rel) => path.join(process.env['DATA_ROOT'], 'files', space, ...rel);

  describe('what adds nothing is taken', () => {
    /** Send `fact` as a batch of one; the space gives it its id. */
    const firstTime = async (space, fact) => {
      taken(await send('POST', inSpace(space, 'bulk'), { facts: [fact] }), 'the first time');
      return (await coll(space, 'facts').findOne({}))._id;
    };

    it('a record sent again with its id, its tags and its links', async () => {
      const said = { fact: 'said twice', description: text(2), tags: ['one', 'two'], linkEntities: ends };
      await entities('again');
      const facts = [{ ...said, id: await firstTime('again', said) }];
      await isFull('again');
      taken(await send('POST', inSpace('again', 'bulk'), { facts }), 'the second time');
      assert.equal(await coll('again', 'facts').countDocuments({}), 1);
      refused(await send('POST', inSpace('again', 'bulk'), { facts: [{ ...facts[0], tags: ['one', 'two', 'a third one'] }] }), 'the same with one tag more');
    });

    it('links that become fewer', async () => {
      await entities('fewer');
      await seed('fewer', 'facts', build.fact('fewer', id('f1'), 5));
      const linked = (to) => send('PATCH', inSpace('fewer', `facts/${id('f1')}`), { linkEntities: to });
      taken(await linked(ends.slice(0, 2)), 'two links');
      await isFull('fewer');
      taken(await linked([ends[0]]), 'one of the two');
      assert.deepEqual((await coll('fewer', 'links').find({}).toArray()).map((l) => l.to), [ends[0]]);
      refused(await linked([ends[0], ends[2]]), 'a new one beside it');
      assert.deepEqual((await coll('fewer', 'links').find({}).toArray()).map((l) => l.to), [ends[0]]);
    });

    it('a record whose type has no vector, sent again without its type', async () => {
      const fact = { fact: 'has no vector', description: text(1) };
      const stored = await firstTime('quiet', { ...fact, type: 'quiet' });
      await isFull('quiet');
      taken(await send('POST', inSpace('quiet', 'bulk'), { facts: [{ ...fact, id: stored }] }), 'the second time');
    });

    it('the schema that is stored already, which leaves no backup', async () => {
      const put = (n) => send('PUT', '/api/spaces/schema/schema', { typeSchemas: types(n) });
      const backups = () => (fs.existsSync(inFiles('schema')) ? fs.readdirSync(inFiles('schema')) : []).filter((f) => f.startsWith('_schema-backup-')).length;
      const held = () => Object.keys(d.loader.getConfig().spaces.find((s) => s.id === 'schema').meta.typeSchemas.entity).length;
      taken(await put(60), 'a schema');
      await isFull('schema');
      taken(await put(60), 'the same schema');
      assert.equal(backups(), 0, 'a backup of a schema that was not replaced');
      taken(await put(50), 'a smaller schema');
      assert.equal(backups(), 1, 'the larger one is kept in a backup');
      // Room for the type that is new, and not for the backup of the fifty that stand.
      limit('schema', await holdsNow('schema') + KiB);
      refused(await put(51), 'a schema with one type more, whose backup does not fit');
      assert.deepEqual([held(), backups()], [50, 1]);
      limit('schema', await holdsNow('schema') + 100 * KiB);
      taken(await put(51), 'the same with room for both');
      assert.deepEqual([held(), backups()], [51, 2]);
    });
  });

  describe('what adds something is refused, and what was there stays', () => {
    it('a longer label of an edge', async () => {
      const edge = id('a1');
      await entities('labels');
      await seed('labels', 'edges', build.edge('labels', edge, 5, { from: ends[0], to: ends[1], label: 'a label of some length' }));
      const relabel = async (label) => send('PATCH', inSpace('labels', `edges/${(await coll('labels', 'edges').findOne({}))._id}`), { label });
      await isFull('labels');
      refused(await relabel('a label that is a good deal longer than the one it had'), 'a longer label');
      assert.deepEqual((await coll('labels', 'edges').find({}).toArray()).map((e) => [e._id, e.label]), [[edge, 'a label of some length']]);
      taken(await relabel('short'), 'a shorter label');
      assert.deepEqual((await coll('labels', 'edges').find({}).toArray()).map((e) => e.label), ['short']);
    });

    it('a merge with a long value that neither record had', async () => {
      await seed('merged', 'entities', build.entity('merged', ends[0], 1, { properties: { note: 'one' } }), build.entity('merged', ends[1], 2, { properties: { note: 'two' } }));
      const merge = (customValue) => send('POST', inSpace('merged', `entities/${ends[0]}/merge/${ends[1]}`), { resolutions: [{ key: 'note', resolution: 'custom', customValue }] });
      const notes = async () => (await coll('merged', 'entities').find({}).sort({ _id: 1 }).toArray()).map((e) => e.properties.note);
      await isFull('merged');
      refused(await merge(text(20)), 'a merge that makes them longer than they were');
      assert.deepEqual(await notes(), ['one', 'two']);
      taken(await merge('three'), 'a merge with a short value');
      assert.deepEqual(await notes(), ['three']);
    });

    it('a schema that comes with an RDF import', async () => {
      const person = '<http://people.example/ada> a <http://people.example/Person> ; <http://www.w3.org/2000/01/rdf-schema#label> "Ada" .';
      const load = () => d.importRest(d.key, 'loaded', person, { params: { schema: 'generate', from: ['data'], inferMinSupport: 1 } });
      const held = () => Object.keys(d.loader.getConfig().spaces.find((s) => s.id === 'loaded').meta.typeSchemas?.entity ?? {});
      await isFull('loaded');
      const answer = await load();
      refused(answer, 'an import with its schema');
      assert.ok(answer.body.usedGiB > answer.body.limitGiB, answer.text);
      assert.deepEqual([held(), await coll('loaded', 'entities').countDocuments({})], [[], 0]);
      limit('loaded', MiB);
      taken(await load(), 'the same with room');
      assert.deepEqual([held(), await coll('loaded', 'entities').countDocuments({})], [['Person'], 1]);
    });
  });

  it('what was stored without a question counts for the next save: the backup of a schema that became smaller', async () => {
    const put = (n) => send('PUT', '/api/spaces/backed/schema', { typeSchemas: types(n) });
    taken(await put(400), 'a large schema');
    const backupAtLeast = 16 * KiB;
    assert.ok(JSON.stringify(types(400)).length > backupAtLeast, 'fixture: the backup is too small to fill the room');
    limit('backed', await holdsNow('backed') + backupAtLeast);
    taken(await save('backed', 1), 'a save, after which the size of the space is known');
    taken(await put(399), 'a smaller schema');
    refused(await save('backed', 1), 'a save whose room the backup took');
  });

  const MEMBER = 'a-member';
  const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
  /** How `MEMBER` sends a file to the space: as one body, or the part of it from one byte to before another. */
  const sentByMember = async (space) => {
    const { key } = await d.mint(`of a member of ${space}`, { [space]: d.row({ files: 'write', knowledge: 'write' }) }, { peerInstanceId: MEMBER });
    const post = (file, raw, headers) => send('POST', `/api/files/${space}?path=${file}`, undefined, { raw, headers: { Authorization: `Bearer ${key}`, ...headers } });
    return {
      whole: (file, bytes) => post(file, bytes),
      part: (file, bytes, from, to) => post(file, bytes.slice(from, to), { 'Content-Range': `bytes ${from}-${to - 1}/${bytes.length}`, 'X-Expected-Sha256': sha256(bytes) }),
    };
  };

  it('a file a member sends in parts is asked for as what it becomes: a second file beside ours, or its next version', async () => {
    const { recordSyncBase } = await import('../../server/dist/sync/file-agreement.js');
    const PATH = 'report.bin', whole = 40 * KiB;
    const ours = text(40), theirs = 'y'.repeat(whole);
    const { part } = await sentByMember('sent');
    const firstPart = () => part(PATH, theirs, 0, KiB);
    taken(await send('POST', `/api/files/sent?path=${PATH}`, undefined, { raw: ours }), 'our own file');
    limit('sent', await holdsNow('sent') + whole / 2);
    refused(await firstPart(), 'theirs, which would stand beside ours');
    assert.deepEqual(d.staged('sent').filter((f) => f.endsWith('.bin')), []);
    // Both sides held ours once, so theirs is the next version and takes its place.
    await recordSyncBase('sent', PATH, MEMBER, sha256(ours));
    taken(await firstPart(), 'the same file as the next version of ours');
  });

  it('a file of a member that found no room waits no more once it is stored beside ours, in whichever way it is sent', async () => {
    const { waitsHere } = await import('../../server/dist/sync/waits-for-room.js');
    const { whole, part } = await sentByMember('beside');
    const theirs = 'y'.repeat(2 * KiB);
    const ways = {
      'as one body': (file) => whole(file, theirs),
      'in parts': async (file) => { const first = await part(file, theirs, 0, KiB); return first.status === 202 ? part(file, theirs, KiB, 2 * KiB) : first; },
    };
    for (const [way, sendIt] of Object.entries(ways)) {
      const file = `${way.replaceAll(' ', '-')}.bin`;
      limit('beside', MiB);
      taken(await send('POST', `/api/files/beside?path=${file}`, undefined, { raw: text(2) }), 'our own file');
      limit('beside', 1);
      refused(await sendIt(file), `theirs ${way}, while the space is full`);
      assert.equal(waitsHere('beside'), true, `fixture: a refused file is not known to wait: ${way}`);
      limit('beside', MiB);
      const answer = await sendIt(file);
      assert.deepEqual([answer.status, typeof answer.body?.conflict?.path], [200, 'string'], `fixture: theirs was not stored beside ours: ${way}: ${answer.text}`);
      assert.equal(waitsHere('beside'), false, `the space still says that something waits for room, so a real difference to the member is told to nobody: ${way}`);
    }
  });

  it('a member\'s version that is kept beside ours already asks for no room when it is sent again, and another version of the file does', async () => {
    const { waitsHere } = await import('../../server/dist/sync/waits-for-room.js');
    const PATH = 'plan.bin', whole = 4 * KiB;
    const { part } = await sentByMember('kept');
    /** Both parts of `bytes`; the first is answered as every part before the last is, whatever is decided later. */
    const inParts = async (bytes, way) => {
      const first = await part(PATH, bytes, 0, whole / 2);
      assert.equal(first.status, 202, `the first part ${way}: ${first.text}`);
      return part(PATH, bytes, whole / 2, whole);
    };
    const theirs = 'y'.repeat(whole), another = 'z'.repeat(whole);
    taken(await send('POST', `/api/files/kept?path=${PATH}`, undefined, { raw: text(4) }), 'our own file');
    const copy = (await inParts(theirs, 'while there is room')).body?.conflict?.path;
    assert.equal(typeof copy, 'string', 'fixture: their version was not kept beside ours');
    await isFull('kept');

    const again = await inParts(theirs, 'of a version that lies here already');
    assert.deepEqual([again.status, again.body?.conflict?.path], [200, copy], again.text);
    assert.equal(waitsHere('kept'), false, 'a file that nobody would store waits for room');
    // The parts go behind the answer.
    const parts = () => d.staged('kept').filter((f) => f.endsWith('.bin'));
    await waitFor(() => parts().length === 0, 15_000, 20, () => parts().join(', '), { what: 'the parts of a version that is not stored again to be gone' });

    refused(await part(PATH, another, 0, whole / 2), 'another version of the same size');
    assert.equal(waitsHere('kept'), true, 'fixture: a refused file of a member is not known to wait');

    const FIRST = [0, whole / 2], LAST = [whole / 2, whole];
    for (const [goesOn, sent] of [['from its first part', [FIRST, LAST]], ['with its last part', [LAST]]]) {
      const begun = await part(PATH, theirs, ...FIRST);
      assert.equal(begun.status, 202, `fixture: the version that lies here already: ${begun.text}`);
      let answer;
      for (const range of sent) answer = await part(PATH, another, ...range);
      refused(answer, `another version that goes on ${goesOn} where the one that lies here began`);
      assert.deepEqual(parts(), [], 'its parts stay');
    }
  });

  describe('a file of a member that needed no room at its first part is asked for what it is at its last one', () => {
    const whole = 4 * KiB, theirs = 'y'.repeat(whole), edited = 'e'.repeat(whole);
    let part, recordSyncBase;
    before(async () => {
      ({ part } = await sentByMember('changes'));
      ({ recordSyncBase } = await import('../../server/dist/sync/file-agreement.js'));
    });
    const put = async (file, bytes) => taken(await send('POST', `/api/files/changes?path=${file}`, undefined, { raw: bytes }), `our own ${file}`);
    const remove = async (file) => taken(await send('DELETE', `/api/files/changes?path=${encodeURIComponent(file)}`), `the deletion of ${file}`);
    const first = (file) => part(file, theirs, 0, whole / 2), last = (file) => part(file, theirs, whole / 2, whole);
    /** `before`: how the file comes to need no room, while there is some. `meanwhile`: what somebody does here between the two parts. */
    const WAYS = {
      'it was to take the place of ours, and we edited that': {
        before: async (file) => { await put(file, text(4)); await recordSyncBase('changes', file, MEMBER, sha256(text(4))); },
        meanwhile: async (file) => { limit('changes', MiB); await put(file, edited); limit('changes', 1); },
      },
      'it was kept beside ours before, and somebody deleted that copy': {
        before: async (file) => {
          await put(file, text(4));
          taken(await first(file), 'the first part, while there is room');
          const kept = await last(file);
          assert.equal(typeof kept.body?.conflict?.path, 'string', `fixture: it was not kept beside ours: ${kept.text}`);
          return kept.body.conflict.path;
        },
        meanwhile: (file, copy) => remove(copy),
      },
    };
    for (const [i, [way, { before: prepare, meanwhile }]] of Object.entries(WAYS).entries()) {
      it(way, async () => {
        const { waitsHere } = await import('../../server/dist/sync/waits-for-room.js');
        const file = `changes-${i}.bin`, parts = () => d.staged('changes').filter((f) => f.endsWith('.bin'));
        limit('changes', MiB);
        const copy = await prepare(file);
        await isFull('changes');
        const begun = await first(file);
        assert.equal(begun.status, 202, `fixture: its first part asked for room: ${begun.text}`);
        await meanwhile(file, copy);
        refused(await last(file), 'its last part, which would store all of it');
        assert.deepEqual(parts(), [], 'its parts stay, and nothing can complete them');
        assert.equal(waitsHere('changes'), true, 'it is not known to wait for room');

        limit('changes', MiB);
        taken(await first(file), 'its first part once there is room');
        const stored = await last(file);
        taken(stored, 'its last part once there is room');
        assert.equal(fs.readFileSync(inFiles('changes', stored.body?.conflict?.path ?? file), 'utf8'), theirs);
      });
    }

    it('but not when we deleted it meanwhile: it is not stored, so it does not wait for room either', async () => {
      const { waitsHere } = await import('../../server/dist/sync/waits-for-room.js');
      const file = 'deleted.bin';
      limit('changes', MiB);
      await put(file, text(1));
      await recordSyncBase('changes', file, MEMBER, sha256(theirs));
      await isFull('changes');
      const begun = await first(file);
      assert.equal(begun.status, 202, `fixture: a version older than ours asked for room: ${begun.text}`);
      await remove(file);
      const answer = await last(file);
      assert.deepEqual([answer.status, answer.body], [200, { tombstoned: true }], answer.text);
      assert.equal(waitsHere('changes'), false, 'a file that nobody would store waits for room');
    });

    it('and when nothing changed it takes the place of ours in the full space', async () => {
      const file = 'unchanged.bin';
      limit('changes', MiB);
      await put(file, text(4));
      await recordSyncBase('changes', file, MEMBER, sha256(text(4)));
      await isFull('changes');
      taken(await first(file), 'its first part');
      taken(await last(file), 'its last part');
      assert.equal(fs.readFileSync(inFiles('changes', file), 'utf8'), theirs);
    });
  });

  it('a file that was promised its room keeps it to the end, also when its hash is named with the first part only and the limit is lower by then', async () => {
    const PATH = 'named-once.bin', bytes = text(4), half = 2 * KiB;
    const part = (from, to, headers) => send('POST', `/api/files/once?path=${PATH}`, undefined, {
      raw: bytes.slice(from, to), headers: { 'Content-Range': `bytes ${from}-${to - 1}/${bytes.length}`, ...headers },
    });
    limit('once', MiB);
    taken(await part(0, half, { 'X-Expected-Sha256': sha256(bytes) }), 'its first part');
    await isFull('once');
    const last = await part(half, bytes.length);
    taken(last, 'its last part');
    assert.equal(last.body?.sha256, sha256(bytes), last.text);
  });

  it('an older version than ours that a member sends again asks for no room: it is not stored', async () => {
    const { recordSyncBase } = await import('../../server/dist/sync/file-agreement.js');
    const PATH = 'notes.bin', whole = 4 * KiB, agreed = 'y'.repeat(whole);
    const { part } = await sentByMember('older');
    taken(await send('POST', `/api/files/older?path=${PATH}`, undefined, { raw: text(1) }), 'our own file, which is newer and shorter');
    await recordSyncBase('older', PATH, MEMBER, sha256(agreed));
    await isFull('older');
    const first = await part(PATH, agreed, 0, whole / 2);
    assert.equal(first.status, 202, `the first part: ${first.text}`);
    const last = await part(PATH, agreed, whole / 2, whole);
    assert.deepEqual([last.status, last.body?.skipped], [200, 'older'], last.text);
  });

  it('an upload that ends without a file gives its room back, whatever ended it, and the next try is stored', async () => {
    const whole = 4 * KiB, bytes = text(4), last = 3 * KiB, other = 'z'.repeat(whole);
    const { encryptChunked } = await import('../../server/dist/config/secretbox.js');
    const part = (file, from, to, promised) => send('POST', `/api/files/ended?path=${file}`, undefined, {
      raw: bytes.slice(from, to), headers: { 'Content-Range': `bytes ${from}-${to - 1}/${whole}`, ...(promised ? { 'X-Expected-Sha256': sha256(promised) } : {}) },
    });
    const staged = () => d.staged('ended').filter((f) => f.endsWith('.bin'));
    const ways = {
      'parts that overlap': { status: 409, end: (file) => part(file, 2 * KiB, whole) },
      'other bytes than the promised ones': { status: 422, end: (file) => part(file, last, whole, other) },
      'a part that cannot be read back': { status: 500, end: (file) => {
        fs.writeFileSync(staged()[0], encryptChunked(Buffer.from(bytes.slice(0, last)), { key: randomBytes(32), kdf: 'raw' }));
        return part(file, last, whole);
      } },
    };
    const { storedWithoutAsking } = await import('../../server/dist/quota/space-room.js');
    /**
     * Room for one of these files and no second one, by what is stored now. Each file leaves a job behind that counts as a vector until it ran, also in a
     * space that keeps none, and nothing runs it here: a figure from before the file was stored is lower than the one this limit is set by.
     */
    const roomForOne = async () => {
      limit('ended', await holdsNow('ended') + 1.5 * whole);
      storedWithoutAsking('ended');
    };
    const stored = async (file, what) => {
      taken(await part(file, 0, last), `the first part of ${what}`);
      taken(await part(file, last, whole), `the last part of ${what}`);
    };
    for (const [way, { status, end }] of Object.entries(ways)) {
      const file = `${way.replaceAll(' ', '-')}.bin`, beside = `beside-${file}`;
      await roomForOne();
      taken(await part(file, 0, last), `the first part: ${way}`);
      refused(await part(beside, 0, last), `fixture: there is room for two: ${way}`);
      const ended = await end(file);
      assert.equal(ended.status, status, `fixture: ${way}: ${ended.text}`);
      assert.deepEqual(staged(), [], way);
      await stored(beside, `an upload that needs the room of the one that ended: ${way}`);
      await roomForOne();
      await stored(file, `the next try: ${way}`);
    }
  });

  it('a part whose sender leaves while it waits for its turn is not stored: it would hold room for a file nobody goes on with', async () => {
    const { storeChunk } = await import('../../server/dist/files/chunks.js');
    const PATH = 'quits.bin', whole = 2 * KiB, WAITING = 8;
    const inHand = (start) => storeChunk('quits', PATH, Buffer.from(text(1)), start, whole);
    const part = (start, leaves) => send('POST', `/api/files/quits?path=${PATH}`, undefined, { raw: text(1), leaves, headers: { 'Content-Range': `bytes ${start}-${start + KiB - 1}/${whole}` } });
    // The connections as the server sees them: a client that hangs up knows only its own side.
    const sockets = [];
    const seen = ({ request, socket }) => { if (request.url.includes(PATH)) sockets.push(socket); };
    const leave = new AbortController();
    await inHand(0);
    const { room } = await inHand(KiB);   // every part is there, and the turn is this case's until the room ends
    diagnostics.subscribe('http.server.request.start', seen);
    try {
      // One more than may wait is turned away at once, so its answer says that the others wait.
      const first = await Promise.race(Array.from({ length: WAITING + 1 }, () => part(0, leave.signal)));
      assert.equal(first.status, 409, first.text);
      leave.abort();
      await waitFor(() => sockets.filter((s) => s.destroyed).length >= WAITING, 15_000, 20, () => `${sockets.filter((s) => s.destroyed).length} of ${sockets.length} are closed`, { what: 'the server to see that the senders left' });
    } finally {
      diagnostics.unsubscribe('http.server.request.start', seen);
      await room.discard();
      room.cancel();
    }
    // It gets its turn after all of them: with a part of theirs staged it would be the one that completes the file.
    const next = await part(KiB);
    assert.deepEqual([next.status, next.body?.received], [202, KiB], `a part of a sender that had left was stored: ${next.text}`);
  });

  describe('the instance', () => {
    const total = (bytes) => d.loader.mutateConfig((cfg) => { if (bytes === null) delete cfg.storage; else cfg.storage = { total: { softLimitGiB: bytes / GiB, hardLimitGiB: bytes / GiB } }; });
    const instanceHolds = async () => {
      const { files, brain } = await (await import('../../server/dist/quota/quota.js')).measureUsage();
      return (files + brain) * GiB;
    };

    it('takes a copy that moves to another space while it is full, and a full space does not', async () => {
      const COPY = 'doc.conflict-peer.txt', copies = ['one', 'two'];
      const conflict = async (name) => {
        for (const rel of [`${name}/doc.txt`, `${name}/${COPY}`]) taken(await send('POST', `/api/files/from?path=${rel}`, undefined, { raw: text(20) }), rel);
        const made = await send('POST', '/api/conflicts/seed', { spaceId: 'from', originalPath: `${name}/doc.txt`, conflictPath: `${name}/${COPY}`, peerInstanceId: 'a-peer' });
        taken(made, 'the conflict');
        return made.body.id;
      };
      const move = (conflictId) => send('POST', `/api/conflicts/${encodeURIComponent(conflictId)}/resolve`, { action: 'save-to-space', targetSpaceId: 'to' });
      const at = (name) => ['from', 'to'].map((space) => fs.existsSync(inFiles(space, name, COPY)));
      const [first, second] = [await conflict(copies[0]), await conflict(copies[1])];
      total(1);
      try {
        refused(await save('from', 1), 'a save on the full instance');
        taken(await move(first), 'the copy, whose bytes the instance holds already');
        assert.deepEqual(at(copies[0]), [false, true]);
      } finally { total(null); }
      await isFull('to');
      refused(await move(second), 'a copy into a full space');
      assert.deepEqual(at(copies[1]), [true, false]);
      assert.equal(await coll('from', 'conflicts').countDocuments({ _id: second }), 1, 'the conflict was closed though nothing was done');
      limit('to', MiB);
      taken(await move(second), 'the same with room');
      assert.deepEqual(at(copies[1]), [false, true]);
    });

    it('gives the room of an upload nobody continues to a save in another space', async () => {
      const whole = 50 * MiB;
      total(await instanceHolds() + whole + 10 * MiB);
      try {
        taken(await send('POST', '/api/files/left?path=film.bin', undefined, { raw: text(1), headers: { 'Content-Range': `bytes 0-${KiB - 1}/${whole}` } }), 'the first part of an upload');
        total(await instanceHolds() + 10 * MiB);
        refused(await save('asks', 1), 'a save beside an upload that goes on');
        leaveIdle('left');
        taken(await save('asks', 1), 'the same save once nobody had continued it for an hour');
        assert.deepEqual(d.staged('left').filter((f) => f.endsWith('.bin')), []);
      } finally { total(null); }
    });
  });
});
