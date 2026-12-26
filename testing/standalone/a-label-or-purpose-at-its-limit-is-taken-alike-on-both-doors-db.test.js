/**
 * A space's label and purpose have one limit on REST and MCP, counted in characters: an emoji is one.
 *
 * ## What it holds
 *
 * - A label of 200 emoji and a purpose of `SPACE_PURPOSE_MAX` emoji are taken by `PATCH /api/spaces/:id` and by the tool `update_space`, and
 *   the space then holds the whole text.
 * - One emoji more is refused on both, and the space keeps what it had.
 * - The instructions an MCP client reads at its handshake name the space by the whole label.
 *
 * ## What it prevents
 *
 * The tool's schema counts characters. A check of its own behind that schema which counts an emoji as two refuses a text that REST stores,
 * so a purpose written by one door could not be written again by the other.
 *
 * Run: node --test testing/standalone/a-label-or-purpose-at-its-limit-is-taken-alike-on-both-doors-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openViewDoors } from './_view-doors.mjs';

const skip = await mongoSkipReason();
const SPACE = 'textlimitspace';
const GRIN = '\u{1F600}';
const LABEL_MAX = 200;

describe('a label or purpose at its limit is taken alike on both doors (real routes, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, admin, purposeMax;
  before(async () => {
    // The door sets CONFIG_PATH, and every server module reads it as it loads: the door comes first.
    d = await openViewDoors({ suite: 'text_limit', spaces: [SPACE] });
    ({ SPACE_PURPOSE_MAX: purposeMax } = await import('../../server/dist/spaces/_shared.js'));
    admin = await d.mint('text-limit-admin', {}, { admin: true });
  });
  after(async () => { await d?.close(); });

  const held = () => {
    const space = d.loader.getConfig().spaces.find(s => s.id === SPACE);
    return { label: space.label, purpose: space.meta?.purpose };
  };

  /** Each door: set `label` or `purpose`; was it refused, and in which words. */
  const doors = {
    'PATCH /api/spaces/:id': async (field, text) => {
      const a = await d.rest(admin.key, 'PATCH', `/api/spaces/${SPACE}`, field === 'label' ? { label: text } : { meta: { purpose: text } });
      return { refused: a.status >= 400, text: a.text };
    },
    'MCP update_space': async (field, text) => {
      const a = await d.mcp(admin.key, 'update_space', { space: SPACE, [field]: text });
      return { refused: a.isError, text: a.text };
    },
  };

  for (const [door, set] of Object.entries(doors)) {
    for (const field of ['label', 'purpose']) {
      it(`${door}: a ${field} of as many emoji as the limit is stored whole, and one more is refused`, async () => {
        const max = field === 'label' ? LABEL_MAX : purposeMax;
        const first = await set(field, `before ${door}`);
        assert.equal(first.refused, false, first.text.slice(0, 300));

        const over = await set(field, GRIN.repeat(max + 1));
        assert.equal(over.refused, true, `${max + 1} characters were taken`);
        assert.equal(held()[field], `before ${door}`, 'a refused update changed the space');

        const at = await set(field, GRIN.repeat(max));
        assert.equal(at.refused, false, `${max} characters were refused: ${at.text.slice(0, 300)}`);
        assert.equal(held()[field], GRIN.repeat(max), 'the space does not hold the text as it was sent');
      });
    }
  }

  it('the instructions at the MCP handshake name the space by the whole label', async () => {
    const label = GRIN.repeat(LABEL_MAX);
    const set = await doors['PATCH /api/spaces/:id']('label', label);
    assert.equal(set.refused, false, set.text.slice(0, 300));
    const init = await d.rpc(admin.key, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'label-reader', version: '1' } });
    const said = String(init.result?.result?.instructions ?? '');
    assert.ok(said.includes(`${SPACE} ("${label}")`), `the label is not there whole: ${said.slice(0, 300)}`);
  });
});
