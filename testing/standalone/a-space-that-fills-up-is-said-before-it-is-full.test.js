/**
 * A space that fills up is said before it is full: once in the log for each change, in the answer of each save, in two metrics, and at the start (Q-982).
 *
 * ## The rules
 *
 *  - **Log:** one line when nine tenths of a limit are used, one when a save is refused, one when there is room again after that. A state is over when
 *    less than 85 % is used, so a space that goes up and down around nine tenths does not fill the log.
 *  - **Answer:** `collectRoomNotes` hands a request the sentences of its own writes and of nobody else's, one for a limit however many writes it made.
 *    Nothing is measured for it: a burst of saves costs the one measurement the question for room makes.
 *  - **Metrics:** the used share of each space that has a limit, from the figure that is kept, and the refused writes by the limit they met. A scrape
 *    measures nothing.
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
import { importOrFail } from '../_shared/import-or-fail.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { metricSeries, metricValue } from './_metric-series.mjs';

const dir = tempInstanceDir('ythril-room-said-');
const GiB = 1024 ** 3;
/** A space for each case, so that none begins in the state another one left. */
const LIMITED = ['changes', 'noted', 'roomy', 'burst', 'metered', 'started', 'unread'];
const FREE = 'free';

/** What each space holds, as a share of its limit of 1 GiB; a space without an entry cannot be measured. */
const held = new Map();
let measured = [];
const SOURCES = {
  measureSpace: async (id) => {
    measured.push(id);
    const share = held.get(id);
    if (share === undefined) throw new Error('the store does not answer');
    const part = (share * GiB) / 4;
    return { files: 2 * part, uploads: part, brain: 2 * part, records: part, pending: part, incomplete: [] };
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
    ];
    it('says each change of a space once', async () => {
      for (const [n, { share, asks = 0, says, why = 'there is room' }] of steps.entries()) {
        holds('changes', share);
        const { result, lines } = await logLinesDuring(() => save('changes', asks));
        const at = `step ${n + 1}, ${share} of the limit`;
        assert.equal(result, asks === 0, `${at}: the save ${result ? 'ran' : 'was refused'}`);
        if (!says) { assert.deepEqual(lines, [], `${at}: ${why}`); continue; }
        assert.equal(lines.length, 1, `${at}: ${lines.join('\n') || 'no line'}`);
        assert.match(lines[0], says, at);
        assert.ok(lines[0].includes("'changes'"), `the line does not name the space: ${lines[0]}`);
      }
    });
  });

  describe('the answer', () => {
    const collected = async (run) => {
      const { collectRoomNotes } = await importOrFail('server/dist/quota/room-notes.js', 'what a request learns of the room that is left');
      return collectRoomNotes(async (notes) => { await run(); return [...notes()]; });
    };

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

    it('costs no measurement of its own', async () => {
      holds('burst', 0.92);
      for (let i = 0; i < 5; i++) assert.equal((await collected(() => save('burst'))).length, 1);
      assert.deepEqual(measured, ['burst']);
    });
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
    assert.deepEqual(about(FREE), []);
    measured = [];
    assert.equal(await save('started'), true);
    assert.deepEqual(measured, []);
  });
});
