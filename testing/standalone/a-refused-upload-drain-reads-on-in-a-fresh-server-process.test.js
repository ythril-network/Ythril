/**
 * A refused upload's lingering drain reads on until the sender's body ends or the byte bound, never stopping partway, also as the first request
 * of a fresh server process (bundle-366, Q-958).
 *
 * ## What it holds
 *
 * The drain (`server/src/util/lingering-close.ts`) exists so a refused sender that is still sending is read to the end and then answered, not
 * cut off with a reset it reads as a network failure. On a cold server (the first request of a process, four processes at once) it stopped
 * reading after 131 to 197 kB until its 5 s time bound cut the connection, in 4 of 4 probe runs; the upload test then tolerated the stall
 * (`stallMs`) instead of failing on it. Each case here starts the server in a process of its own ({@link ./_cold-drain-server.mjs}), so the
 * refusal is that process's first request, and the sender gives up on nothing: it follows the server, writing only when the socket has taken
 * the last piece.
 *
 * The cause (Q-958): a refusal that comes while the body has piled up in the request's buffer finds Node's HTTP server having stopped the socket;
 * the drain's listener swap then removes the server's own restart, and nothing starts the socket again (see `startReading` in the module). The
 * fixture's `late` mode refuses after an async wait without reading, which piles the body up; its `after-read` mode refuses from a `readable`
 * listener, as the upload reader's refusals do.
 *
 * - a body shorter than the byte bound is read to its end: every byte the sender wrote was read by the server's socket, the sender read the 413 and
 *   its whole body went out, and the connection closed far inside the time bound (the sender's FIN ended it, not the bound);
 * - a body past the byte bound is read to the bound at least, and the connection is cut at the byte bound, not at the time bound;
 * - both again with four fresh processes refused at once, the cold load of the probe runs.
 *
 * Run: node --test testing/standalone/a-refused-upload-drain-reads-on-in-a-fresh-server-process.test.js (server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { floodedSender, answeredWithin, lingerModule } from './_upload-pace.mjs';

const T = { timeout: 60_000 };
const MIB = 1024 * 1024;
/** A body well inside the drain's byte bound: the drain has to read all of it. */
const SHORT_BODY = 2 * MIB;
/** A body past the drain's byte bound by two mebibytes: the drain has to read the bound and then cut. */
const LONG_BODY = (lingerModule.LINGER_MAX_BYTES ?? 8 * MIB) + 2 * MIB;
/** The longest a drain that read on to the end may take: far inside the time bound, so a cut at the time bound is never mistaken for an end. */
const INSIDE_TIME_BOUND_MS = 0.6 * (lingerModule.LINGER_MAX_MS ?? 5_000);

/** Start the fixture server in a fresh process: `{ port, closed, stop }`, `closed` resolving with the fixture's line for the refused connection. */
async function freshServer(mode) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./_cold-drain-server.mjs', import.meta.url)), mode], { stdio: ['ignore', 'pipe', 'inherit'] });
  const events = new Map();
  const waiting = new Map();
  createInterface({ input: child.stdout }).on('line', (line) => {
    const e = JSON.parse(line);
    events.set(e.event, e);
    waiting.get(e.event)?.(e);
  });
  const next = (name) => (events.has(name) ? Promise.resolve(events.get(name)) : new Promise((resolve) => { waiting.set(name, resolve); }));
  const exited = new Promise((resolve) => { child.once('exit', (code) => resolve(code)); });
  const { port } = await answeredWithin({ answer: next('listening'), stop: () => child.kill() }, 30_000, 'the fresh server process to listen');
  return { port, closed: next('closed'), stop: () => { child.kill(); return exited; } };
}

/** One fresh process refuses one flood of `totalBytes`: what the sender saw and what the server's socket read. */
async function refuseFirstUpload(mode, totalBytes) {
  const server = await freshServer(mode);
  const sender = floodedSender(`http://127.0.0.1:${server.port}/upload`, { headers: { 'Content-Type': 'application/json' }, first: '{"facts":[', totalBytes, everyMs: 4, readWhileSending: true, followServer: true });
  try {
    const answer = await answeredWithin(sender, 30_000, 'the flooding upload to a fresh server process to be answered');
    const closed = await answeredWithin({ answer: server.closed, stop: sender.stop }, 30_000, 'the fresh server process to close the refused connection');
    return { answer, closed };
  } finally {
    sender.stop();
    await server.stop();
  }
}

describe('a refused upload is drained to its end or its byte bound in a fresh server process', () => {
  const readOnToTheEnd = ({ answer, closed }, label) => {
    assert.equal(answer.status, 413, `${label}: the refusal was not read: ${answer.status} (${answer.error})`);
    assert.equal(answer.reset, false, `${label}: the sender was reset after ${answer.sentBytes} bytes: ${answer.error}`);
    assert.equal(answer.wroteAll, true, `${label}: the sender wrote only ${answer.sentBytes} of ${SHORT_BODY} bytes, the drain stopped reading`);
    assert.ok(closed.bytesRead >= answer.sentBytes, `${label}: the drain read ${closed.bytesRead} bytes of the ${answer.sentBytes} the sender wrote`);
    assert.ok(closed.ms < INSIDE_TIME_BOUND_MS, `${label}: the connection was held for ${closed.ms} ms, the drain ran to its time bound`);
  };
  const cutAtTheByteBound = ({ answer, closed }, label) => {
    const bound = lingerModule.LINGER_MAX_BYTES;
    assert.equal(typeof bound, 'number', 'LINGER_MAX_BYTES is not exported by server/src/util/lingering-close.ts');
    assert.equal(answer.status, 413, `${label}: the refusal was not read: ${answer.status} (${answer.error})`);
    assert.ok(closed.bytesRead > bound, `${label}: the drain read ${closed.bytesRead} bytes and stopped, before its byte bound of ${bound}`);
    assert.ok(closed.ms < INSIDE_TIME_BOUND_MS, `${label}: the drain was cut at the time bound (${closed.ms} ms), not at its byte bound`);
  };

  for (const mode of ['late', 'after-read']) {
    const how = mode === 'late' ? 'refused after the body has piled up unread' : 'refused after its first 64 KiB were read';

    it(`reads a body inside the byte bound to its end, ${how}, as the first request of a fresh process`, T, async () => {
      readOnToTheEnd(await refuseFirstUpload(mode, SHORT_BODY), mode);
    });

    it(`reads a body past the byte bound to the bound and cuts there, ${how}, as the first request of a fresh process`, T, async () => {
      cutAtTheByteBound(await refuseFirstUpload(mode, LONG_BODY), mode);
    });
  }

  it('reads each body inside the byte bound to its end in four fresh processes refused at once', T, async () => {
    const all = await Promise.all([1, 2, 3, 4].map(() => refuseFirstUpload('late', SHORT_BODY)));
    all.forEach((one, i) => readOnToTheEnd(one, `process ${i + 1} of 4`));
  });

  it('reads each body past the byte bound to the bound and cuts there in four fresh processes refused at once', T, async () => {
    const all = await Promise.all([1, 2, 3, 4].map(() => refuseFirstUpload('late', LONG_BODY)));
    all.forEach((one, i) => cutAtTheByteBound(one, `process ${i + 1} of 4`));
  });
});
