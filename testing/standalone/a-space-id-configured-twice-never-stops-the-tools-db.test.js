/**
 * An instance booted from a config.json that lists one space id twice still answers its tools: `tools/list` names the id once in every
 * `space` enum, and a `filter` call on it is answered (Q-1122, the incident this ticket was filed for).
 *
 * ## What it prevents
 *
 * The incident: config.json held one space twice (one row with a purpose, one without). Every tool schema carried the id twice in its
 * `space` enum, the validator could not be built from it, and every MCP tool call on the instance failed until the file was edited by hand.
 * The boot now keeps one row per id (`oneRowPerSpaceId`, `a-config-holding-a-space-id-twice-boots-with-one-row`), and the schema builders
 * name each id once whatever they are handed (`a-tool-schema-names-each-space-once`); this file holds the outcome on the real application
 * and its MCP endpoint (`_mounted-door.mjs`'s way in: `POST /mcp` with a minted token).
 *
 * ## Cases
 *
 *  1. `tools/list` for an instance admin: the `space` enum of `filter` names `dt-one` once and `dt-two` once.
 *  2. A `filter` call on `dt-one` is answered, not refused; one on `dt-two` too.
 *
 * Red at d03b04db8: the boot keeps both rows of `dt-one`, the enum names it twice, and the `filter` call fails on the schema.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-space-id-configured-twice-never-stops-the-tools-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mongoSkipReason, openTestMongo, closeTestMongo } from './_mongo-harness.mjs';
import { tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';
import { openMountedDoor } from './_mounted-door.mjs';

const skip = await mongoSkipReason();
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT', 'SKIP_SYNC_RATE_LIMIT']) process.env[k] = 'true';
const dir = tempInstanceDir('ythril-tools-repeat-q1122-');
const IDS = ['dt-one', 'dt-two'];

/** `tools/list` as `key`: the tools with their input schemas. */
async function listTools(url, key) {
  const r = await fetch(`${url}/mcp`, {
    method: 'POST', signal: AbortSignal.timeout(60_000),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  const raw = await r.text();
  const data = /^(?:event|data):/m.test(raw) ? raw.split('\n').find(l => l.startsWith('data:'))?.slice(5) ?? '{}' : raw;
  return { status: r.status, tools: JSON.parse(data).result?.tools ?? [] };
}

/** The enum a tool's `space` property offers, whether it is one string or a list of them. */
function spaceEnumOf(tool) {
  const s = tool.inputSchema?.properties?.space ?? {};
  return s.enum ?? s.oneOf?.find(b => Array.isArray(b.enum))?.enum ?? s.oneOf?.find(b => b.items?.enum)?.items?.enum;
}

describe('a space id configured twice never stops the tools', { skip }, () => {
  let door, admin, loader;
  before(async () => {
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
      instanceId: 'tools-repeat', instanceLabel: 'self', tokens: [], networks: [],
      spaces: [
        { id: 'dt-one', label: 'One', folders: [], meta: { purpose: 'the row with a purpose', suppressEmbeddings: true } },
        { id: 'dt-two', label: 'Two', folders: [], meta: { suppressEmbeddings: true } },
        { id: 'dt-one', label: 'One again', folders: [], meta: { suppressEmbeddings: true } },
      ],
    }, null, 2), { mode: 0o600 });
    await openTestMongo('dupspacetools');
    loader = await import('../../server/dist/config/loader.js');
    loader.loadConfig();
    const { initSpace } = await import('../../server/dist/spaces/lifecycle.js');
    for (const id of IDS) await initSpace(id);
    door = await openMountedDoor();
    admin = await door.mint('tools-repeat-admin', 'admin');
  });
  after(async () => {
    await door?.close();
    await loader?.flushConfig();
    await closeTestMongo();
    removeInstanceDir(dir);
  });

  it('1. tools/list names each configured id once in the filter tool\'s space enum', async () => {
    const { status, tools } = await listTools(door.url, admin.key);
    assert.equal(status, 200, `tools/list was answered ${status}`);
    const filter = tools.find(t => t.name === 'filter');
    assert.ok(filter, `tools/list offers no filter tool: ${tools.map(t => t.name).join(', ')}`);
    const e = spaceEnumOf(filter);
    assert.ok(Array.isArray(e), `the filter tool's space has no enum: ${JSON.stringify(filter.inputSchema?.properties?.space)}`);
    assert.deepEqual([...e].sort(), IDS, `the filter tool's space enum: ${JSON.stringify(e)}`);
  });

  it('2. a filter call on the id configured twice is answered, and one on the other id too', async () => {
    for (const id of IDS) {
      const r = await door.mcp(admin.key, 'filter', { space: id, collection: 'entities', limit: 5 });
      assert.equal(r.isError, false, `filter on ${id} was refused: ${r.text.slice(0, 400)}`);
    }
  });
});
