/**
 * A space that fills up is said before it is full: once in the log for each change, in the answer of each save, in two metrics, and at the start (Q-982).
 *
 * ## The rules
 *
 *  - **Log:** one line when nine tenths of a limit are used, one when a save is refused, one when there is room again after that. A state is over when
 *    less than 85 % is used, so a space that goes up and down around nine tenths does not fill the log. A save that is too large for a space with room is
 *    said as such, also right after the space was full.
 *  - **Answer:** `collectRoomNotes` hands a request the sentences of its own writes and of nobody else's, one for a limit however many writes it made, and
 *    only for a limit on what the write makes bigger. The last part of an upload is told too, although room was asked for with the first. It rests on a
 *    figure of at most five minutes: a space that was emptied is not called nearly full. A burst of saves costs one measurement.
 *    On REST it goes on the writes of the API, and on nothing that is sent to a member or to MCP, whose tools say it themselves.
 *  - **Metrics:** the used share of each space that has a limit, from the figure that is kept, and the refused writes by the limit they met. A scrape
 *    waits for nothing; a figure older than an hour is renewed behind it, or a space nobody writes to would show for ever what it once held.
 *  - **Trial:** a write that is only tried (a dry run) is answered as the write would be, and neither logged, counted nor told.
 *  - **Start:** one line for each space with a limit, with its figure, its limit and its parts, also when there is room. No version before this one
 *    enforced the limit or showed the whole figure, so the first start is where an operator reads that a space is near it. A space that cannot be measured
 *    is named and keeps no other from its line.
 *
 * The figures come from the test: what measures a space is asked in `a-write-that-does-not-fit-its-space-never-starts-db.test.js`.
 *
 * Run: node --test testing/standalone/a-space-that-fills-up-is-said-before-it-is-full.test.js (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir, removeInstanceDir, bootInstance } from './_vote-round-instance.mjs';
import { backgroundSettled } from '../_shared/background-settled.mjs';
import { importOrFail } from '../_shared/import-or-fail.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { metricSeries, metricValue } from './_metric-series.mjs';

const dir = tempInstanceDir('ythril-room-said-');
const GiB = 1024 ** 3;
/** A space for each case, so that none begins in the state another one left. */
const LIMITED = ['changes', 'large', 'noted', 'tool', 'roomy', 'burst', 'parts', 'emptied', 'metered', 'quiet', 'tried', 'started', 'floor', 'unread'];
const FREE = 'free';

/** Why the figure of the space 'floor' is lower than what it holds. */
const UNREAD = 'photos (EACCES)';

/** What each space holds, as a share of its limit of 1 GiB; a space without an entry cannot be measured. */
const held = new Map();
let measured = [];
const SOURCES = {
  measureSpace: async (id) => {
    measured.push(id);
    const share = held.get(id);
    if (share === undefined) throw new Error('the store does not answer');
    const part = (share * GiB) / 4;
    return { files: 2 * part, uploads: part, brain: 2 * part, records: part, pending: part, incomplete: id === 'floor' ? [UNREAD] : [] };
  },
  dropIdleUploads: async () => false,
};

describe('a space that fills up', () => {
  let loader, room;
  before(async () => {
    const spaces = [...LIMITED.map((id) => ({ id, label: id, folders: [], maxGiB: 1 })), { id: FREE, label: FREE, folders: [] }];
    loader = await bootInstance(dir, { instanceId: 'room-said', spaces });
    room = await importOrFail('server/dist/quota/space-room.js', 'the question a write asks for room');
    room.defineRoomSources(SOURCES);
  });
  after(() => removeInstanceDir(dir));
  beforeEach(() => { measured = []; });

  /** From now on `id` holds `share` of its limit, and the next question for room sees it. */
  const holds = (id, share) => { held.set(id, share); room.storedWithoutAsking(id); };
  /** A save of `share` of the limit into `id`: true when it ran. */
  const save = (id, share = 0) => room.withRoom(id, { brain: Math.max(1, share * GiB) }, async () => true)
    .catch((err) => { assert.equal(err.name, 'QuotaError', err.stack); return false; });

  describe('the log', () => {
    const steps = [
      { share: 0.5, says: null },
      { share: 0.91, says: /91 %/ },
      { share: 0.95, says: null, why: 'it has been said' },
      { share: 0.95, asks: 0.2, says: /refused/ },
      { share: 0.96, asks: 0.2, says: null, why: 'it has been said' },
      { share: 0.88, says: null, why: 'it is still nearly full' },
      { share: 0.5, says: /room again/ },
      { share: 0.92, says: /92 %/ },
      { share: 0.7, says: null, why: 'it was never full, so nobody waits for the news' },
      { share: 0.93, says: /93 %/ },
      { share: 0.95, asks: 0.2, says: /refused/ },
      { share: 0.3, asks: 0.8, says: [/room again/, /A write was refused: /], why: 'it was emptied, and this one is too large for the room there is' },
    ];
    const tooLarge = [
      { share: 0.3, asks: 0.8, says: /A write was refused: / },
      { share: 0.3, asks: 0.8, says: null, why: 'one that is too large is said once in ten minutes' },
      { share: 0.3, says: null, why: 'the space was never full, so nobody waits for the news' },
      { share: 0.95, asks: 0.2, says: /further ones are not logged/ },
    ];
    for (const [space, title, table] of [['changes', 'says each change of a space once', steps], ['large', 'does not call a space full for one save that is too large', tooLarge]]) {
      it(title, async () => {
        for (const [n, { share, asks = 0, says, why = 'there is room' }] of table.entries()) {
          holds(space, share);
          const { result, lines } = await logLinesDuring(() => save(space, asks));
          const at = `step ${n + 1}, ${share} of the limit`;
          assert.equal(result, asks === 0, `${at}: the save ${result ? 'ran' : 'was refused'}`);
          const wanted = says === null ? [] : [says].flat();
          assert.equal(lines.length, wanted.length, `${at}, ${why}: ${lines.join('\n') || 'no line'}`);
          for (const [i, words] of wanted.entries()) {
            assert.match(lines[i], words, at);
            assert.ok(lines[i].includes(`'${space}'`), `the line does not name the space: ${lines[i]}`);
          }
        }
      });
    }
  });

  const collected = async (run) => {
    const { collectRoomNotes } = await importOrFail('server/dist/quota/room-notes.js', 'what a request learns of the room that is left');
    return collectRoomNotes(async (notes) => { await run(); return [...notes()]; });
  };
  const realNow = Date.now, MINUTE = 60_000;
  let ahead = 0;
  /** From now until the case is over the clock shows `ms` more than it is. */
  const later = (t, ms) => { ahead = ms; if (Date.now === realNow) t.mock.method(Date, 'now', () => realNow() + ahead); };

  describe('the answer', () => {
    it('is told of a limit that is nearly used up once, however many writes the operation makes, and of its own spaces only', async () => {
      holds('noted', 0.92);
      holds('roomy', 0.5);
      const [near, far] = await Promise.all([
        collected(async () => { await room.withRoom('noted', { brain: 10 }, async () => { await save('noted'); await save('noted'); }); await save('noted'); }),
        collected(() => save('roomy')),
      ]);
      assert.equal(near.length, 1, near.join('\n') || 'nothing was said');
      assert.match(near[0], /Space 'noted'.*92(\.\d+)? %/);
      assert.deepEqual(far, []);
    });

    it('costs a burst of saves one measurement', async () => {
      holds('burst', 0.92);
      for (let i = 0; i < 5; i++) assert.equal((await collected(() => save('burst'))).length, 1);
      assert.deepEqual(measured, ['burst']);
    });

    it('reaches the last part of an upload, whose room was asked for with the first', async () => {
      holds('parts', 0.92);
      let hold;
      const first = await collected(async () => { hold = await room.holdRoom('parts', { files: 1_000 }); });
      const last = await collected(() => room.withHeldRoom('parts', hold, async () => undefined));
      hold.end();
      assert.deepEqual([first.length, last.length], [1, 1]);
    });

    it('does not call a space nearly full that was emptied meanwhile', async (t) => {
      holds('emptied', 0.95);
      assert.equal((await collected(() => save('emptied'))).length, 1, 'fixture: it is nearly full');
      held.set('emptied', 0.2);   // records were deleted, and a delete asks nobody
      later(t, 6 * MINUTE);
      assert.deepEqual(await collected(() => save('emptied')), []);
    });

    it('is added to what a tool answers, and leaves the rest of the answer, a refusal and an answer without a note as they were', async () => {
      const { withRoomNotes } = await importOrFail('server/dist/mcp/room-notes-answer.js', 'what a tool call says of the room that is left');
      const answered = (rest = {}) => ({
        status: 200, callSpace: 'tool',
        result: { content: [{ type: 'text', text: '{"id":"a"}' }], structuredContent: { id: 'a', warnings: [{ field: 'colour' }] }, ...rest },
      });
      const call = (outcome) => withRoomNotes(async () => { await save('tool'); return outcome; });
      holds('tool', 0.92);
      const { status, callSpace, result: { content: [own, ...added], structuredContent: { storageWarning, storageWarningText, ...said } } } = await call(answered());
      assert.deepEqual({ status, callSpace, result: { content: [own], structuredContent: said } }, answered());
      assert.equal(storageWarning, true);
      assert.deepEqual(added, [{ type: 'text', text: `⚠️ Storage warning: ${storageWarningText}` }]);
      assert.deepEqual(await call(answered({ isError: true })), answered({ isError: true }));
      holds('tool', 0.5);
      assert.deepEqual(await call(answered()), answered());
    });

    it('is put on what a write of the API is answered, however its path is written, and on nothing a member or MCP is answered', async () => {
      const { sayRoomLeft } = await importOrFail('server/dist/api/say-room-left.js', 'what puts the room that is left on an answer');
      const { noteRoom } = await importOrFail('server/dist/quota/room-notes.js', 'what a request learns of the room that is left');
      const answerTo = (method, path, authToken) => {
        const sent = [];
        const res = { statusCode: 200, json: (body) => sent.push(body) };
        sayRoomLeft({ method, path, authToken }, res, () => { noteRoom('limit', 'nearly full'); res.json({ id: 'a' }); });
        return sent;
      };
      const plain = { id: 'a' };
      const told = { ...plain, storageWarning: true, storageWarningText: 'nearly full' };
      for (const [method, path, answer, token] of [
        ['POST', '/api/brain/spaces/tool/facts', told],
        ['POST', '/api/conflicts/a/resolve', told],
        ['DELETE', '/API/files/tool', told],
        ['POST', '/api/files/tool', plain, { peerInstanceId: 'another-member' }],
        ['GET', '/api/spaces', plain],
        ['POST', '/api/sync/facts', plain],
        ['POST', '/API/Sync/facts', plain],
        ['POST', '/mcp', plain],
      ]) assert.deepEqual(answerTo(method, path, token), [answer], `${method} ${path}`);
    });

    it('names only a limit on what the write makes bigger', async () => {
      const { LimitWatch } = await importOrFail('server/dist/quota/room-level.js', 'how near a limit is, and who is told');
      const watch = new LimitWatch('This instance', () => 95);
      const told = (grew) => collected(async () => watch.note([{ name: 'files', bytes: 100 }], [], grew));
      assert.equal((await told({ files: 1, brain: 0 })).length, 1);
      assert.deepEqual(await told({ files: 0, brain: 1 }), []);
    });
  });

  it('a write that is only tried is answered as the write would be, and neither logged, counted nor told', async () => {
    holds('tried', 0.95);
    const before = await metricValue('ythril_storage_refused_total', { limit: 'space' });
    const tries = async (share) => room.holdRoom('tried', { brain: share * GiB }, { onlyTried: true }).then(() => 'fits', (err) => err.name);
    let answers;
    const { lines } = await logLinesDuring(async () => {
      assert.deepEqual(await collected(async () => { answers = [await tries(0.01), await tries(0.2)]; }), []);
    });
    assert.deepEqual(answers, ['fits', 'QuotaError']);
    assert.deepEqual(lines, []);
    assert.equal(await metricValue('ythril_storage_refused_total', { limit: 'space' }), before);
    const share = room.usedShares().get('tried');
    assert.ok(Math.abs(share - 0.95) < 0.001, `what was only tried is counted as written: ${share}`);
  });

  it('a scrape renews a figure older than an hour behind it, and never waits', async (t) => {
    const share = async () => (await metricSeries('ythril_space_storage_used_ratio', { labels: { space: 'quiet' } }))[0].value;
    holds('quiet', 0.95);
    await save('quiet');
    held.set('quiet', 0.25);
    later(t, 50 * MINUTE);
    measured = [];
    assert.ok(await share() > 0.9);
    assert.deepEqual(measured, [], 'a figure of less than an hour was renewed');
    later(t, 61 * MINUTE);
    assert.ok(await share() > 0.9, 'the scrape waited for a measurement');
    await backgroundSettled({ space: 'quiet', kind: 'storage-measurement' }, { what: 'the measurement behind the scrape' });
    assert.ok(Math.abs(await share() - 0.25) < 0.001, 'the space shows what it held an hour ago');
  });

  it('the metrics show how full each limited space is and what was refused, and measure nothing', async () => {
    const RATIO = 'ythril_space_storage_used_ratio';
    const refused = () => metricValue('ythril_storage_refused_total', { limit: 'space' });
    holds('metered', 0.75);
    await save('metered');
    const before = await refused();
    assert.equal(await save('metered', 0.5), false);
    assert.equal(await refused(), before + 1);
    measured = [];
    const [{ value }] = await metricSeries(RATIO, { labels: { space: 'metered' } });
    assert.ok(Math.abs(value - 0.75) < 0.001, `${value} of the limit`);
    assert.equal(await metricSeries(RATIO, { labels: { space: FREE }, absent: 'null' }), null, 'a space without a limit has no share of one');
    assert.deepEqual(measured, [], 'a scrape measured');
    loader.mutateConfig((cfg) => { delete cfg.spaces.find((s) => s.id === 'metered').maxGiB; });
    assert.equal(await metricSeries(RATIO, { labels: { space: 'metered' }, absent: 'null' }), null, 'its limit was taken away');
  });

  it('the start says what each space with a limit holds, and the first save measures nothing more', async () => {
    const { sayWhatLimitedSpacesHold } = await importOrFail('server/dist/spaces/limits-at-start.js', 'the lines about storage limits at the start');
    for (const id of LIMITED) if (id !== 'unread') holds(id, 0.4);
    held.delete('unread');
    const { lines } = await logLinesDuring(() => sayWhatLimitedSpacesHold());
    const about = (id) => lines.filter((l) => l.includes(`'${id}'`));
    assert.equal(about('started').length, 1, lines.join('\n') || 'no line');
    for (const part of ['40 %', 'files', 'records', 'uploads', 'vectors']) assert.ok(about('started')[0].includes(part), `"${part}" is not in: ${about('started')[0]}`);
    assert.equal(about('unread').length, 1, 'a space that cannot be measured is not named once');
    assert.match(about('unread')[0], /could not be measured/);
    assert.ok(about('floor')[0].includes('at least') && about('floor')[0].includes(UNREAD), `a figure that is too low is told as the whole: ${about('floor')[0]}`);
    assert.ok(!about('started')[0].includes('at least'));
    assert.deepEqual(about(FREE), []);
    measured = [];
    assert.equal(await save('started'), true);
    assert.deepEqual(measured, []);
  });
});
