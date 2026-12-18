/**
 * Every runner of `-db` files gives them the environment a `-db` file runs in: `DB_FILE_ENV` (`testing/_shared/db-file-env.mjs`).
 *
 * ## What it prevents
 *
 * Q-961 R5 made every `-db` spec run in strict write-request mode (`YTHRIL_WRITE_REQUEST_STRICT=1`), and set it in one runner, the
 * `-db` shards of `testing/_init/run-standalone.mjs`. The preflight's stage for the database files a branch reaches
 * (`scripts/preflight.mjs`) is a second runner of the same files and did not set it, so
 * `a-pulled-page-an-import-page-and-a-drained-stray-page-are-write-requests-with-rdf-on-db.test.js` failed there on its own
 * assertion ("the -db runner sets strict write-request mode", `undefined !== '1'`) and passed in the Full run. The variable now lives
 * in one module, and this gate holds each runner to it: a third runner of `-db` files is added to the list below, and a runner that
 * writes the variable itself instead of taking the module's object fails here.
 *
 * ## The rule
 *
 * Over the tracked text of each runner in `RUNNERS`, with comments blanked: it names `DB_FILE_ENV`, and it does not name
 * `YTHRIL_WRITE_REQUEST_STRICT` (the module is the one place that does). The module sets that variable to `'1'`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { blankComments } from './_strip-comments.mjs';

const ROOT = new URL('../../', import.meta.url);
const MODULE = 'testing/_shared/db-file-env.mjs';
/** The files that start `-db` test files: the CI and runner shards, and the preflight's reached-database stage. */
const RUNNERS = ['testing/_init/run-standalone.mjs', 'scripts/preflight.mjs'];

const code = (path) => blankComments(readFileSync(new URL(path, ROOT), 'utf8'));

describe('every runner of database files gives them the strict write-request environment', () => {
  it('the shared module sets YTHRIL_WRITE_REQUEST_STRICT to 1', () => {
    assert.match(code(MODULE), /YTHRIL_WRITE_REQUEST_STRICT\s*:\s*'1'/, `${MODULE} must set YTHRIL_WRITE_REQUEST_STRICT: '1'`);
  });

  for (const runner of RUNNERS) {
    it(`${runner} spreads DB_FILE_ENV into its database files' environment and writes no variable of its own`, () => {
      const text = code(runner);
      assert.match(text, /\.\.\.DB_FILE_ENV\b/, `${runner} starts -db files without DB_FILE_ENV: a spec that asserts strict write-request mode fails there and passes in the Full run`);
      assert.doesNotMatch(text, /YTHRIL_WRITE_REQUEST_STRICT/, `${runner} names YTHRIL_WRITE_REQUEST_STRICT itself: take it from DB_FILE_ENV`);
    });
  }
});
