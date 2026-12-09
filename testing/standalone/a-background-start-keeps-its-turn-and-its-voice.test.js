/**
 * Four background starts of bundle-446 keep the order and the voice the work needs (Q-1096, final review).
 *
 * ## What each pin holds, read from the source
 *
 * 1. **A promise is registered once** (`spaces/search-index-presence.ts`): the reconcile a record write asks for was tracked by `schedule()` and
 *    wrapped again by `onRecordWrite`, so the shutdown's warning counted one job as two and the space key was parsed twice. The write path holds
 *    the chain through the module once, and the key of a collection is one function.
 * 2. **A deferred confirmation is held under its space** (`spaces/index-confirmation.ts`): the re-run after database search came back called
 *    `confirmSpaceIndexesInBackground` directly, so a wait for `{ space, kind: 'index-confirm' }` returned at once. It goes through
 *    `confirmIndexesBehind`, which holds it per space.
 * 3. **A failing mark of a converted round is said** (`sync/governance.ts`): the run start of a passed round is tracked, and the module marks the
 *    tracked promise handled, so a `markRoundConverted` that threw (`saveConfig` failing) for a round a sync pass concluded logged nothing. The
 *    mark has its own `try` whose `catch` logs, and wakes the watcher that starts the round again.
 * 4. **A settled round's acts are held before their turn** (`spaces/apply-wipe-round.ts`): the acts start after a `setImmediate`, and the module
 *    saw them only then, so a wait made right after the round settled answered before the work existed.
 *
 * ## Seen red
 *
 * On 62b443675 each case fails naming its file: two registrations and two key parses (1), the direct call (2), no `try` around the mark (3), no
 * held start of the acts (4).
 *
 * Run: node --test testing/standalone/a-background-start-keeps-its-turn-and-its-voice.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ts, parseSource, walkEveryNode } from '../_shared/syntax-tree.mjs';

const SRC = (rel) => fileURLToPath(new URL(`../../server/src/${rel}`, import.meta.url));
const read = (rel) => readFileSync(SRC(rel), 'utf8');

/** Every call in `rel` whose callee reads `name` (a plain name, or the last name of a property access), with its node. */
function callsOf(rel, name) {
  const sf = parseSource(rel, read(rel));
  const out = [];
  walkEveryNode(sf, (n) => {
    if (!ts.isCallExpression(n)) return;
    const c = n.expression;
    const callee = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : null;
    if (callee === name) out.push({ n, sf });
  });
  return out;
}

describe('a background start keeps its turn and its voice', () => {
  it('1. the presence chain is registered once per write, and a collection\'s space key is one function', () => {
    const file = 'spaces/search-index-presence.ts';
    const registrations = ['startInBackground', 'trackInBackground', 'holdInBackground'].map(name => [name, callsOf(file, name).length]);
    assert.deepEqual(registrations, [['startInBackground', 0], ['trackInBackground', 1], ['holdInBackground', 1]],
      `${file} registers one promise twice (tracked, then started over the same chain): ${JSON.stringify(registrations)}`);
    const parses = (read(file).match(/parseIndexedCollection\(name\)\?\.spaceId/g) ?? []).length;
    assert.equal(parses, 1, `${file} reads the space of a collection name in ${parses} places`);
  });

  it('2. the deferred confirmation of a space goes through confirmIndexesBehind, which holds it under the space', () => {
    const file = 'spaces/index-confirmation.ts';
    const sf = parseSource(file, read(file));
    const waiter = callsOf(file, 'afterSearchUp').find(({ n }) => n.arguments[1] && (ts.isArrowFunction(n.arguments[1]) || ts.isFunctionExpression(n.arguments[1])));
    assert.ok(waiter, `${file} has no afterSearchUp waiter with a body`);
    const inside = [];
    walkEveryNode(waiter.n.arguments[1], (m) => { if (ts.isCallExpression(m) && ts.isIdentifier(m.expression)) inside.push(m.expression.text); });
    assert.ok(inside.includes('confirmIndexesBehind'), `the deferred re-run does not call confirmIndexesBehind (calls: ${inside.join(', ')})`);
    assert.ok(!inside.includes('confirmSpaceIndexesInBackground'), 'the deferred re-run calls confirmSpaceIndexesInBackground directly: held with no space, a wait for the space returns at once');
    assert.ok(sf);
  });

  it('3. the mark of a converted round has its own try, whose catch logs', () => {
    const file = 'sync/governance.ts';
    const marks = callsOf(file, 'markRoundConverted').filter(({ n }) => n.arguments.length === 2);
    assert.ok(marks.length >= 1, `${file} no longer calls markRoundConverted(netId, roundId)`);
    for (const { n, sf } of marks) {
      let p = n.parent;
      let guarded = null;
      while (p && !ts.isFunctionLike(p) && !guarded) { if (ts.isTryStatement(p) && p.tryBlock.pos <= n.pos && n.end <= p.tryBlock.end) guarded = p; p = p.parent; }
      assert.ok(guarded?.catchClause, `the mark of a converted round at line ${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} has no try/catch: a saveConfig that throws is logged by nobody`);
      let logs = false;
      walkEveryNode(guarded.catchClause, (m) => {
        if (ts.isCallExpression(m) && ts.isPropertyAccessExpression(m.expression) && m.expression.expression.getText(sf) === 'log') logs = true;
      });
      assert.ok(logs, 'the catch around the mark of a converted round does not log');
    }
  });

  it('4. the acts of a settled round are held before their turn of the loop', () => {
    const file = 'spaces/apply-wipe-round.ts';
    const held = callsOf(file, 'holdInBackground').filter(({ n }) => n.arguments[0]?.getText().includes('space-act'));
    // Two holds: the acts, and each space addition the round applies (F16), which runs in a `setImmediate` of its own.
    assert.equal(held.length, 2, `${file} holds the acts and the additions of a settled round ${held.length} time(s) before their setImmediate`);
    for (const { n } of held) {
      for (let p = n.parent; p; p = p.parent) {
        assert.ok(!(ts.isCallExpression(p) && ts.isIdentifier(p.expression) && p.expression.text === 'setImmediate'), 'the work is held only inside the turn it waits for');
      }
    }
  });
});
