/**
 * A test that freezes a store closes its clients through the harness's bounded close, and no test asks the driver for a forced one.
 *
 * ## What it prevents
 *
 * A store that froze during a login leaves a client whose close waits for ever (`closeWithinBound`, `_mongo-harness.mjs`), and then the test
 * file runs until the runner ends it. `client.close(true)` reads as the way out and is none: the driver ignores the argument.
 *
 * ## The rule
 *
 * - No file under `testing/` calls `close(true)`.
 * - A file that starts a freezable relay closes a client of its own by `closeWithinBound`, and the server's by `closeServerMongo` or
 *   `closeTestMongo`. The files are found by the call that starts the relay, so a new one is read without a change here.
 *
 * Run: node --test testing/standalone/a-client-of-a-frozen-store-is-closed-in-a-bound.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

const SELF = 'testing/standalone/a-client-of-a-frozen-store-is-closed-in-a-bound.test.js';
/** Test files and helpers of `testing/` (well over a thousand), and the files that freeze a store: fewer means that the search is broken. */
const FILES_FLOOR = 1_000;
const FREEZING_FLOOR = 6;

const freezesAStore = (code) => /\bstartFreezableRelay\s*\(/.test(code);

/** The closes of `code` that no bound holds, each as it is written. */
function unboundedCloses(code) {
  const found = [...code.matchAll(/\bclose\(\s*true\s*\)/g)].map((m) => m[0]);
  if (!freezesAStore(code)) return found;
  const clients = new Set([...code.matchAll(/\b(\w+)\s*=\s*new MongoClient\(/g)].map((m) => m[1]));
  for (const [text, name] of code.matchAll(/\b(\w+)\??\.close\(\s*\)/g)) if (clients.has(name)) found.push(text);
  for (const [text] of code.matchAll(/\b\w+\??\.closeMongo\(\s*\)/g)) found.push(text);
  return found;
}

const sources = readTrackedSources(['testing'], { ext: ['.js', '.mjs'], floor: FILES_FLOOR, untracked: true, exclude: [SELF] })
  .map(({ file, text }) => ({ file, code: stripComments(text) }));

describe('a client of a frozen store is closed in a bound', () => {
  it('no test closes such a client without one', () => {
    const freezing = sources.filter(({ code }) => freezesAStore(code));
    assert.ok(freezing.length >= FREEZING_FLOOR, `only ${freezing.length} files start a freezable relay: ${freezing.map((s) => s.file).join(', ')}`);

    const found = sources.flatMap(({ file, code }) => unboundedCloses(code).map((text) => `${file}: ${text}`));
    assert.deepEqual(found, [], 'use closeWithinBound(client), or closeServerMongo(mongo), of _mongo-harness.mjs');
  });

  it('control: each unbounded close, put back into a file that freezes a store, is found', () => {
    const bounded = sources.filter(({ code }) => freezesAStore(code) && /\bcloseWithinBound\(client\)/.test(code));
    assert.ok(bounded.length >= 1, 'no file that freezes a store closes a client of its own, so nothing can be put back');
    for (const { file, code } of bounded) {
      for (const close of ['client.close(true)', 'client.close()', 'client?.close()', 'mongo.closeMongo()']) {
        const planted = code.replace(/\bcloseWithinBound\(client\)/, () => close);
        assert.equal(unboundedCloses(planted).length, 1, `${close} in ${file} is not found`);
      }
    }
  });
});
