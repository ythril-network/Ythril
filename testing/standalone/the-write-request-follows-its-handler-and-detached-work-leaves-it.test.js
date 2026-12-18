/**
 * The write request is the handler's, from the first byte to its answer, and detached work is no part of it (Q-961 S15 fix round 4, the third barrier review's
 * R1, R4 and the unproven items; `server/src/rdf/triple-index/write-request.ts`, `server/src/util/background-work.ts`, `server/src/sync/coalescing-runner.ts`).
 *
 * ## The rule (ticket Q-961)
 *
 * A write committed and not yet acknowledged is seen by an index answer whole or not at all, per write request. So a request lasts as long as the handler that
 * writes it, whatever its client does; and work the handler leaves running after its answer is a request of its own, never the answered one.
 *
 * ## The cases (each fails on 24bcc4347)
 *
 * 1. **A GET is a write request too**: a route that writes on a GET (a read that stores something) is held whole like any other (the review's unproven item).
 * 2. **R1: the client closes its connection and the handler goes on**: the handler is still inside its request after the close, and leaves it when it answers.
 * 3. **R4: background work started inside a request is outside it**: `startInBackground` and a coalescing runner's job (`schema-convert-run.ts`), whose work
 *    runs after the request ended.
 *
 * The cases drive the real middleware and the real runner over a plain HTTP server; no database is touched.
 *
 * Run: npm run build:server, then
 *      node --test testing/standalone/the-write-request-follows-its-handler-and-detached-work-leaves-it.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { elapse, raceDeadline } from '../_shared/sleep.mjs';

const requestModule = () => import('../../server/dist/rdf/triple-index/write-request.js');

/** A promise and its resolver. */
function gate() {
  let open;
  const shut = new Promise((resolve) => { open = resolve; });
  return { shut, open };
}

/** A server whose every request runs `handler` behind the write-request middleware. */
async function serve(handler) {
  const { writeRequestMiddleware } = await requestModule();
  const server = http.createServer((req, res) => writeRequestMiddleware(req, res, () => { handler(req, res).catch((err) => { res.statusCode = 500; res.end(String(err)); }); }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

describe('the write request follows its handler, and detached work leaves it', () => {
  it('(1) a GET handler is inside a write request', async () => {
    const { insideWriteRequest } = await requestModule();
    const app = await serve(async (_req, res) => { res.end(String(insideWriteRequest())); });
    try {
      const answer = await (await fetch(`${app.url}/`, { method: 'GET' })).text();
      assert.equal(answer, 'true', 'a GET handler runs outside any write request, so a write it makes is unmarked (or refused in strict mode)');
    } finally { await app.close(); }
  });

  it('(2) R1: a handler whose client closed the connection is inside its request until it answers', async () => {
    const { insideWriteRequest } = await requestModule();
    const started = gate();
    const closed = gate();
    const done = gate();
    const seen = [];
    const app = await serve(async (_req, res) => {
      res.once('close', closed.open);
      started.open();
      await closed.shut;
      await elapse(100, 'pacing: the handler goes on with its next write after its client left');
      seen.push(insideWriteRequest());
      res.end('late');
      seen.push(insideWriteRequest());
      done.open();
    });
    try {
      const client = new AbortController();
      const call = fetch(`${app.url}/entities`, { method: 'POST', signal: client.signal, body: 'x' }).then(() => 'answered', () => 'disconnected');
      await started.shut;
      client.abort();
      assert.equal(await call, 'disconnected', 'the client left');
      await raceDeadline(done.shut, 10_000, 'race timeout: the handler of the disconnected request ends', () => { throw new Error('the handler never ended'); });
      assert.deepEqual(seen, [true, false], 'inside the request after the client left and until the answer, outside it after the answer');
    } finally { await app.close(); }
  });

  it('(3) R4: work a handler starts in the background, and a coalescing runner\'s job, run outside the request', async () => {
    const { withWriteRequest, insideWriteRequest } = await requestModule();
    const { startInBackground, untilBackgroundSettled } = await import('../../server/dist/util/background-work.js');
    const { createCoalescingRunner } = await import('../../server/dist/sync/coalescing-runner.js');
    const runner = createCoalescingRunner({ kind: 'schema-convert' });
    const seen = { request: null, background: null, runner: null };
    await withWriteRequest(async () => {
      seen.request = insideWriteRequest();
      startInBackground('write-observer', 'q961-r4-pure', async () => { seen.background = insideWriteRequest(); });
      void runner.run('q961-r4-pure', async () => { seen.runner = insideWriteRequest(); });
      await untilBackgroundSettled({ key: 'q961-r4-pure' }, 10_000);
    });
    assert.deepEqual(seen, { request: true, background: false, runner: false }, 'the background jobs inherited the request that started them');
  });
});
