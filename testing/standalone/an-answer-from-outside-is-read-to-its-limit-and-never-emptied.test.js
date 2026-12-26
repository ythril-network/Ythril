/**
 * An answer from outside is read up to its size limit while it arrives, and a failure while it is read reaches the reader (Q-1225).
 *
 * ## Why
 *
 * The guarded fetch reads an answer before it hands it over, so that the pinned connection ends with it. So the size limit has to hold there, and a failure
 * there has to reach the reader behind it: an answer that was cut off is a failed call, not a member that sent no valid JSON or is too old to sync with.
 *
 * ## The rule
 *
 *  - Not more than the limit is read, whether the answer declares its size or not, and the connection is closed. The limit is the caller's, or the one every
 *    reader of an outside answer has (`maxUpstreamResponseBytes`).
 *  - What stopped the read is what the reader of the body is told: too large, cut off or timed out. It never gets an empty body for one of them.
 *  - A caller that reads the status alone gets it, whatever became of the body.
 *  - The body of a redirect is not read.
 *
 * It drives the real pinned connection to a server on this host's private address, as `ssrf-nullbody` does: an injected `fetchImpl` never reaches this code.
 *
 * Run: node --test testing/standalone/an-answer-from-outside-is-read-to-its-limit-and-never-emptied.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateHostAddress, privateAddressSkipReason } from './_private-address.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = privateAddressSkipReason();
const LIMIT = 256 * 1024;
const CHUNK = Buffer.alloc(16 * 1024, 0x20);
/** Between two chunks of an answer that goes on: slow enough that a reader without a limit takes little before its timeout. */
const CHUNK_EVERY_MS = 5;
/** The request's own timeout where the answer never ends by itself. A read that ends at its limit is done long before it. */
const TIMEOUT_MS = 3_000;

let ssrfSafeFetch, peerSafeFetch, bounded, catalogAnswer, catalogRequest, readPushReply, PeerPagesBySeq, server, port;
/** What the server saw of the answer in hand: bytes written, and whether its connection was closed. */
let seen;
const timers = new Set();

/** Write chunks until the connection closes. */
function goOn(res) {
  const timer = setInterval(() => { res.write(CHUNK); seen.sent += CHUNK.length; }, CHUNK_EVERY_MS);
  timers.add(timer);
  res.on('close', () => { clearInterval(timer); timers.delete(timer); seen.closed = true; });
}

const ROUTES = {
  '/declared': (res) => { res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(1024 ** 3) }); goOn(res); },
  '/undeclared': (res) => { res.writeHead(200, { 'content-type': 'application/json' }); goOn(res); },
  '/at-the-limit': (res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('x'.repeat(LIMIT)); },
  '/cut-off': (res) => { res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' }); res.write('{"positions":'); setImmediate(() => res.destroy()); },
  '/stalls': (res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{'); res.on('close', () => { seen.closed = true; }); },
  '/redirects': (res) => { res.writeHead(302, { location: '/whole' }); goOn(res); },
  '/whole': (res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"whole":true}'); },
  '/over-the-default': (res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('x'.repeat(2 * LIMIT)); },
  '/page': (res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html></html>'); },
  '/refused-page': (res) => { res.writeHead(503, { 'content-type': 'text/html' }); res.end('<html></html>'); },
  '/null': (res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('null'); },
  '/list': (res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('[]'); },
  '/word': (res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('"word"'); },
  '/entries': (res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"entries":[{"name":"a"}],"catalog":"another name"}'); },
  '/entry': (res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"entry":{"name":"a"},"catalog":"another name"}'); },
  '/refused-without-a-reason': (res) => { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{}'); },
  '/refused-with-a-message': (res) => { res.writeHead(429, { 'content-type': 'application/json' }); res.end('{"message":"later\\nplease"}'); },
  '/refused-with-a-code': (res) => { res.writeHead(429, { 'content-type': 'application/json' }); res.end('{"error":"too_many","message":"Too many requests."}'); },
  '/refused-with-a-blank-message': (res) => { res.writeHead(429, { 'content-type': 'application/json' }); res.end('{"message":" \\t"}'); },
  '/refused-with-a-blank-error': (res) => { res.writeHead(429, { 'content-type': 'application/json' }); res.end('{"error":" ","message":"later"}'); },
  '/refused-with-a-long-message': (res) => { res.writeHead(429, { 'content-type': 'application/json' }); res.end(JSON.stringify({ message: 'x'.repeat(LIMIT / 2) })); },
  '/refused-at-length': (res) => { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: `first\nsecond ${'x'.repeat(LIMIT / 2)}`, more: 'z' })); },
};

const get = (route, { timeoutMs = TIMEOUT_MS, ...opts } = {}) => ssrfSafeFetch(`http://peer.test:${port}${route}`, { signal: AbortSignal.timeout(timeoutMs) },
  { allowPrivate: true, lookup: async () => [{ address: privateHostAddress(), family: 4 }], ...opts });
const connectionCloses = () => waitFor(() => seen.closed, 5_000, 20, undefined, { what: 'the connection of the refused answer to close' });
const tooLarge = (err) => err instanceof bounded.ResponseTooLargeError;

describe('an answer from outside is read to its limit and never emptied', { skip }, () => {
  let limitBefore;
  before(async () => {
    // Before the first import: the readers load the config module, which reads this path once.
    process.env.CONFIG_PATH = join(mkdtempSync(join(tmpdir(), 'q1225-')), 'config.json');
    limitBefore = process.env.YTHRIL_MAX_UPSTREAM_RESPONSE_BYTES;
    process.env.YTHRIL_MAX_UPSTREAM_RESPONSE_BYTES = String(LIMIT);
    ({ ssrfSafeFetch } = await import('../../server/dist/util/ssrf.js'));
    bounded = await import('../../server/dist/util/bounded-read.js');
    ({ peerSafeFetch } = await import('../../server/dist/sync/peer-fetch.js'));
    ({ catalogAnswer, catalogRequest } = await import('../../server/dist/api/catalog-answer.js'));
    ({ readPushReply } = await import('../../server/dist/sync/push-refusals.js'));
    ({ PeerPagesBySeq } = await import('../../server/dist/util/errors.js'));
    server = http.createServer((req, res) => { res.on('error', () => {}); ROUTES[req.url](res); });
    // own-listener: binds every interface so the LAN address answers, because the fetch is pinned to it
    await new Promise(r => server.listen(0, '0.0.0.0', r));
    port = server.address().port;
  });
  after(async () => {
    for (const t of timers) clearInterval(t);
    if (limitBefore === undefined) delete process.env.YTHRIL_MAX_UPSTREAM_RESPONSE_BYTES; else process.env.YTHRIL_MAX_UPSTREAM_RESPONSE_BYTES = limitBefore;
    server?.closeAllConnections();
    if (server) await new Promise(r => server.close(r));
  });
  beforeEach(() => { seen = { sent: 0, closed: false }; });

  it('control: an answer of exactly the limit arrives whole', async () => {
    const resp = await get('/at-the-limit');
    assert.equal((await resp.text()).length, LIMIT);
  });

  for (const [route, what] of [['/declared', 'declares more than the limit'], ['/undeclared', 'passes the limit without declaring its size']]) {
    it(`an answer that ${what} is refused as too large, and its connection is closed`, async () => {
      const resp = await get(route);
      await assert.rejects(resp.text(), tooLarge, 'the reader is not told that the answer is too large');
      await connectionCloses();
    });
  }

  it('the limit a caller gives holds in place of the default, and what was read stays near it', async () => {
    const resp = await get('/undeclared', { maxBytes: 2 * CHUNK.length });
    await assert.rejects(resp.text(), tooLarge);
    await connectionCloses();
    assert.ok(seen.sent < LIMIT, `${seen.sent} bytes were sent before a limit of ${2 * CHUNK.length} ended the read`);
  });

  it('the fetch to a member holds the limit its caller gives, a lower one and a higher one than the default', async () => {
    const privateBefore = process.env.SYNC_ALLOW_PRIVATE_PEERS;
    process.env.SYNC_ALLOW_PRIVATE_PEERS = 'true';
    const ask = (route, maxBytes) => peerSafeFetch(`http://${privateHostAddress()}:${port}${route}`, { signal: AbortSignal.timeout(TIMEOUT_MS) }, { maxBytes });
    try {
      assert.equal((await (await ask('/over-the-default', 3 * LIMIT)).text()).length, 2 * LIMIT, 'an answer its caller has room for was refused by the default');
      await assert.rejects((await ask('/undeclared', 2 * CHUNK.length)).text(), tooLarge);
      await connectionCloses();
      assert.ok(seen.sent < LIMIT, `${seen.sent} bytes were sent before a limit of ${2 * CHUNK.length} ended the read`);
    } finally {
      if (privateBefore === undefined) delete process.env.SYNC_ALLOW_PRIVATE_PEERS; else process.env.SYNC_ALLOW_PRIVATE_PEERS = privateBefore;
    }
  });

  it('an answer that is cut off is an error of the connection for its reader, not an empty or a broken answer', async () => {
    await assert.rejects((await get('/cut-off')).text(), (err) => !tooLarge(err));
    await assert.rejects(bounded.boundedJson(await get('/cut-off'), 'sync peer'), (err) => !(err instanceof SyntaxError) && !tooLarge(err));
  });

  it('a push whose answer is cut off is a member that failed, not one that is too old', async () => {
    await assert.rejects(readPushReply(await get('/cut-off'), 'a member'), (err) => !(err instanceof PeerPagesBySeq));
  });

  it('a push answered with a page nobody can read is not a member that is too old; an answer that is JSON without the 6.0 stamp is', async () => {
    await assert.rejects(readPushReply(await get('/page'), 'a member'), (err) => bounded.answerIsUnreadable(err) && !(err instanceof PeerPagesBySeq));
    await assert.rejects(readPushReply(await get('/whole'), 'a member'), (err) => err instanceof PeerPagesBySeq);
  });

  it('a schema catalogue that answers 200 and breaks off, or sends no JSON, is a failed call and not an empty catalogue; one that refuses keeps its status', async () => {
    await assert.rejects(async () => catalogAnswer(await get('/cut-off'), 'entries'), (err) => !(err instanceof SyntaxError));
    await assert.rejects(async () => catalogAnswer(await get('/page'), 'entries'), (err) => bounded.answerIsUnreadable(err));
    const refused = await catalogAnswer(await get('/refused-page'), 'entries');
    assert.deepEqual({ ok: refused.ok, status: refused.status }, { ok: false, status: 503 });
    assert.equal(typeof refused.body?.error, 'string', 'the caller of a refused request reads no reason');
  });

  it('a schema catalogue\'s answer is passed on as the one thing that was asked for, its list or its entry, and nothing else it sent', async () => {
    assert.deepEqual(await catalogAnswer(await get('/entries'), 'entries'), { ok: true, status: 200, body: { entries: [{ name: 'a' }] } });
    assert.deepEqual(await catalogAnswer(await get('/entry'), 'entry'), { ok: true, status: 200, body: { entry: { name: 'a' } } });
  });

  for (const [route, what] of [['/null', 'null'], ['/list', 'a list'], ['/word', 'a string'], ['/whole', 'an object without what was asked for']]) {
    it(`a schema catalogue that answers 200 with ${what} is a failed call: it has nothing to pass on`, async () => {
      for (const field of ['entries', 'entry']) await assert.rejects(async () => catalogAnswer(await get(route), field), undefined, `read as a catalogue's ${field}`);
    });
  }

  it('the reason a schema catalogue gives for a refusal is passed on as one bounded line, and one that gives none is said to have given none', async () => {
    const { body } = await catalogAnswer(await get('/refused-at-length'), 'entries');
    assert.deepEqual(Object.keys(body), ['error']);
    assert.match(body.error, /^first\\nsecond x/);
    assert.ok(body.error.length < 5_000, `${body.error.length} characters of the catalogue's text are passed on`);
    const none = await catalogAnswer(await get('/refused-without-a-reason'), 'entries');
    assert.ok(typeof none.body.error === 'string' && none.body.error !== '', 'the caller of a refused request reads no reason');
  });

  it('a reason that a schema catalogue gives as a message is passed on too, alone or beside a code', async () => {
    assert.deepEqual((await catalogAnswer(await get('/refused-with-a-message'), 'entries')).body, { error: 'later\\nplease', message: 'later\\nplease' });
    assert.deepEqual((await catalogAnswer(await get('/refused-with-a-code'), 'entry')).body, { error: 'too_many', message: 'Too many requests.' });
    const { body } = await catalogAnswer(await get('/refused-with-a-long-message'), 'entries');
    for (const name of ['error', 'message']) assert.ok(body[name].length < 5_000, `${body[name].length} characters of the catalogue's message are passed on as ${name}`);
  });

  it('a reason of blanks is no reason: the other field is passed on, or it is said that the catalogue gave none', async () => {
    const none = await catalogAnswer(await get('/refused-without-a-reason'), 'entries');
    assert.deepEqual((await catalogAnswer(await get('/refused-with-a-blank-message'), 'entries')).body, none.body);
    assert.deepEqual((await catalogAnswer(await get('/refused-with-a-blank-error'), 'entries')).body, { error: 'later', message: 'later' });
  });

  it('a catalogue is asked for its list at its public address and for an entry below it, however its address was written', () => {
    for (const address of ['https://a.test/lib', 'https://a.test/lib/', 'https://a.test/lib/public', 'https://a.test/lib/public/']) {
      assert.deepEqual(catalogRequest(address), { url: 'https://a.test/lib/public', field: 'entries' }, address);
      assert.deepEqual(catalogRequest(address, 'a b/c'), { url: 'https://a.test/lib/public/a%20b%2Fc', field: 'entry' }, address);
    }
  });

  it('an answer that stalls ends at the request\'s timeout, and its reader is told so', async () => {
    const resp = await get('/stalls', { timeoutMs: 300 });
    await assert.rejects(resp.text(), { name: 'TimeoutError' });
    await connectionCloses();
  });

  it('who reads the status alone gets it for an answer that is too large or cut off', async () => {
    assert.equal((await get('/undeclared')).status, 200);
    assert.equal((await get('/cut-off')).status, 200);
  });

  it('the body of a redirect is not read: the next address is asked at once', async () => {
    const resp = await get('/redirects');
    assert.deepEqual(await resp.json(), { whole: true });
    await connectionCloses();
  });
});
