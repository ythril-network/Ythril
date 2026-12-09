/**
 * The tests of a space leaving a network wait for the work the leave started, through the background-work module, and never poll for what it
 * leaves behind (Q-1096 S6, bundle-446).
 *
 * ## The failure that bought it
 *
 * A space that leaves a network rebuilds its effective schema behind the leave (`removeSpaceFromNetwork`), and that rebuild can start a
 * unit-stamp run in turn. Its tests polled the run document on a timer (`waitForValue`), or read a promise map kept for the leave alone
 * (`rebuiltAfterLeaving`), which answered only for the rebuild and never for the run it started. The server now holds the rebuild as
 * background work of the space (`schema-recompute`), and what it starts in turn under the same space, so a leave test waits for the space's
 * work (`backgroundSettled`) and then reads what it left, once.
 *
 * ## What it holds
 *
 * For each file below, every test whose name speaks of leaving:
 * - calls `backgroundSettled` in its own body;
 * - calls no `waitFor`, `waitForValue`, `waitForReading`, `holdsWithin` or `rebuiltAfterLeaving`, in its body or in a function of the same
 *   file that its body calls (a helper such as `runOf` that polls is the same poll).
 * Each file must still hold a leaving case, so a renamed or deleted case fails here rather than passing over nothing.
 *
 * ## Seen red
 *
 * Against 24bd5df37, before the leave tests were converted: the unit-stamp case called `runOf`, which polls with `waitForValue`, and the RDF
 * switch case awaited `rebuiltAfterLeaving`; neither called `backgroundSettled`.
 *
 * Run: node --test testing/standalone/the-network-leave-test-waits-on-the-background-work.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ts, parseSource, walkEveryNode } from '../_shared/syntax-tree.mjs';
import { testBodies, calleeName } from './_test-bodies.mjs';

/** The test files that hold the cases of a space leaving a network. */
const LEAVE_FILES = Object.freeze([
  'a-layer-pull-and-leaving-a-network-that-change-a-usual-unit-start-the-unit-stamp-run-db.test.js',
  'a-network-switch-of-rdf-is-said-once-wherever-it-lands-db.test.js',
]);

/** A test about leaving a network names it so. */
const LEAVING = /\blea(ve|ving|ves)\b|\bleft\b/i;

/** The waits that poll, and the leave's own promise map that the module replaced. */
const POLLS = Object.freeze(['waitFor', 'waitForValue', 'waitForReading', 'holdsWithin', 'rebuiltAfterLeaving']);

/** The functions declared in the file by name (`function f`, `const f = () =>`), so a call from a test body can be followed one level. */
function localFunctions(sf) {
  const out = new Map();
  walkEveryNode(sf, (n) => {
    if (ts.isFunctionDeclaration(n) && n.name && n.body) out.set(n.name.text, n);
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer
      && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) out.set(n.name.text, n.initializer);
  });
  return out;
}

/** The names of the calls under `node`. */
function callsUnder(node) {
  const names = [];
  walkEveryNode(node, (n) => { if (ts.isCallExpression(n)) names.push(calleeName(n)); });
  return names;
}

/** What is wrong with the leaving cases of one file: a list of findings, empty when every case waits on the background work. */
export function judgeLeaveCases(file, text) {
  const sf = parseSource(file, text);
  const locals = localFunctions(sf);
  const cases = testBodies(sf).filter(b => LEAVING.test(b.name));
  if (cases.length === 0) return [`${file}: no test names leaving a network; the leave cases moved or were renamed`];
  const bad = [];
  for (const { name, fn } of cases) {
    const own = callsUnder(fn.body);
    if (!own.includes('backgroundSettled')) bad.push(`${file} '${name}': does not wait through backgroundSettled`);
    const reached = [...own, ...own.filter(c => locals.has(c)).flatMap(c => callsUnder(locals.get(c).body))];
    for (const poll of POLLS) if (reached.includes(poll)) bad.push(`${file} '${name}': calls ${poll}`);
  }
  return bad;
}

describe('the network-leave tests wait on the background work', () => {
  for (const file of LEAVE_FILES) {
    it(file, () => {
      const text = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
      assert.deepEqual(judgeLeaveCases(file, text), []);
    });
  }

  it('planted: a leave case that polls through a local helper, or names no backgroundSettled, is refused', () => {
    const planted = [
      "const runOf = (s) => waitForValue(() => s, 10, 1);",
      "it('a space leaving the network starts a run', async () => { await runOf('x'); });",
      "it('leaving: rebuilt', async () => { await backgroundSettled({ space: 'y' }, { what: 'w' }); await rebuiltAfterLeaving('y'); });",
      "it('leaving: waits', async () => { await backgroundSettled({ space: 'z' }, { what: 'w' }); });",
    ].join('\n');
    assert.deepEqual(judgeLeaveCases('planted.test.js', planted), [
      "planted.test.js 'a space leaving the network starts a run': does not wait through backgroundSettled",
      "planted.test.js 'a space leaving the network starts a run': calls waitForValue",
      "planted.test.js 'leaving: rebuilt': calls rebuiltAfterLeaving",
    ]);
    assert.deepEqual(judgeLeaveCases('none.test.js', "it('joins', () => {});"), ['none.test.js: no test names leaving a network; the leave cases moved or were renamed']);
  });
});
