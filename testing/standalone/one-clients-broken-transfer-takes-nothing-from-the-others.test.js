/**
 * A transfer that one client breaks costs the other clients nothing: the server goes on answering, and it keeps nothing of that transfer.
 *
 * ## The two rules
 *
 * - A compressed request body that does not end cleanly gets an answer, and the same process answers the next request
 *   (body-parser, GHSA-27r3-jxmh-p828).
 * - A compressed answer that the client breaks off closes its compressor (compression, GHSA-vc2v-76pw-4v95).
 *
 * Both rest on a package, so nothing in our own source would show that an older version of it came back. The real application is asked, with
 * its own middleware in its own order, in a process of its own (`_app-child.mjs`). It needs no database and no setup.
 *
 * Run: node --test testing/standalone/one-clients-broken-transfer-takes-nothing-from-the-others.test.js
 * (requires a prior `npm run build -w server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { testChildEnv } from '../_shared/test-child-env.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const CHILD = fileURLToPath(new URL('./_app-child.mjs', import.meta.url));
const ANSWER_MS = 15_000;
const POLL_MS = 50;

/** Larger than what the sockets between two processes hold, also compressed: the answer cannot be finished while the client does not read. */
const LARGE_FILE_BYTES = 48 * 1024 * 1024;

let dir;

/** Start the application; `said()` is what it printed, for a failure's message. */
async function startApp() {
  const child = fork(CHILD, [], {
    env: testChildEnv({ CONFIG_PATH: path.join(dir, 'config', 'config.json'), DATA_ROOT: path.join(dir, 'data'), CLIENT_DIST: path.join(dir, 'client') }),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let printed = '';
  for (const out of [child.stdout, child.stderr]) out.on('data', (d) => { printed = (printed + d).slice(-4000); });
  let port = null;
  let ended = false;
  child.once('message', (m) => { port = m.port; });
  child.once('exit', () => { ended = true; });
  await waitFor(() => port !== null || ended, 60_000, POLL_MS, () => printed, { what: 'the application to listen' })
    .catch((err) => { child.kill('SIGKILL'); throw err; });
  assert.notEqual(port, null, `the application did not start:\n${printed}`);
  return {
    port,
    said: () => printed,
    ended: () => ended,
    async compressors() {
      const answer = once(child, 'message');
      child.send('compressors');
      return (await answer)[0];
    },
    async stop() {
      if (ended) return;
      child.kill('SIGKILL');
      await once(child, 'exit');
    },
  };
}

const healthOf = (app) => new Promise((resolve) => {
  http.get({ host: '127.0.0.1', port: app.port, path: '/health', agent: false }, (res) => { res.resume(); resolve(res.statusCode); })
    .on('error', (err) => resolve(err.code));
});

describe('a transfer that one client breaks takes nothing from the others', () => {
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-broken-transfer-'));
    for (const sub of ['config', 'data', 'client']) fs.mkdirSync(path.join(dir, sub));
    fs.writeFileSync(path.join(dir, 'client', 'large.txt'), randomBytes(LARGE_FILE_BYTES / 2).toString('hex'));
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('a compressed body that does not end cleanly gets an answer, and the same process answers the next request', async () => {
    const app = await startApp();
    const socket = net.connect(app.port, '127.0.0.1');
    try {
      let received = '';
      let closed = false;
      socket.on('data', (d) => { received += d; });
      socket.on('error', () => { closed = true; });
      socket.on('close', () => { closed = true; });
      const answers = () => (received.match(/HTTP\/1\.1 \d{3}/g) ?? []);

      const body = Buffer.concat([gzipSync('{}'), Buffer.from([0])]);
      const rest = Buffer.alloc(1024, 0x58);
      const head = (extra) => `GET /health HTTP/1.1\r\nHost: localhost\r\n${extra}\r\n`;
      socket.write(Buffer.concat([
        Buffer.from(head(`Content-Type: application/json\r\nContent-Encoding: gzip\r\nContent-Length: ${body.length + rest.length}\r\n`)),
        body,
      ]));
      await waitFor(() => answers().length === 1 || closed, ANSWER_MS, POLL_MS, app.said, { what: 'the answer to the compressed body' });
      assert.deepEqual(answers(), ['HTTP/1.1 200'], `the body had no answer:\n${app.said()}`);

      // The next request stands behind the rest of the body on the same connection, so its answer proves that the rest was read.
      socket.write(Buffer.concat([rest, Buffer.from(head('Connection: close\r\n'))]));
      await waitFor(() => closed, ANSWER_MS, POLL_MS, app.said, { what: 'the end of the connection' });
      assert.equal(app.ended(), false, `the process ended:\n${app.said()}`);
      assert.deepEqual(answers(), ['HTTP/1.1 200', 'HTTP/1.1 200'], `the next request on the connection had no answer:\n${app.said()}`);
      assert.equal(await healthOf(app), 200, `another client had no answer:\n${app.said()}`);
      assert.equal(app.ended(), false, `the process ended:\n${app.said()}`);
    } finally {
      socket.destroy();
      await app.stop();
    }
  });

  it('a compressed answer that the client breaks off closes its compressor', async () => {
    const app = await startApp();
    try {
      const request = http.get({ host: '127.0.0.1', port: app.port, path: '/large.txt', agent: false, headers: { 'Accept-Encoding': 'gzip' } });
      const [answer] = await once(request, 'response');
      answer.on('error', () => {});
      request.on('error', () => {});
      assert.equal(answer.statusCode, 200, app.said());
      assert.equal(answer.headers['content-encoding'], 'gzip', 'the answer is not compressed, so this asks nothing');
      await once(answer, 'readable');
      assert.deepEqual(await app.compressors(), { made: 1, open: 1 }, 'the answer is still on its way, so its compressor is open');

      answer.destroy();
      await waitFor(async () => (await app.compressors()).open === 0, ANSWER_MS, POLL_MS, app.said, { what: 'the compressor of the broken-off answer to close' });
      assert.equal(await healthOf(app), 200, app.said());
    } finally {
      await app.stop();
    }
  });
});
