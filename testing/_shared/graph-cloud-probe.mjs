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

/** The kinds a `kinds=all` answer holds, in the order its `memberKindRecords` counts them (`REF_KINDS`). */
export const CLOUD_KINDS = ['entity', 'fact', 'chrono', 'file'];

/**
 * The cloud as the route answers it: status, body, the raw text and its `ETag`. `query` is the query string after the `?` (`kinds=all`,
 * `kinds=all&all=1`), so a case names the request it makes in one place.
 */
export async function cloud(token, space, { as = token, headers = {}, query = '' } = {}) {
  const r = await req(INSTANCES.a, as, cloudPath(space) + (query ? `?${query}` : ''), { method: 'GET', headers });
  const text = await r.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  return { status: r.status, body, text, etag: r.headers.get('etag') };
}

/**
 * The kind of every record of a `kinds=all` answer, read the way the wire spells it: member by member, and inside a member kind by kind in
 * `kinds` order, `memberKindRecords` holding four counts per member. Throws when the answer does not carry them, so a case that reads kinds
 * from an answer without them fails at this line and not on an undefined further on.
 */
export function recordKinds(body) {
  assert.ok(Array.isArray(body?.kinds), 'the answer carries no kinds table (kinds=all was not answered)');
  assert.ok(Array.isArray(body.memberKindRecords), 'the answer carries no memberKindRecords');
  const out = [];
  for (let m = 0; m < body.members.length; m++) {
    for (let k = 0; k < body.kinds.length; k++) {
      const n = body.memberKindRecords[m * body.kinds.length + k];
      for (let i = 0; i < n; i++) out.push(body.kinds[k]);
    }
  }
  return out;
}

/** The lines `pairs` draws (flat record indexes) with their labels, as `{ from, to, label }` over record ids. */
export function linesOf(body, pairs, labelIndexes) {
  const lines = [];
  for (let e = 0; e < (pairs ?? []).length / 2; e++) lines.push({ from: body.ids[pairs[2 * e]], to: body.ids[pairs[2 * e + 1]], label: body.labels[labelIndexes[e]] });
  return lines;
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
