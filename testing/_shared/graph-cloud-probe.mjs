/**
 * What the graph-cloud integration files share (Q-1070): reading the cloud as the route answers it, making a space, and one bulk write that must
 * land whole. The route's blocks and its 20k size budget are two files so each stays under the per-file time budget; this is the part both
 * would otherwise have written twice.
 *
 * What it prevents: a bulk write that half-lands and is read as a green. `bulk` fails the test on any refused item, so a seed that did not
 * write is never read as the answer of an empty space.
 */
import assert from 'node:assert/strict';
import { INSTANCES, post, req } from '../sync/helpers.js';

export const cloudPath = (space) => `/api/brain/spaces/${encodeURIComponent(space)}/graph-cloud`;

/** The cloud as the route answers it: status, body, the raw text and its `ETag`. */
export async function cloud(token, space, { as = token, headers = {} } = {}) {
  const r = await req(INSTANCES.a, as, cloudPath(space), { method: 'GET', headers });
  const text = await r.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  return { status: r.status, body, text, etag: r.headers.get('etag') };
}

/** Makes the space with the admin `token`, and records it in `created` for the file's cleanup. */
export async function makeSpace(token, created, id) {
  const r = await post(INSTANCES.a, token, '/api/spaces', { id, label: id });
  assert.equal(r.status, 201, `space create failed: ${JSON.stringify(r.body)}`);
  created.push(id);
}

/** One bulk write that must land whole: every item written, none refused. */
export async function bulk(token, space, body) {
  const r = await post(INSTANCES.a, token, `/api/brain/spaces/${space}/bulk`, body);
  // 207 is the bulk door's answer for a batch it took item by item; `errors` says whether any item was refused.
  assert.ok([200, 201, 207].includes(r.status), `bulk ${space}: ${r.status} ${JSON.stringify(r.body).slice(0, 500)}`);
  assert.equal(r.body.errors?.length ?? 0, 0, `bulk ${space} refused items: ${JSON.stringify(r.body.errors).slice(0, 500)}`);
  return r.body;
}
