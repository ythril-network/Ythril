/**
 * No shipped copy of a package that handles requests is below the version that closes its published holes (Q-1224).
 *
 * ## What it prevents
 *
 * The server's own `package.json` names a range, and other packages bring ranges of their own, so a later change of the lock file can
 * bring an older copy back without a word. The rule is over the lock file, for every copy at any depth that an image holds. A copy that
 * only our own tools use is left out.
 *
 * Run: node --test testing/standalone/no-copy-of-a-raised-request-package-is-below-its-fixed-version.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isBelow, lockCopies } from './_lock-copies.mjs';

const FIXED = [
  { name: 'body-parser', from: '2.4.0' },
  { name: 'compression', from: '1.8.2' },
  { name: 'proxy-addr', from: '2.0.8' },
  { name: 'cross-spawn', from: '7.1.2' },
  { name: 'zod', from: '4.6.6' },
];

describe('every shipped copy of a raised request package is one without its published holes', () => {
  const shipped = lockCopies().filter((c) => !c.dev);
  for (const { name, from } of FIXED) {
    it(`${name}: ${from} or later`, () => {
      const found = shipped.filter((c) => c.name === name);
      assert.ok(found.length > 0, 'no shipped copy found: the package is gone, and its line here with it');
      assert.deepEqual(found.filter((c) => isBelow(c.version, from)).map((c) => `${c.path} ${c.version}`), []);
    });
  }
});
