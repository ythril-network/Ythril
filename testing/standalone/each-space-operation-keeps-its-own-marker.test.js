/**
 * Each rename or delete of a space has one marker of its own in config.json, and whoever writes one never changes another's (Q-1149).
 *
 * ## What it prevents
 *
 * `pendingSpaceOp` holds one marker and, under `behind`, the ones after it. The writers read it as ONE marker: a rename that failed after its data
 * moved wrote its marker over the one that stood there by then (a hand edit of config.json during the move), so that operation was never finished;
 * and it wrote back the marker it had read at its start, `behind` included, so an entry an admin had removed meanwhile came back and closed the
 * space again.
 *
 * ## What is asserted
 *
 * - a marker that is written, held, kept or cleared leaves every other operation's entry as it stands, wherever in the row it is;
 * - an operation has one entry, and its end removes every entry of it (a file written by hand can hold two);
 * - operations that can go on stand before held renames, since the resume stops at a held one;
 * - the rename of a space is taken before its deletion, which waits for it;
 * - a failed rename that somebody else finished meanwhile gets no marker: its new space would be closed for nothing;
 * - over random orders of these writes, with copies as old as the start of the operation, the entries are the ones a plain list keeps.
 *
 * Run: node --test testing/standalone/each-space-operation-keeps-its-own-marker.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { clearSpaceOp, dropUnworkableSpaceOp, holdRename, keepMovedRename, markSpaceOp, nextSpaceOp, standingSpaceOps } =
  await import('../../server/dist/spaces/space-op-marker.js');

const AT = '2026-01-01T00:00:00.000Z';
const rename = (spaceId, newId, more = {}) => ({ type: 'rename', spaceId, newId, startedAt: AT, ...more });
const removal = (spaceId) => ({ type: 'delete', spaceId, startedAt: AT });
const nameOf = (op) => (op.type === 'rename' ? `${op.spaceId}>${op.newId}` : `-${op.spaceId}`);
/** The entries in their order, each by its operation, a held one marked. */
const row = (cfg) => standingSpaceOps(cfg).map(op => nameOf(op) + (op.newIdTaken ? ' held' : ''));
/** A config whose file holds `ops` in this order, as a hand or an earlier write left them. */
const configOf = (ops, spaceIds = ['a', 'c', 'e', 'g']) => {
  const pendingSpaceOp = ops.reduceRight((behind, op) => ({ ...op, ...(behind ? { behind } : {}) }), undefined);
  return { spaces: spaceIds.map(id => ({ id, label: id })), ...(pendingSpaceOp ? { pendingSpaceOp } : {}) };
};

describe('each space operation keeps its own marker', () => {
  it('a rename that failed after its data moved keeps its marker beside another operation\'s, not in its place', () => {
    for (const other of [removal('c'), rename('c', 'd')]) {
      const cfg = configOf([other]);
      keepMovedRename(cfg, rename('a', 'b'));
      assert.deepEqual(row(cfg).sort(), [nameOf(other), 'a>b'].sort(), `the marker of '${nameOf(other)}' or of the failed rename is gone`);
      assert.equal(standingSpaceOps(cfg).find(op => op.spaceId === 'a').mayHaveMoved, true, 'the kept marker does not say that data moved');
    }
  });

  it('a verdict stored on a marker that a hand dropped stands beside another operation\'s marker, not in its place', () => {
    const cfg = configOf([removal('c')]);
    assert.equal(holdRename(cfg, rename('a', 'b'), true), true);
    assert.deepEqual(row(cfg), ['-c', 'a>b held']);
  });

  it('an entry an admin removed during a move does not come back with the marker the move had read before', () => {
    for (const write of [keepMovedRename, (cfg, op) => holdRename(cfg, op, true), markSpaceOp]) {
      const readAtTheStart = configOf([rename('a', 'b'), rename('c', 'd', { newIdTaken: true })]).pendingSpaceOp;
      const cfg = configOf([]);
      write(cfg, readAtTheStart);
      assert.deepEqual(standingSpaceOps(cfg).map(nameOf), ['a>b'], 'the entry removed under "behind" is back');
    }
  });

  it('a writer finds its own entry behind another one: it is kept, held and cleared there', () => {
    const entries = () => configOf([rename('c', 'd'), rename('a', 'b')]);
    const kept = entries();
    keepMovedRename(kept, rename('a', 'b'));
    assert.deepEqual(row(kept), ['c>d', 'a>b'], 'the failed rename has two entries, or none');
    const cleared = entries();
    clearSpaceOp(cleared, rename('a', 'b'));
    assert.deepEqual(row(cleared), ['c>d'], 'the end of an operation left its entry, or took another\'s');
  });

  it('an operation that can go on never stands behind a held rename', () => {
    const marked = configOf([rename('a', 'b', { newIdTaken: true }), rename('c', 'd', { newIdTaken: true })]);
    markSpaceOp(marked, removal('e'));
    assert.deepEqual(row(marked), ['-e', 'a>b held', 'c>d held']);
    const held = configOf([rename('a', 'b'), removal('c')]);
    holdRename(held, rename('a', 'b'), false);
    assert.deepEqual(row(held), ['-c', 'a>b held'], 'the delete behind the rename now held is never resumed');
  });

  it('the resume takes the rename of a space before its deletion, any other operation in its order, and a held rename last', () => {
    const next = (...ops) => { const op = nextSpaceOp(configOf(ops)); return op && nameOf(op); };
    assert.equal(next(removal('a'), rename('c', 'd'), rename('a', 'b')), 'a>b', 'the deletion and the rename of one space wait for each other for ever');
    assert.equal(next(removal('a'), rename('c', 'd')), '-a', 'a deletion waits for the rename of another space');
    assert.equal(next(removal('a'), rename('a', 'b', { newIdTaken: true })), '-a');
    assert.equal(next(rename('a', 'b', { newIdTaken: true }), removal('c')), '-c', 'an operation behind a held rename is never resumed');
    assert.equal(next(rename('a', 'b', { newIdTaken: true })), 'a>b');
    assert.equal(next(), undefined);
  });

  it('the end of an operation removes every entry of it, and no other', () => {
    const cfg = configOf([rename('a', 'b'), removal('c'), rename('a', 'b', { mayHaveMoved: true })]);
    clearSpaceOp(cfg, rename('a', 'b'));
    assert.deepEqual(row(cfg), ['-c']);
    clearSpaceOp(cfg, removal('c'));
    assert.equal('pendingSpaceOp' in cfg, false, 'the last operation is over and an empty marker stays in the file');
  });

  it('an entry that names no operation is dropped wherever it stands, and the others stay', () => {
    const cfg = configOf([removal('c'), { type: 'rename', spaceId: 'a', startedAt: AT }, rename('e', 'f', { newIdTaken: true })]);
    dropUnworkableSpaceOp(cfg);
    assert.deepEqual(row(cfg), ['-c', 'e>f held']);
  });

  it('a failed rename that somebody else finished meanwhile gets no marker', () => {
    const finished = configOf([], ['b', 'c']);
    assert.equal(keepMovedRename(finished, rename('a', 'b')), false, 'the caller is told that a marker stands, and tells the admin to repeat a rename that is over');
    assert.deepEqual(row(finished), [], 'the space that has the new id is closed by a rename that is over');
    // The control: with the old space still configured the same call keeps it.
    const open = configOf([], ['a', 'c']);
    assert.equal(keepMovedRename(open, rename('a', 'b')), true);
    assert.deepEqual(row(open), ['a>b']);
  });

  it('over random orders of marks, holds, keeps, ends and hand edits, the entries are the ones a plain list keeps', () => {
    const OPS = [rename('a', 'b'), rename('c', 'd'), removal('e'), rename('g', 'h')];
    const SEEDS = 400;
    let heldAndOpen = 0, stale = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      let state = seed;
      const pick = (n) => { state = (state * 48271) % 2147483647; return state % n; };
      const cfg = configOf([]);
      /** The model: operation name to whether it is held. */
      const model = new Map();
      const readBefore = new Map();
      const steps = [];
      for (let i = 0; i < 12; i++) {
        const op = OPS[pick(OPS.length)];
        const name = nameOf(op);
        // A writer works with the marker as it read it, however long ago.
        const mine = readBefore.get(name) ?? op;
        if (mine.behind) stale++;
        const step = ['mark', 'hold', 'keep', 'clear', 'read', 'hand'][pick(6)];
        steps.push(`${step} ${name}`);
        if (step === 'mark' && !model.has(name)) { markSpaceOp(cfg, { ...op }); model.set(name, false); }
        if (step === 'hold' && op.type === 'rename') { holdRename(cfg, mine, true); model.set(name, true); }
        if (step === 'keep' && op.type === 'rename') { keepMovedRename(cfg, mine); model.set(name, model.get(name) ?? !!mine.newIdTaken); }
        if (step === 'clear') { clearSpaceOp(cfg, mine); model.delete(name); }
        if (step === 'read') { const own = standingSpaceOps(cfg).find(o => nameOf(o) === name); if (own) readBefore.set(name, structuredClone(own)); }
        if (step === 'hand') {
          const left = standingSpaceOps(cfg).filter(o => nameOf(o) !== name).map(({ behind: _behind, ...own }) => own);
          delete cfg.pendingSpaceOp;
          Object.assign(cfg, configOf(left));
          model.delete(name);
        }
        const names = row(cfg);
        const told = `seed ${seed}, after ${steps.join(', ')}`;
        assert.deepEqual([...names].sort(), [...model].map(([n, held]) => n + (held ? ' held' : '')).sort(), told);
        const firstHeld = names.findIndex(n => n.endsWith(' held'));
        if (firstHeld >= 0) {
          assert.ok(names.slice(firstHeld).every(n => n.endsWith(' held')), `${told}: an operation that can go on stands behind a held one: ${names.join(' | ')}`);
          if (firstHeld > 0) heldAndOpen++;
        }
      }
    }
    assert.ok(heldAndOpen > SEEDS, `only ${heldAndOpen} states held both a held rename and one that can go on: the order was hardly tested`);
    assert.ok(stale > SEEDS / 4, `only ${stale} writes used a marker read with others behind it`);
  });
});
