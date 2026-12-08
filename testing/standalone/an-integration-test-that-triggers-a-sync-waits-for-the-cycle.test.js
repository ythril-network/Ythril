/**
 * An integration test that triggers a network's sync cycle through `POST /api/networks/:id/sync`, the `triggerSync` helper or the MCP tool
 * `network_sync` waits for the cycle, or says why it needs no wait (Q-148, the check the review of aff04044f's network-filter case would
 * have been caught by).
 *
 * ## What it prevents
 *
 * That door answers `triggered` and returns BEFORE the cycle runs, unless it is asked `?wait=true`. A case that triggers a cycle and then asserts
 * on what the cycle delivered reads its absence check at a time nothing may have been matched yet: the network-filter case of
 * `testing/integration/webhooks.test.js` asserted that another network's event had not reached a subscription, and passed whether or not the
 * filter leaked, because it looked before the event existed. A case like that cannot fail.
 *
 * ## The rule
 *
 * Every trigger of a network's sync under `testing/integration/` carries `wait=true`, or is named in {@link WAIVERS} with the reason a wait
 * changes nothing: it polls for the cycle's own record, it is refused before any cycle runs, or the answer it reads is the fire-and-forget
 * answer itself. A waiver that matches no site, or more sites than it says, fails: a stale waiver is a rule nobody applies. There are three
 * shapes, and the rule reads each:
 *
 * - the network door's URL in a string (`/api/networks/<id>/sync`, with `?wait=true`), never the peer door (`/api/networks/peers/:id/sync`);
 * - the `triggerSync(base, token, networkId, { wait: true })` helper of `testing/sync/helpers.js`, which posts the door's URL from a string
 *   the first shape cannot see, and answers when the cycle has only been started unless it is told to wait;
 * - the MCP tool: `callTool('network_sync', { wait: true })`. The tool waits by default, but a default is the thing that moves; a call that
 *   names a `peerId` is the peer door's, like the URL's.
 *
 * ## Seen red
 *
 * The rule runs first on a planted trigger without `wait=true` (flagged) and on the same trigger with it, on the peer door and on the history
 * door (neither flagged); then on the real files, where on aff04044f it names the two triggers of `webhooks.test.js`.
 *
 * Run: node --test testing/standalone/an-integration-test-that-triggers-a-sync-waits-for-the-cycle.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, trackedTestFiles } from './_sources.mjs';

/** The network door's sync trigger in a string or template literal: `/api/networks/<id>/sync` and its query, not `/peers/` and not `/sync-history`. */
const TRIGGER = /\/api\/networks\/(?!peers\/)[^'"`\s]*?\/sync(?:\?([^'"`\s]*))?['"`]/g;
/** A call of the helper `triggerSync(...)`; group 1 is its arguments. A definition or an import has no argument list after the name. */
const HELPER = /\btriggerSync\(([^)]*)\)/g;
/** A call of the MCP tool `network_sync`; group 1 is its arguments, if any. */
const MCP_TOOL = /\bcallTool\(\s*['"`]network_sync['"`]\s*(?:,([^)]*))?\)/g;
/** The argument that makes either wait. */
const WAITS = /\bwait:\s*true\b/;

/**
 * The triggers in `text` that carry no `wait=true`, as `{ line, text }` (1-based line, the line trimmed).
 *
 * @param {string} text a test file's source
 * @returns {{ line: number, text: string }[]}
 */
export function unwaitedSyncTriggers(text) {
  const found = [];
  text.split('\n').forEach((raw, i) => {
    if (/^\s*(\*|\/\/|\/\*)/.test(raw)) return; // a comment names the door; it triggers nothing
    for (const m of raw.matchAll(TRIGGER)) {
      const query = new URLSearchParams(m[1] ?? '');
      if (query.get('wait') !== 'true') found.push({ line: i + 1, text: raw.trim() });
    }
    for (const m of raw.matchAll(HELPER)) if (!WAITS.test(m[1] ?? '')) found.push({ line: i + 1, text: raw.trim() });
    for (const m of raw.matchAll(MCP_TOOL)) {
      const args = m[1] ?? '';
      if (!/\bpeerId\b/.test(args) && !WAITS.test(args)) found.push({ line: i + 1, text: raw.trim() });
    }
  });
  return found;
}

/**
 * The triggers that need no wait: the file, a text of the line that names the site, how many sites it covers, and why a wait changes nothing.
 * Each is a site's own reason, not a general one.
 */
const WAIVERS = [
  {
    file: 'testing/integration/notify.test.js', needle: "post(INSTANCES.a, token, `/api/networks/${networkId}/sync`", count: 1,
    reason: 'it polls sync-history until the cycle has a record, so it asserts the cycle ran, never an absence',
  },
  {
    file: 'testing/integration/notify.test.js', needle: "post(INSTANCES.a, '', `/api/networks/${networkId}/sync`", count: 1,
    reason: 'no token: it is refused 401 before any cycle can run',
  },
  {
    file: 'testing/integration/sync-doors.test.js', needle: '${MISSING_NET}/sync', count: 2,
    reason: 'the network does not exist (404) or the caller has no token (401): refused before any cycle runs',
  },
  {
    file: 'testing/integration/sync-doors.test.js', needle: "tokenA, `/api/networks/${networkId}/sync`", count: 1,
    reason: 'it reads the fire-and-forget answer itself (`ok`, `triggered`, the echoed network), which is what `wait=true` replaces',
  },
];

/** The unwaited triggers of every integration file that no waiver covers, as `file:line  text`, and the waivers that cover other than they say. */
export function syncTriggerProblems(files, waivers = WAIVERS) {
  const problems = [];
  const used = waivers.map(() => 0);
  for (const { file, text } of files) {
    for (const t of unwaitedSyncTriggers(text)) {
      const i = waivers.findIndex(w => w.file === file && t.text.includes(w.needle));
      if (i >= 0) used[i]++;
      else problems.push(`${file}:${t.line}  triggers a sync without wait=true: ${t.text}`);
    }
  }
  waivers.forEach((w, i) => {
    if (used[i] !== w.count) problems.push(`the waiver for ${w.file} (${w.needle}) covers ${used[i]} site(s), not the ${w.count} it names`);
  });
  return problems;
}

describe('an integration test that triggers a sync waits for the cycle', () => {
  it('the rule flags a trigger without wait=true, and not one with it, the peer door or the history door', () => {
    const planted = [
      "const a = await post(INSTANCES.a, token, `/api/networks/${n}/sync`, {});",
      "const b = await post(INSTANCES.a, token, `/api/networks/${n}/sync?wait=true`, {});",
      "const c = await post(INSTANCES.a, token, `/api/networks/peers/${p}/sync`, {});",
      "const d = await get(INSTANCES.a, token, `/api/networks/${n}/sync-history?limit=5`);",
      "const e = await post(INSTANCES.a, token, `/api/networks/${n}/sync?note=x`, {});",
      "const f = await post(INSTANCES.a, token, '/api/networks/net-1/sync', {});",
      "const g = await post(INSTANCES.a, token, `/api/networks/${n}/sync?wait=false`, {});",
      ' * `POST /api/networks/:id/sync` is the network door',
      "// post(INSTANCES.a, token, `/api/networks/${n}/sync`, {});",
      'await triggerSync(INSTANCES.a, tokenA, networkId);',
      'await triggerSync(INSTANCES.a, tokenA, networkId, { wait: true });',
      "const r = await session.callTool('network_sync', {});",
      "const r = await session.callTool('network_sync');",
      "const r = await session.callTool('network_sync', { wait: false });",
      "const r = await session.callTool('network_sync', { wait: true });",
      "const r = await session.callTool('network_sync', { peerId: FAKE_PEER_ID });",
      'import { triggerSync, waitFor } from "../sync/helpers.js";',
    ].join('\n');
    assert.deepEqual(unwaitedSyncTriggers(planted).map(t => t.line), [1, 5, 6, 7, 10, 12, 13, 14]);
  });

  it('a planted file with an unwaited trigger and no waiver is a problem; a waiver that covers nothing is one too', () => {
    const file = 'testing/integration/planted.test.js';
    const text = "await post(INSTANCES.a, token, `/api/networks/${n}/sync`, {});";
    assert.equal(syncTriggerProblems([{ file, text }], []).length, 1);
    const waiver = { file, needle: 'INSTANCES.a, token', count: 1, reason: 'planted' };
    assert.deepEqual(syncTriggerProblems([{ file, text }], [waiver]), []);
    assert.equal(syncTriggerProblems([{ file, text: 'nothing' }], [waiver]).length, 1, 'a waiver over no site passed');
  });

  it('every trigger under testing/integration waits, or is waived with its reason', () => {
    const files = trackedTestFiles({ dirs: ['testing/integration'], floor: 20 })
      .map(file => ({ file, text: readFileSync(join(REPO_ROOT, file), 'utf8') }));
    assert.deepEqual(syncTriggerProblems(files), []);
    assert.ok(WAIVERS.every(w => w.reason.length > 20), 'a waiver names no reason');
  });
});
