/**
 * The previous release a version-skew sync test runs against is picked from the tags by one rule, never by a literal (Q-1003, design
 * revision Q7, delta test 8).
 *
 * ## The rule
 *
 * The line is the major.minor of the newest stable `vX.Y.Z` tag that is an ancestor of HEAD and not at HEAD. The previous release is the
 * newest stable tag overall below `vX.(Y+1).0`, not at HEAD. So on main, which merged an older patch of the line while the release branch
 * tagged newer ones, the newest patch of the line is picked; at a tag, the release before it; on a release branch, the patch before
 * the one it stands on, never a newer line's tag. `YTHRIL_PREVIOUS_IMAGE` overrides the pick (CI pins a digest there). No tag to pick
 * from fails on CI and is a skip elsewhere.
 *
 * ## What would turn it red
 *
 * - a pick by the newest tag below the build's package version (main at 6.5.6 would run 6.5.5, not the published 6.5.7);
 * - a pick by the newest ancestor tag alone (the same miss);
 * - a pick that crosses into a newer line, or takes a pre-release or the tag HEAD stands on;
 * - an override that is not honoured, or a missing tag set that reads as a pass on CI.
 *
 * Run: node --test testing/standalone/the-previous-release-image-is-picked-from-the-tags.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CI_ENV_NAMES } from '../_shared/running-under-ci.mjs';
import { pickPreviousRelease, previousReleaseImage, PREVIOUS_IMAGE_ENV, PREVIOUS_IMAGE_REPO } from '../sync/_previous-release-image.mjs';

const patches = (line, n) => Array.from({ length: n + 1 }, (_, i) => `v${line}.${i}`);
const LINE_64 = ['v6.4.0'];
const LINE_65 = patches('6.5', 7);

/** The three tag sets of the probe (`probes/q7-previous-tag.mjs`), each as git lists them where the rule runs. */
const FIXTURES = [
  {
    where: 'main, which merged 6.5.5 while the release branch tagged 6.5.6 and 6.5.7',
    lists: { tags: [...LINE_64, ...LINE_65], merged: [...LINE_64, ...patches('6.5', 5)], atHead: [] },
    picks: 'v6.5.7',
  },
  {
    where: 'the v6.5.0 tag',
    lists: { tags: [...LINE_64, ...LINE_65, 'v6.6.0'], merged: [...LINE_64, 'v6.5.0'], atHead: ['v6.5.0'] },
    picks: 'v6.4.0',
  },
  {
    where: 'a release branch at v6.5.7 while a newer line (6.6) is tagged',
    lists: { tags: [...LINE_64, ...LINE_65, 'v6.6.0-rc.1', 'v6.6.0', 'v6.6.1'], merged: [...LINE_64, ...LINE_65], atHead: ['v6.5.7'] },
    picks: 'v6.5.6',
  },
];

/** Run `fn` with the CI signal set to `ci`, and restore the environment whatever happens. */
function withCi(ci, fn) {
  const saved = Object.fromEntries(CI_ENV_NAMES.map((n) => [n, process.env[n]]));
  for (const n of CI_ENV_NAMES) process.env[n] = '';
  if (ci) process.env[CI_ENV_NAMES[0]] = 'true';
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

describe('the previous release image is picked from the tags', () => {
  for (const { where, lists, picks } of FIXTURES) {
    it(`on ${where}, the rule picks ${picks}`, () => {
      assert.equal(pickPreviousRelease(lists), picks);
      const r = previousReleaseImage({ env: {}, lists });
      assert.deepEqual(r, { tag: picks, image: `${PREVIOUS_IMAGE_REPO}:${picks.slice(1)}`, from: 'tags' });
    });
  }

  it('a pre-release is never the line nor the pick', () => {
    const lists = { tags: [...LINE_65, 'v6.6.0-rc.1'], merged: [...LINE_65, 'v6.6.0-rc.1'], atHead: ['v6.6.0-rc.1'] };
    assert.equal(pickPreviousRelease(lists), 'v6.5.7');
  });

  it(`${PREVIOUS_IMAGE_ENV} overrides the pick, tags or none`, () => {
    const pinned = `${PREVIOUS_IMAGE_REPO}@sha256:${'a'.repeat(64)}`;
    assert.deepEqual(previousReleaseImage({ env: { [PREVIOUS_IMAGE_ENV]: pinned }, lists: FIXTURES[0].lists }), { tag: null, image: pinned, from: 'override' });
    assert.deepEqual(previousReleaseImage({ env: { [PREVIOUS_IMAGE_ENV]: pinned }, lists: { tags: [], merged: [], atHead: [] } }).image, pinned);
  });

  it('no stable tag to pick from fails on CI and is a skip elsewhere', () => {
    const none = { tags: ['v6.6.0-rc.1'], merged: [], atHead: [] };
    assert.equal(pickPreviousRelease(none), null);
    assert.throws(() => withCi(true, () => previousReleaseImage({ env: {}, lists: none })), /CI is set.*fetch-depth: 0/s);
    const off = withCi(false, () => previousReleaseImage({ env: {}, lists: none }));
    assert.match(off.skip, /no stable release tag/);
    assert.equal(off.image, undefined);
  });
});
