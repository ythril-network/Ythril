/**
 * The application and its MCP endpoint, as a token reaches them: the REAL router stack with its authentication, rights guard and rate limit, and the
 * REGISTERED tools (`tools/call` on `POST /mcp`).
 *
 * "How does a database test ask a door the way a client does, with a token of given rights?" A test that imports a router and calls its handler tests a
 * router nobody mounted. This starts the app (`listenApp`, the one door that starts it) and speaks HTTP.
 *
 * Needs the config and the database opened before `openMountedDoor` is called, and a prior `npm run build`.
 */
import { listenApp } from '../_shared/in-process-app.mjs';

/** One JSON-RPC request on `POST /mcp`, answered as the message that carries its id. */
async function rpcAs(url, key, method, params) {
  const r = await fetch(`${url}/mcp`, {
    method: 'POST', signal: AbortSignal.timeout(60_000),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const raw = await r.text();
  const data = /^(?:event|data):/m.test(raw) ? raw.split('\n').find(l => l.startsWith('data:'))?.slice(5) ?? '{}' : raw;
  let message = {};
  try { message = JSON.parse(data); } catch { /* not JSON: the status and the empty message say so */ }
  return { status: r.status, message };
}

/**
 * Start the application on loopback.
 * @returns {Promise<{ close: () => Promise<void>, mint: Function, rest: Function, mcp: Function }>}
 */
export async function openMountedDoor() {
  const tokens = await import('../../server/dist/auth/tokens.js');
  const server = await listenApp();

  /** A token of the given rights (`admin` for an instance administrator): its key and the rights the record keeps. */
  async function mint(name, rights) {
    const { record, plaintext } = await tokens.createToken({ name, ...(rights === 'admin' ? { admin: true } : { rights }) });
    return { key: plaintext, rights: record.rights, id: record.id };
  }

  /** `{ status, body }` of one REST call as `key`: the query string is part of `url`; a body is sent as JSON. */
  async function rest(key, method, url, body) {
    const r = await fetch(`${server.url}${url}`, {
      method, signal: AbortSignal.timeout(60_000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await r.text();
    let parsed; try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = text; }
    return { status: r.status, body: parsed };
  }

  /** `tools/call` as `key`: `{ isError, text, body }`, `body` the tool result's `structuredContent`. */
  async function mcp(key, name, args) {
    const { status, message } = await rpcAs(server.url, key, 'tools/call', { name, arguments: args });
    const text = (message.result?.content ?? []).map(c => c.text ?? '').join('\n') || message.error?.message || '';
    return { status, isError: message.result?.isError === true || !!message.error, text, body: message.result?.structuredContent ?? null };
  }

  return { close: () => server.close(), mint, rest, mcp };
}
