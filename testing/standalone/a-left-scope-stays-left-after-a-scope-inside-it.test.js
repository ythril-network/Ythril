/**
 * Work that leaves its caller's scope stays outside it to its end, also after it opened and closed a scope of its own (bundle-491, Q-1192).
 *
 * ## The defect
 *
 * `outsideWriteBound` and `outsideRequest` called `AsyncLocalStorage.exit`. On Node 22, the version the server runs on, `exit` holds only
 * until the next `run` of the same storage: `run` puts back the value the async resource had before, and that is still the caller's. So
 * `outsideWriteBound(async () => { try { await withinWriteBound(work); } finally { await cleanup(); } })` ran `cleanup` in the caller's
 * scope. Where that scope's deadline was over, nothing in the cleanup was sent: the index follower did not give its lease back.
 *
 * ## The rule
 *
 *  1. After an inner scope ends, the code that left is still outside: no deadline, no request id.
 *  2. The caller's own scope is there again once the call returns.
 *  3. No module of the server calls `exit` on an `AsyncLocalStorage`: leaving is storing "none" (`run(undefined, fn)`).
 *
 * Rule 1 is red with `exit` on Node 22 only; newer versions keep the value left. Rule 3 holds on every version.
 *
 * Run: node --test testing/standalone/a-left-scope-stays-left-after-a-scope-inside-it.test.js   (requires a prior build of server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { boundTimeLeft, outsideWriteBound, withinWriteBound, withinWriteBoundOf } from '../../server/dist/db/write-bound.js';
import { currentRequestId, outsideRequest, runWithRequestId } from '../../server/dist/util/log.js';
import { SERVER_CODE_ROOTS, readTrackedSources } from './_sources.mjs';

/** Each way out of a scope: how a caller's scope is opened, left and opened again inside, and what is read of the scope one stands in. */
const WAYS_OUT = [
  { name: 'outsideWriteBound', enter: fn => withinWriteBoundOf(60_000, fn), leave: outsideWriteBound, inner: withinWriteBound, read: boundTimeLeft },
  { name: 'outsideRequest', enter: fn => runWithRequestId('caller', fn), leave: outsideRequest, inner: fn => runWithRequestId('inner', fn), read: currentRequestId },
];

describe('work that left its caller\'s scope stays outside it', () => {
  for (const { name, enter, leave, inner, read } of WAYS_OUT) {
    it(`${name}: outside before, after and at the end of a scope of its own`, async () => {
      await enter(async () => {
        assert.notEqual(read(), undefined, 'fixture: the caller stands in no scope, so there is nothing to leave');
        const seen = await leave(async () => {
          const at = { first: read() };
          try {
            await inner(async () => { await turn(); at.inside = read(); });
          } finally {
            at.after = read();
            await turn();
            at.end = read();
          }
          return at;
        });
        assert.notEqual(seen.inside, undefined, 'fixture: the inner scope was not open, so nothing was closed');
        assert.deepEqual({ first: seen.first, after: seen.after, end: seen.end }, { first: undefined, after: undefined, end: undefined },
          'the work was back in the scope it had left');
        assert.notEqual(read(), undefined, 'the caller lost its own scope');
      });
    });
  }

  it('no module of the server leaves a scope through `exit`', () => {
    const storages = [];
    const exits = [];
    for (const { file, text } of readTrackedSources(SERVER_CODE_ROOTS)) {
      for (const [, storage] of text.matchAll(/\b(\w+)\s*(?::[^=\n]+)?=\s*new AsyncLocalStorage\b/g)) {
        storages.push(`${file}: ${storage}`);
        if (new RegExp(`\\b${storage}\\s*\\??\\.\\s*exit\\s*\\(`).test(text)) exits.push(`${file}: ${storage}`);
      }
    }
    assert.ok(storages.some(s => s.endsWith('write-bound.ts: scopes')) && storages.some(s => s.endsWith('log.ts: requestContext')),
      `the search no longer finds the two storages work leaves: ${JSON.stringify(storages)}`);
    assert.deepEqual(exits, [], 'store "none" instead: `run(undefined, fn)` holds to the end of `fn` on every Node version');
  });
});
