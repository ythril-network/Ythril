/**
 * An edge's `type` is stored with its surrounding whitespace trimmed, on every door that writes an edge (Q-576).
 *
 * ## The rule
 *
 * `type` is free text, and a caller's `"  causal  "` is the type `causal`: every door stores it trimmed, so a filter on `type: "causal"` finds
 * the edge whichever door wrote it. Bundle-155 found that only the REST routes and `update_edge` trimmed, and wrote the difference into the
 * tool descriptions instead of removing it.
 *
 * ## The doors, because each is a place to forget
 *
 * REST `POST` / `PATCH /api/brain/spaces/:spaceId/edges`, MCP `save_edge` / `update_edge`, and the tool route `POST /api/<tool>`; a converge
 * (`save_edge` of a stored triplet); an edge written inline with a record (`save_entity`'s `edges`); and `save_bulk` on REST and MCP,
 * top-level edges and edges inline in an entity item.
 *
 * ## Seen red
 *
 * On 79b803db3 `save_edge`, the tool route's create, the converge, inline edges and both bulk doors store the type with its spaces.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-edge-type-is-trimmed-on-every-door-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  skip, S, DOORS, uniq, fmt, door, openUnknownFieldDoors, closeUnknownFieldDoors, cleanSpace, ask, seed, http_, mcpCall,
} from './_unknown-field-doors.mjs';

const SPACED = '  causal \t';
const TRIMMED = 'causal';
const label = () => uniq('cites').replace(/\s+/g, '_');
const edgeByLabel = (l) => door.mongo.col(`${S}_edges`).findOne({ label: l });
const ends = async () => ({ from: await seed('entity'), to: await seed('entity') });
const createReq = (body) => ({
  rest: { method: 'POST', url: `/api/brain/spaces/${S}/edges`, body: JSON.stringify(body) },
  tool: { name: 'save_edge', args: { space: S, ...body } },
});
const patchReq = (id, body) => ({
  rest: { method: 'PATCH', url: `/api/brain/spaces/${S}/edges/${id}`, body: JSON.stringify(body) },
  tool: { name: 'update_edge', args: { space: S, id, ...body } },
});
const entityReq = (body) => ({
  rest: { method: 'POST', url: `/api/brain/spaces/${S}/entities`, body: JSON.stringify(body) },
  tool: { name: 'save_entity', args: { space: S, ...body } },
});

describe('an edge type is trimmed on every door (Q-576)', { skip }, () => {
  before(() => openUnknownFieldDoors('b165-edge-type-trim'));
  beforeEach(cleanSpace);
  after(closeUnknownFieldDoors);

  it('create and converge: a spaced type is stored trimmed, on every door', async () => {
    const failures = [];
    for (const which of DOORS) {
      const l = label();
      const e = await ends();
      const a = await ask(which, createReq({ ...e, label: l, type: SPACED }));
      if (a.refused) { failures.push(`${which} create: refused ${a.status}: ${a.text.slice(0, 200)}`); continue; }
      const stored = await edgeByLabel(l);
      if (stored?.type !== TRIMMED) failures.push(`${which} create: type stored as ${fmt(stored?.type)}`);
      // The same triplet again converges onto the stored edge; its new type is trimmed too.
      const b = await ask(which, createReq({ ...e, label: l, type: '  attribution  ' }));
      if (b.refused) { failures.push(`${which} converge: refused ${b.status}: ${b.text.slice(0, 200)}`); continue; }
      const again = await edgeByLabel(l);
      if (again?.type !== 'attribution') failures.push(`${which} converge: type stored as ${fmt(again?.type)}`);
    }
    assert.deepEqual(failures, [], 'every door that creates or converges an edge stores its type trimmed');
  });

  it('update: a spaced type is stored trimmed, on every door', async () => {
    const failures = [];
    for (const which of DOORS) {
      const l = label();
      const made = await http_('POST', `/api/brain/spaces/${S}/edges`, { ...(await ends()), label: l });
      assert.ok(made.status < 300, `seeding an edge answered ${made.status}: ${made.text}`);
      const a = await ask(which, patchReq(made.body._id, { type: SPACED }));
      if (a.refused) { failures.push(`${which}: refused ${a.status}: ${a.text.slice(0, 200)}`); continue; }
      const stored = await edgeByLabel(l);
      if (stored?.type !== TRIMMED) failures.push(`${which}: type stored as ${fmt(stored?.type)}`);
    }
    assert.deepEqual(failures, [], 'every door that updates an edge stores its type trimmed');
  });

  it('inline: an edge written with a record stores its type trimmed, on every door', async () => {
    const failures = [];
    for (const which of DOORS) {
      const l = label();
      const a = await ask(which, entityReq({ name: uniq('Ada'), type: 'person', edges: [{ to: await seed('entity'), label: l, type: SPACED }] }));
      if (a.refused) { failures.push(`${which}: refused ${a.status}: ${a.text.slice(0, 200)}`); continue; }
      const stored = await edgeByLabel(l);
      if (stored?.type !== TRIMMED) failures.push(`${which}: the inline edge's type stored as ${fmt(stored?.type)}`);
    }
    assert.deepEqual(failures, [], 'an inline edge stores its type as save_edge does');
  });

  it('bulk: top-level and inline edges store their type trimmed, on REST and MCP', async () => {
    const failures = [];
    for (const which of ['rest', 'mcp']) {
      const { from, to } = await ends();
      const [top, inline] = [label(), label()];
      const body = {
        edges: [{ from, to, label: top, type: SPACED }],
        entities: [{ name: uniq('Grace'), type: 'person', edges: [{ to, label: inline, type: SPACED }] }],
      };
      const answer = which === 'rest'
        ? await http_('POST', `/api/brain/spaces/${S}/bulk`, body).then(r => ({ text: r.text }))
        : await mcpCall('save_bulk', { space: S, ...body }).then(o => ({ text: o.text }));
      const storedTop = await edgeByLabel(top);
      if (storedTop?.type !== TRIMMED) failures.push(`${which}: the top-level edge's type stored as ${fmt(storedTop?.type)} (${answer.text.slice(0, 160)})`);
      const storedInline = await edgeByLabel(inline);
      if (storedInline?.type !== TRIMMED) failures.push(`${which}: the inline edge's type stored as ${fmt(storedInline?.type)}`);
    }
    assert.deepEqual(failures, [], 'save_bulk stores an edge type trimmed, top-level and inline');
  });
});
