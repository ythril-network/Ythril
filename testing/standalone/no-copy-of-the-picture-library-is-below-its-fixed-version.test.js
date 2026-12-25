/**
 * No copy of the picture library `sharp` below the version that closes its published holes is in the lock file (Q-1238).
 *
 * ## What it prevents
 *
 * Face recognition gives sharp every uploaded picture as it is, and sharp brings the libraries that read the picture formats.
 * Advisories GHSA-f88m-g3jw-g9cj, GHSA-rgj7-g3m4-5g8c and GHSA-wq5f-xc86-pv6w are closed in 0.35.5. Another package may ask
 * for an older range (`@huggingface/transformers` does), and npm then installs a second, old copy beside the raised one, which
 * nothing here would report: the server's own `package.json` names the new version all the same.
 *
 * So the rule is over the lock file, for every copy at any depth, and for the packages that carry the format libraries.
 *
 * Run: node --test testing/standalone/no-copy-of-the-picture-library-is-below-its-fixed-version.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isBelow, lockCopies } from './_lock-copies.mjs';

/** The first version of each package without the three holes: sharp, its platform builds, and the format libraries they load. */
const FIXED = [
  { which: 'sharp and its platform builds', name: /^(sharp|@img\/sharp-(?!libvips-).+)$/, from: '0.35.5' },
  { which: 'the format libraries (libvips builds)', name: /^@img\/sharp-libvips-.+$/, from: '1.3.4' },
];

describe('every copy of the picture library in the lock file is one without the published holes', () => {
  const copies = lockCopies();

  for (const { which, name, from } of FIXED) {
    it(`${which}: ${from} or later`, () => {
      const found = copies.filter((c) => name.test(c.name));
      assert.ok(found.length > 0, 'no copy found: the lock file has another shape, or the library is gone and this test with it');
      assert.deepEqual(found.filter((c) => isBelow(c.version, from)).map((c) => `${c.path} ${c.version}`), []);
    });
  }

  it('the image holds one copy of sharp, so no other range brings a second one', () => {
    assert.deepEqual(copies.filter((c) => c.name === 'sharp').map((c) => c.path), ['node_modules/sharp']);
  });
});
