/**
 * A server process whose only route refuses an upload before its body ends, through the doors' own close rule (bundle-366, Q-958).
 *
 * ## Why a process
 *
 * The lingering drain of a refused upload (`server/src/util/lingering-close.ts`) stopped reading after 131 to 197 kB on the FIRST request of a
 * server process: the body had piled up while the first request was set up, so Node's HTTP server had stopped the socket (its buffer for the
 * request was full) when the refusal came. A case that serves the refusal from the test's own process is a warm one that keeps up with the
 * sender, and never shows it. This file is the server a case starts fresh, once per case, and the case's one request is its first.
 *
 * ## Modes (`argv[2]`)
 *
 * - `late` (the default): the refusal is decided after `LATENCY_MS` without a byte of the body read, as a door does that answers from an async
 *   check (a cooled-down caller, another content type, a busy import, a full disk). The body piles up first.
 * - `after-read`: the body is read through a `readable` listener (as `upload-reader.ts` does) until it is past a small bound, the listener is
 *   taken off, and the refusal follows (a body over its bound, a stall).
 *
 * Both refuse through `closeUnreadBody` (`Connection: close`, `req.resume()`, the lingering close). Prints one JSON line per event on stdout:
 * `{ event: 'listening', port }` and, when the refused connection is closed, `{ event: 'closed', bytesRead, ms }`: the bytes the socket read in
 * all, and the milliseconds from the answer to the close.
 */
import http from 'node:http';
import { closeUnreadBody } from '../../server/dist/api/rdf-upload-refusal.js';
import { elapse } from '../_shared/sleep.mjs';
import { listenOnLoopback } from '../_shared/local-server.mjs';

const BOUND_BYTES = 64 * 1024;
/** How long the `late` mode waits before it refuses: long enough for the sender to fill the request's buffer and stop the socket. */
const LATENCY_MS = 30;
const mode = process.argv[2] ?? 'late';
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);

/** Refuse `req` with a 413 the way a door does, and report the close of its connection. */
function refuse(req, res) {
  const answeredAt = Date.now();
  req.socket.once('close', () => say({ event: 'closed', bytesRead: req.socket.bytesRead, ms: Date.now() - answeredAt }));
  closeUnreadBody(req, res);
  res.statusCode = 413;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ error: 'The body is over the import body bound', code: 'rdf_import_body_too_large' }));
}

const local = await listenOnLoopback(http.createServer(async (req, res) => {
  if (mode === 'late') {
    await elapse(LATENCY_MS, 'simulated latency: the door answers from an async check, the body piles up meanwhile');
    refuse(req, res);
    return;
  }
  let got = 0;
  const onReadable = () => {
    let chunk;
    while ((chunk = req.read()) !== null) {
      got += chunk.length;
      if (got > BOUND_BYTES) {
        req.off('readable', onReadable);
        refuse(req, res);
        return;
      }
    }
  };
  req.on('readable', onReadable);
}));
say({ event: 'listening', port: local.port });
