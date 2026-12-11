/**
 * An input only a build makes is skipped by a static run on CI and refused by every other run on CI.
 *
 * ## The failure this prevents
 *
 * The runner container sets `CI`, and `npm run preflight:static` makes no client build. The case of `no-external-assets` that reads
 * the built `client/dist/browser/index.html` therefore failed the static run on an input the run never makes (`absentInputReason`
 * threw, as it must for a missing input on CI), so the static preflight exited 1 in the container with nothing wrong. A static run
 * says so to its test processes (`STATIC_RUN_ENV`, set by `scripts/preflight.mjs`), and an input marked `madeByBuild` is skipped
 * there. The mark is the narrow part: a database, a token file or an embedder that is absent in a static run on CI still fails it,
 * and a full run, which does build, fails on a missing build.
 *
 * Run: node --test testing/standalone/an-input-only-a-build-makes-is-skipped-by-a-static-run-and-failed-by-a-full-one.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './_sources.mjs';
import { absentInputReason, requireInput, STATIC_RUN_ENV } from '../_shared/absent-input.mjs';

const WHY = 'there is no built client/dist/browser/index.html to read';
const CI_STATIC = { CI: 'true', [STATIC_RUN_ENV]: '1' };
const CI_FULL = { CI: 'true' };

describe('absentInputReason', () => {
  it('skips an input only a build makes in a static run on CI, saying why', () => {
    const reason = absentInputReason(WHY, '', { madeByBuild: true, env: CI_STATIC });
    assert.match(reason, /no built client/);
    assert.match(reason, /static preflight makes no build/);
  });

  it('still throws for that input in a full run on CI', () => {
    assert.throws(() => absentInputReason(WHY, '', { madeByBuild: true, env: CI_FULL }), /CI is set, so this is a failure rather than a skip/);
  });

  it('still throws in a static run on CI for an input a build does not make (a database, a token, an embedder)', () => {
    assert.throws(() => absentInputReason('the database is not answering', '', { env: CI_STATIC }), /CI is set/);
  });

  it('skips off CI whatever the run is', () => {
    assert.match(absentInputReason(WHY, '', { madeByBuild: true, env: {} }), /no built client/);
    assert.equal(absentInputReason('no sidecar', '', { env: { [STATIC_RUN_ENV]: '1' } }), 'no sidecar');
  });

  it('reads only the value 1 as a static run', () => {
    assert.throws(() => absentInputReason(WHY, '', { madeByBuild: true, env: { CI: 'true', [STATIC_RUN_ENV]: '0' } }), /CI is set/);
  });
});

describe('requireInput', () => {
  const skipping = () => { const t = { skipped: undefined, skip(why) { this.skipped = why; } }; return t; };

  it('skips and returns false for an input only a build makes in a static run on CI', () => {
    const t = skipping();
    assert.equal(requireInput(t, false, WHY, '', { madeByBuild: true, env: CI_STATIC }), false);
    assert.match(t.skipped, /static preflight makes no build/);
  });

  it('throws for it in a full run on CI, and proceeds when the input is there', () => {
    assert.throws(() => requireInput(skipping(), false, WHY, '', { madeByBuild: true, env: CI_FULL }), /CI is set/);
    assert.equal(requireInput(skipping(), true, WHY, '', { madeByBuild: true, env: CI_FULL }), true);
  });
});

describe('the callers', () => {
  const read = (path) => readFileSync(join(REPO_ROOT, path), 'utf8');

  it('the preflight tells its test processes whether it is static, and a full one clears a value it inherited', () => {
    const text = read('scripts/preflight.mjs');
    assert.match(text, /if \(STATIC\) process\.env\[STATIC_RUN_ENV\] = '1';\s*\n\s*else delete process\.env\[STATIC_RUN_ENV\];/);
  });

  it('the case that reads the built index.html marks it as an input only a build makes', () => {
    const text = read('testing/standalone/no-external-assets.test.js');
    assert.match(text, /there is no built \$\{dist\} to read[\s\S]*?\{ madeByBuild: true \}/);
  });
});
