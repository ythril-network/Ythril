/**
 * A write pays for the question about room only where there is a limit, and a store that cannot say what it holds refuses nobody (Q-982).
 *
 * ## The rules
 *
 *  - `withRoom` measures nothing for a space without a limit on an instance without one: a write there costs what it did.
 *  - Where there is a limit and the measurement fails, the write runs, and the log says it once, not once per write.
 *  - A size the database reports below zero, or as no number (it can after a hard stop), counts as none; the log names the collection, the figure says that
 *    it lacks it, and the other collections still count.
 *
 * There is no database here on purpose: every measurement fails, so one that is made shows.
 *
 * Run: node --test testing/standalone/a-space-without-a-limit-is-never-measured.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir, removeInstanceDir, bootInstance } from './_vote-round-instance.mjs';
import { importOrFail } from '../_shared/import-or-fail.mjs';
import { logLinesDuring } from './_log-lines.mjs';

const dir = tempInstanceDir('ythril-room-no-store-');
const GiB = 1024 ** 3;

describe('without a store', () => {
  before(async () => {
    await bootInstance(dir, { instanceId: 'room-test', spaces: [
      { id: 'free', label: 'free', folders: [] }, { id: 'bound', label: 'bound', folders: [], maxGiB: 1 },
    ] });
    await importOrFail('server/dist/spaces/room-sources.js', 'what measures a space for its limit');
  });
  after(() => removeInstanceDir(dir));
  const write = async (id) => {
    const { withRoom } = await importOrFail('server/dist/quota/space-room.js', 'the question a write asks for room');
    return logLinesDuring(() => withRoom(id, { brain: 2 * GiB }, async () => 'ran'));
  };

  it('a space without a limit is never measured', async () => {
    const { result, lines } = await write('free');
    assert.equal(result, 'ran');
    assert.deepEqual(lines, []);
  });

  it('one whose measurement fails refuses nobody, and says so once', async () => {
    const first = await write('bound');
    assert.equal(first.result, 'ran');
    assert.equal(first.lines.filter((l) => l.includes('bound')).length, 1, first.lines.join('\n'));
    const second = await write('bound');
    assert.equal(second.result, 'ran');
    assert.deepEqual(second.lines, []);
  });
});

it('a size below zero, or no number, counts as none and is said in the log and beside the figure, and the others still count', async () => {
  const { sumOfSizes } = await importOrFail('server/dist/spaces/space-figure.js', 'the figure of a space');
  const { result, lines } = await logLinesDuring(() => sumOfSizes([
    { collection: 'work_facts', size: 500 }, { collection: 'work_edges', size: -5 }, { collection: 'work_links', size: undefined }, { collection: 'work_files', size: 70 },
  ]));
  assert.equal(result.bytes, 570);
  assert.equal(result.incomplete?.length, 2, `the figure does not say what it lacks: ${JSON.stringify(result)}`);
  for (const [i, off] of ['work_edges', 'work_links'].entries()) {
    assert.ok(lines.some((l) => l.includes(off)), `the log does not name ${off}: ${lines.join('\n')}`);
    assert.ok(result.incomplete[i].includes(off), `the figure does not name ${off}: ${result.incomplete[i]}`);
  }
});
