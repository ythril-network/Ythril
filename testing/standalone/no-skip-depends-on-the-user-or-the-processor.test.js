/**
 * No test is skipped because of the user or the processor it runs on (`Q-1183`).
 *
 * ## What it prevents
 *
 * The local check runs the pure tests as root, GitHub runs them as another user. A case that was skipped unless it ran as root or as uid 1000 was
 * green in the whole local check and skipped on GitHub, where an unexpected skip fails the run. Tell the code under test which user it deals with
 * (`testing/_init/reset-test-configs.mjs` takes `--instance-uid`), and the case runs for everybody.
 *
 * The rule and its limits stand in `testing/_shared/skip-conditions.mjs`. Which skips may stand on GitHub at all is another question, answered by
 * `a-skip-that-expects-ci-lives-in-a-listed-file.test.js`.
 *
 * Run: node --test testing/standalone/no-skip-depends-on-the-user-or-the-processor.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hostBoundSkips } from '../_shared/skip-conditions.mjs';
import { readTrackedSources, TEST_FILE_SUFFIXES, TRACKED_TEST_FLOOR } from './_sources.mjs';

const REFUSED = [
  ['the option itself', "it('x', { skip: process.getuid() !== 0 }, f);"],
  ['a constant of the file, two steps away', "const mine = [0, 1000].includes(process.getuid());\nconst why = mine ? false : 'another user';\nit('x', { skip: why }, f);"],
  ['a shorthand option', "const skip = os.userInfo().uid === 0 ? 'root' : false;\ndescribe('x', { skip }, f);"],
  ['a function of the file', "const old = () => process.arch === 'x64';\nit('x', { skip: old() }, f);"],
  ['a skip inside the case', "it('x', (t) => { if (process.getuid() === 0) { t.skip('root'); return; } });"],
];
const ALLOWED = [
  ['the platform', "it('x', { skip: process.platform === 'win32' }, f);"],
  ['a comment', "// skip: process.getuid()\nit('x', f);"],
  ['a case that names its own user', "it('x', () => { run([`--instance-uid=${process.getuid()}`]); });"],
  ['a shared skip reason', "const skip = await mongoSkipReason();\ndescribe('x', { skip }, f);"],
  ['a skip of another object', "for (const p of all) if (p.uid === process.getuid()) use(p);\ncursor.skip(5);"],
];

describe('no skip depends on the user or the processor', () => {
  for (const [name, code] of REFUSED) {
    it(`refused: ${name}`, () => assert.equal(hostBoundSkips(code, 'x.test.js').length, 1, code));
  }
  for (const [name, code] of ALLOWED) {
    it(`allowed: ${name}`, () => assert.deepEqual(hostBoundSkips(code, 'x.test.js'), [], code));
  }

  it('no tracked test file holds one', () => {
    const tests = readTrackedSources(['testing'], { ext: [...TEST_FILE_SUFFIXES], floor: TRACKED_TEST_FLOOR });
    const found = tests.flatMap(s => hostBoundSkips(s.text, s.file).map(h => `${s.file}:${h.line} reads ${h.reads}`));
    assert.deepEqual(found, [], 'a skip that depends on the user or the processor runs in the local check and is skipped on GitHub: '
      + 'tell the code under test which user it deals with, and let the case run for everybody');
  });
});
