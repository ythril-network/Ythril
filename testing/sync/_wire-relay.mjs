/**
 * A relay in front of one instance of the sync stack that keeps every body it carries under `/api/sync/` (Q-1003), and the reads a test makes
 * of what it kept.
 *
 * ## What it prevents
 *
 * - **A receiver's silence taken for the wire's.** An older receiver strips a top-level key it does not know (`_converted` sent by mistake
 *   would vanish on arrival), so what a member stores cannot prove what was sent. The relay keeps the bodies themselves: what one member
 *   pushed (request) and what it served to a pull (response), byte for byte, before either side reads them.
 * - **A capture that missed records and reads as clean.** The relay never drops a body silently: past its ceiling it stops keeping and says
 *   so (`overflow: true`), and a test treats that as partial evidence. A test also asks that a key every record carries is found at least
 *   once, so a relay nobody crossed cannot pass for a clean wire.
 * - **A compressed body that hides its keys.** The relay asks the instance for an uncompressed answer (it drops `accept-encoding`), and
 *   decodes a compressed request before keeping it.
 *
 * ## Run
 *
 * As a service of `testing/docker-compose.previous.yml`: `node _wire-relay.mjs` with `RELAY_TARGET` (`http://ythril-a:3200`) and
 * `RELAY_PORT` (3200). `GET /__captured` answers `{ overflow, entries: [{ method, path, status, request, response }] }`; every other
 * request is forwarded. This file runs in a bare node image with only itself mounted, so it imports node built-ins alone.
 */
import http from 'node:http';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** The relay containers of the previous-release stack, by the instance each stands in front of. */
export const RELAY_CONTAINERS = Object.freeze({ a: 'ythril-wire-a', b: 'ythril-wire-b' });

/** The most body bytes one relay keeps before it stops keeping and says so. */
const KEEP_BYTES = 192 * 1024 * 1024;

/** What the relay in `container` kept, read through the container (the relays publish no port). Throws when the relay does not answer. */
export function capturedOn(container) {
  const script = "fetch('http://127.0.0.1:'+(process.env.RELAY_PORT||3200)+'/__captured').then(r=>r.text()).then(t=>process.stdout.write(t))";
  const text = execFileSync('docker', ['exec', container, 'node', '-e', script], { encoding: 'utf8', maxBuffer: 2 * KEEP_BYTES, stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(text);
}

/** Every object at any depth of `value` that has `key` as an own key. */
function objectsWithKey(value, key, out = []) {
  if (Array.isArray(value)) { for (const v of value) objectsWithKey(v, key, out); return out; }
  if (value && typeof value === 'object') {
    if (Object.hasOwn(value, key)) out.push(value);
    for (const v of Object.values(value)) objectsWithKey(v, key, out);
  }
  return out;
}

/** The documents in any kept body (request or response, JSON or NDJSON) that carry `key` at any depth, each with where it was seen. */
export function documentsCarrying(entries, key) {
  const found = [];
  for (const e of entries) {
    for (const side of ['request', 'response']) {
      const text = e[side];
      if (!text || !text.includes(JSON.stringify(key))) continue;
      const parsed = [];
      try { parsed.push(JSON.parse(text)); } catch {
        for (const line of text.split('\n')) { try { if (line.trim()) parsed.push(JSON.parse(line)); } catch { parsed.push({ [key]: '(unparsed line)', line: line.slice(0, 200) }); } }
      }
      for (const doc of objectsWithKey(parsed, key)) found.push({ at: `${e.method} ${e.path} (${side})`, doc });
    }
  }
  return found;
}

/** A request body as the sender meant it: decoded when it came compressed. */
function decoded(buf, encoding) {
  const enc = String(encoding ?? '').toLowerCase();
  if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buf);
  if (enc === 'deflate') return zlib.inflateSync(buf);
  if (enc === 'br') return zlib.brotliDecompressSync(buf);
  return buf;
}

function startRelay({ target, port }) {
  const to = new URL(target);
  const entries = [];
  let kept = 0;
  let overflow = false;
  const keep = (entry) => {
    const size = (entry.request?.length ?? 0) + (entry.response?.length ?? 0);
    if (overflow || kept + size > KEEP_BYTES) { overflow = true; return; }
    kept += size;
    entries.push(entry);
  };
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/__captured') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ overflow, entries }));
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const headers = { ...req.headers, host: to.host };
      delete headers['accept-encoding'];
      const up = http.request({ hostname: to.hostname, port: to.port || 80, method: req.method, path: req.url, headers }, (upRes) => {
        const back = [];
        upRes.on('data', (c) => back.push(c));
        upRes.on('end', () => {
          const answer = Buffer.concat(back);
          if (req.url.startsWith('/api/sync/')) {
            let request = '';
            try { request = decoded(body, req.headers['content-encoding']).toString('utf8'); } catch { request = body.toString('utf8'); }
            keep({ method: req.method, path: req.url, status: upRes.statusCode, request, response: answer.toString('utf8') });
          }
          res.writeHead(upRes.statusCode ?? 502, upRes.headers);
          res.end(answer);
        });
        upRes.on('error', () => res.destroy());
      });
      up.on('error', (err) => {
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `relay: ${err.message}` }));
      });
      up.end(body);
    });
  });
  // own-listener: a relay service in its own container, reached by the other instance over the compose network, not a test's loopback server
  server.listen(port, '0.0.0.0', () => console.log(`wire relay: :${port} -> ${target}`));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = process.env.RELAY_TARGET;
  if (!target) { console.error('wire relay: RELAY_TARGET is not set'); process.exit(2); }
  startRelay({ target, port: Number(process.env.RELAY_PORT || 3200) });
}
