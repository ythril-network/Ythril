/**
 * Spaces that are filled to a limit, and requests sent to them as a client sends them: the question "is this taken by a full space?" (Q-982).
 *
 * ## Why a module
 *
 * Two files ask it: `a-full-space-takes-what-makes-room-and-refuses-the-rest-whole-db` (what a limit may never stop, and what is refused as a whole) and
 * `a-full-space-is-asked-for-what-a-write-adds-db` (whether what is asked for is what the write really adds). Both need the application over a real
 * socket, limits in bytes, records put straight into the store, and one reading of "taken" and "refused".
 *
 * ## What it prevents
 *
 * - **A refusal that is another one.** `refused` accepts only `507` with `storage_exceeded`, so a request that is refused for its form turns the case red.
 * - **A deletion that is refused for a reason of the fixture.** A deletion reads the links of what it deletes, which needs `completeLinkage`, as every
 *   space has it after its first start.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';

export const KiB = 1024, GiB = 1024 ** 3, HOUR = 60 * 60_000;
export const id = (n) => `aaaaaaaa-0000-4000-8000-0000000000${n}`;
export const text = (kib) => 'x'.repeat(kib * KiB);
export const inSpace = (space, rest) => `/api/brain/spaces/${space}/${rest}`;

export const taken = (answer, what) => assert.ok(answer.status >= 200 && answer.status < 300, `${what} was not taken: ${answer.text}`);
export const refused = (answer, what) => assert.deepEqual([answer.status, answer.body?.code], [507, 'storage_exceeded'], `${what}: ${answer.text}`);

/** Open the doors over `spaces` (`{ [id]: meta }`), with a token of the administrator. No space has a limit until `limit` gives it one. */
export async function openFullSpaceDoors({ suite, spaces }) {
  const d = await openRdfImportDoors({ suite, spaces: Object.entries(spaces).map(([space, meta]) => ({ id: space, meta: { suppressEmbeddings: true, ...meta } })) });
  const { key } = await d.mint('writer', {}, { admin: true });
  d.loader.mutateConfig((cfg) => { for (const space of cfg.spaces) space.completeLinkage = true; });

  /** The space's own limit, in bytes. */
  const limit = (space, bytes) => d.loader.mutateConfig((cfg) => { cfg.spaces.find(s => s.id === space).maxGiB = bytes / GiB; });
  const coll = (space, kind) => d.door.coll(space, kind);
  const seed = async (space, kind, ...docs) => { await coll(space, kind).insertMany(docs); await d.door.setCounter(space, 100); };

  /** `leaves`: a signal at which the client closes its connection. */
  async function send(method, url, body, { raw, headers = {}, leaves } = {}) {
    const r = await fetch(`${d.server.url}${url}`, {
      method, signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(leaves ? [leaves] : [])]), body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': raw === undefined ? 'application/json' : 'application/octet-stream', ...headers },
    });
    const answer = await r.text();
    let json = null; try { json = JSON.parse(answer); } catch { /* not JSON */ }
    return { status: r.status, body: json, text: `${r.status} ${answer.slice(0, 300)}` };
  }
  /** Save a fact that takes `kib`: its text is stored twice, as it was sent and as a search reads it. */
  const save = (space, kib) => send('POST', inSpace(space, 'facts'), { fact: `a fact of ${kib} KiB`, description: text(kib / 2), checkDuplicates: false });

  /** What stands staged for uploads of the space that are not finished: folders and ranges. */
  const staged = (space) => {
    const dir = path.join(process.env['DATA_ROOT'], '.chunks', space);
    return fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(f => path.join(dir, f)) : [];
  };
  /** From now on the uploads of the space look as if no range of them had come for `ms`. */
  const leaveIdle = (space, ms = 2 * HOUR) => { const then = new Date(Date.now() - ms); for (const f of staged(space)) fs.utimesSync(f, then, then); };

  return { ...d, key, limit, coll, seed, send, save, staged, leaveIdle };
}
