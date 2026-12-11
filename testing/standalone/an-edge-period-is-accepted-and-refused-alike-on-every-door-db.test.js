/**
 * An edge's period (`validFrom`, `validUntil`) is accepted, normalised and refused alike on every door that writes an edge (Q-877, bundle-325 A1).
 *
 * ## The rule
 *
 * Every door takes the two fields in the ISO 8601 forms (a year, a month, a day, a date-time with its offset) and the edge stores each as one
 * fixed-width UTC instant; a date-only `validUntil` is the first instant after it (`"2023"` holds through 2023: `2024-01-01T00:00:00.000Z`). A bound
 * that is no instant is refused naming its field, and `validFrom >= validUntil` is refused naming both, whether both came in one write or one of
 * them is the stored edge's. Nothing refused is stored. `update_edge` sets either and clears either with `deleteFields`.
 *
 * ## The doors, because each is a place to forget
 *
 * REST `POST` / `PATCH /api/brain/spaces/:spaceId/edges`, MCP `save_edge` / `update_edge`, and the tool route `POST /api/<tool>`; a converge
 * (`save_edge` of a stored triplet) judged against the stored bound; an edge written inline with a record (`save_entity`'s `edges`); and `save_bulk`
 * on REST and MCP, top-level edges and edges inline in an entity item.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-edge-period-is-accepted-and-refused-alike-on-every-door-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  skip, S, DOORS, uniq, fmt, door, openUnknownFieldDoors, closeUnknownFieldDoors, cleanSpace, ask, seed, snapshot, http_, mcpCall,
} from './_unknown-field-doors.mjs';

/** Each accepted form a caller sends, and what the edge stores, as a start and as an end. */
const FORMS = [
  ['2021', '2021-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z'],
  ['2021-03', '2021-03-01T00:00:00.000Z', '2021-04-01T00:00:00.000Z'],
  ['2021-03-15', '2021-03-15T00:00:00.000Z', '2021-03-16T00:00:00.000Z'],
  ['2021-03-15T09:30:00+01:00', '2021-03-15T08:30:00.000Z', '2021-03-15T08:30:00.000Z'],
  ['2021-03-15T09:30:00.250Z', '2021-03-15T09:30:00.250Z', '2021-03-15T09:30:00.250Z'],
];
const label = () => uniq('works_at').replace(/\s+/g, '_');
const edgeById = (id) => door.mongo.col(`${S}_edges`).findOne({ _id: id });
/**
 * Q-879: the start of an edge's period is part of its identity, so `update_edge` changing or removing it moves the edge onto another id (a
 * re-key). The seeded edge is followed by its ends and label, which no other edge of the case shares: `now()` is the row, `id()` its current id.
 */
const following = async (seededId) => {
  const { from, to, label: l } = await edgeById(seededId);
  const now = () => door.mongo.col(`${S}_edges`).findOne({ from, to, label: l });
  return { now, id: async () => (await now())?._id ?? seededId };
};
const edgeByLabel = (l) => door.mongo.col(`${S}_edges`).findOne({ label: l });
const create = async (body) => ({
  rest: { method: 'POST', url: `/api/brain/spaces/${S}/edges`, body: JSON.stringify(body) },
  tool: { name: 'save_edge', args: { space: S, ...body } },
});
const patch = (id, body) => ({
  rest: { method: 'PATCH', url: `/api/brain/spaces/${S}/edges/${id}`, body: JSON.stringify(body) },
  tool: { name: 'update_edge', args: { space: S, id, ...body } },
});
const ends = async () => ({ from: await seed('entity'), to: await seed('entity') });
/** A refusal as every door words it: refused, and the sentence names each of `fields` in backticks. */
const refusalProblem = (which, a, fields) => {
  if (!a.refused) return `${which}: expected a refusal, got ${a.status}: ${a.text.slice(0, 200)}`;
  if (a.status !== undefined && a.status >= 500) return `${which}: refused as a server fault ${a.status}: ${a.text.slice(0, 200)}`;
  const missing = fields.filter(f => !a.text.includes(`\`${f}\``) && !a.text.includes(f));
  return missing.length > 0 ? `${which}: the refusal does not name ${missing.join(', ')}: ${a.text.slice(0, 240)}` : null;
};

describe('an edge period is accepted and refused alike on every door (Q-877)', { skip }, () => {
  before(() => openUnknownFieldDoors('b325-edge-period'));
  beforeEach(cleanSpace);
  after(closeUnknownFieldDoors);

  for (const [sent, asStart, asEnd] of FORMS) {
    it(`create: ${sent} is stored as ${asStart} in validFrom and ${asEnd} in validUntil, on every door`, async () => {
      const failures = [];
      for (const which of DOORS) {
        const l = label();
        const a = await ask(which, await create({ ...(await ends()), label: l, validFrom: sent }));
        if (a.refused) { failures.push(`${which} validFrom: refused ${a.status}: ${a.text.slice(0, 200)}`); continue; }
        const stored = await edgeByLabel(l);
        if (stored?.validFrom !== asStart) failures.push(`${which}: validFrom ${sent} stored as ${fmt(stored?.validFrom)}, not ${asStart}`);
        if (stored && 'validUntil' in stored) failures.push(`${which}: an unsent validUntil was stored as ${fmt(stored.validUntil)}`);
        const l2 = label();
        const b = await ask(which, await create({ ...(await ends()), label: l2, validUntil: sent }));
        if (b.refused) { failures.push(`${which} validUntil: refused ${b.status}: ${b.text.slice(0, 200)}`); continue; }
        const stored2 = await edgeByLabel(l2);
        if (stored2?.validUntil !== asEnd) failures.push(`${which}: validUntil ${sent} stored as ${fmt(stored2?.validUntil)}, not ${asEnd}`);
      }
      assert.deepEqual(failures, [], 'every door stores an edge period as one fixed-width UTC instant, a date-only end as the instant after it');
    });
  }

  for (const [why, body, fields] of [
    ['an unparseable validFrom', { validFrom: 'last spring' }, ['validFrom']],
    ['a validUntil with no offset', { validUntil: '2021-03-15T09:30:00' }, ['validUntil']],
    ['an impossible day', { validFrom: '2021-02-29' }, ['validFrom']],
    ['validFrom after validUntil', { validFrom: '2024', validUntil: '2023' }, ['validFrom', 'validUntil']],
    ['validFrom equal to validUntil', { validFrom: '2023-06-01T00:00:00Z', validUntil: '2023-06-01T02:00:00+02:00' }, ['validFrom', 'validUntil']],
  ]) {
    it(`create: ${why} is refused naming ${fields.join(' and ')}, and nothing is stored, on every door`, async () => {
      const failures = [];
      for (const which of DOORS) {
        const l = label();
        const req = await create({ ...(await ends()), label: l, ...body });
        const was = await snapshot();
        const a = await ask(which, req);
        const p = refusalProblem(which, a, fields);
        if (p) failures.push(p);
        if (await snapshot() !== was) failures.push(`${which}: a refused write changed the store`);
      }
      assert.deepEqual(failures, [], `${why} is refused on every door, naming the field`);
    });
  }

  it('converge: save_edge of a stored triplet is judged against the stored bound, on every door', async () => {
    const failures = [];
    for (const which of DOORS) {
      const e = { ...(await ends()), label: label() };
      const first = await ask(which, await create({ ...e, validFrom: '2022' }));
      if (first.refused) { failures.push(`${which}: the first write was refused: ${first.text.slice(0, 200)}`); continue; }
      const was = await snapshot();
      // Q-879: the start is part of the identity, so a write that lands on the stored edge restates it.
      const p = refusalProblem(which, await ask(which, await create({ ...e, validFrom: '2022', validUntil: '2021' })), ['validFrom', 'validUntil']);
      if (p) failures.push(`converge ${p}`);
      if (await snapshot() !== was) failures.push(`${which}: a refused converge changed the store`);
      const ok = await ask(which, await create({ ...e, validFrom: '2022', validUntil: '2023' }));
      if (ok.refused) { failures.push(`${which}: a converge closing the period was refused: ${ok.text.slice(0, 200)}`); continue; }
      const stored = await edgeByLabel(e.label);
      if (stored?.validFrom !== '2022-01-01T00:00:00.000Z' || stored?.validUntil !== '2024-01-01T00:00:00.000Z') {
        failures.push(`${which}: the converged edge holds ${fmt([stored?.validFrom, stored?.validUntil])}`);
      }
    }
    assert.deepEqual(failures, [], 'a converge keeps the stored bound and is refused when it would invert the period');
  });

  it('update: sets each bound normalised, refuses one that inverts the stored period naming both, and clears either with deleteFields, on every door', async () => {
    const failures = [];
    for (const which of DOORS) {
      const edge = await following(await seed('edge'));
      const set = await ask(which, patch(await edge.id(), { validFrom: '2021-03', validUntil: '2023' }));
      if (set.refused) { failures.push(`${which}: setting the period was refused: ${set.text.slice(0, 200)}`); continue; }
      let stored = await edge.now();
      if (stored?.validFrom !== '2021-03-01T00:00:00.000Z' || stored?.validUntil !== '2024-01-01T00:00:00.000Z') {
        failures.push(`${which}: the patched period is ${fmt([stored?.validFrom, stored?.validUntil])}`);
      }
      const was = await snapshot();
      const p = refusalProblem(which, await ask(which, patch(await edge.id(), { validUntil: '2020' })), ['validFrom', 'validUntil']);
      if (p) failures.push(`inverting ${p}`);
      const bad = refusalProblem(which, await ask(which, patch(await edge.id(), { validFrom: 'soon' })), ['validFrom']);
      if (bad) failures.push(`unparseable ${bad}`);
      if (await snapshot() !== was) failures.push(`${which}: a refused patch changed the store`);
      const cleared = await ask(which, patch(await edge.id(), { deleteFields: ['validFrom'] }));
      if (cleared.refused) { failures.push(`${which}: clearing validFrom was refused: ${cleared.text.slice(0, 200)}`); continue; }
      stored = await edge.now();
      if (!stored || 'validFrom' in stored || stored.validUntil !== '2024-01-01T00:00:00.000Z') {
        failures.push(`${which}: after clearing validFrom the edge holds ${fmt([stored?.validFrom, stored?.validUntil])}`);
      }
      const both = await ask(which, patch(await edge.id(), { deleteFields: ['validUntil'] }));
      if (both.refused) { failures.push(`${which}: clearing validUntil was refused: ${both.text.slice(0, 200)}`); continue; }
      stored = await edge.now();
      if (!stored || 'validUntil' in stored) failures.push(`${which}: validUntil survived its deleteFields: ${fmt(stored?.validUntil)}`);
    }
    assert.deepEqual(failures, [], 'update_edge and PATCH set, refuse and clear an edge period alike');
  });

  it('update: a bound sent and removed in one request is removed, the deletion winning as it does for every field, on every door', async () => {
    const failures = [];
    for (const which of DOORS) {
      const edge = await following(await seed('edge'));
      const set = await ask(which, patch(await edge.id(), { validFrom: '2021', validUntil: '2023' }));
      if (set.refused) { failures.push(`${which}: setting the period was refused: ${set.text.slice(0, 200)}`); continue; }
      const both = await ask(which, patch(await edge.id(), { validFrom: '2022', deleteFields: ['validFrom'] }));
      if (both.refused) { failures.push(`${which}: a bound sent and removed was refused: ${both.text.slice(0, 200)}`); continue; }
      const stored = await edge.now();
      if (!stored || 'validFrom' in stored || stored.validUntil !== '2024-01-01T00:00:00.000Z') {
        failures.push(`${which}: after sending and removing validFrom the edge holds ${fmt([stored?.validFrom, stored?.validUntil])}`);
      }
    }
    assert.deepEqual(failures, [], 'deleteFields wins over a value for the same period bound, as it does for tags');
  });

  it('inline: an edge written with a record takes its period normalised, and refuses a bad one with the record, on every door', async () => {
    const failures = [];
    for (const which of DOORS) {
      const to = await seed('entity');
      const l = label();
      const body = { name: uniq('Ada'), type: 'person', edges: [{ to, label: l, validFrom: '2020', validUntil: '2023' }] };
      const a = await ask(which, {
        rest: { method: 'POST', url: `/api/brain/spaces/${S}/entities`, body: JSON.stringify(body) },
        tool: { name: 'save_entity', args: { space: S, ...body } },
      });
      if (a.refused) { failures.push(`${which}: refused ${a.status}: ${a.text.slice(0, 200)}`); continue; }
      const stored = await edgeByLabel(l);
      if (stored?.validFrom !== '2020-01-01T00:00:00.000Z' || stored?.validUntil !== '2024-01-01T00:00:00.000Z') {
        failures.push(`${which}: the inline edge holds ${fmt([stored?.validFrom, stored?.validUntil])}`);
      }
      const badBody = { name: uniq('Ada'), type: 'person', edges: [{ to, label: label(), validFrom: '2024', validUntil: '2023' }] };
      const was = await snapshot();
      const b = await ask(which, {
        rest: { method: 'POST', url: `/api/brain/spaces/${S}/entities`, body: JSON.stringify(badBody) },
        tool: { name: 'save_entity', args: { space: S, ...badBody } },
      });
      const p = refusalProblem(which, b, ['validFrom', 'validUntil']);
      if (p) failures.push(`inline ${p}`);
      if (await snapshot() !== was) failures.push(`${which}: a refused inline edge left the record or the edge stored`);
    }
    assert.deepEqual(failures, [], 'an inline edge takes and refuses a period as save_edge does');
  });

  it('bulk: top-level and inline edges take their period normalised and refuse a bad one per item, on REST and MCP', async () => {
    const failures = [];
    for (const which of ['rest', 'mcp']) {
      const { from, to } = await ends();
      const [top, inline, badTop, badInline] = [label(), label(), label(), label()];
      const body = {
        edges: [
          { from, to, label: top, validFrom: '2021-03-15T09:30:00+01:00', validUntil: '2023' },
          { from, to, label: badTop, validFrom: 'whenever' },
        ],
        entities: [
          { name: uniq('Grace'), type: 'person', edges: [{ to, label: inline, validUntil: '2022-06' }] },
          { name: uniq('Linus'), type: 'person', edges: [{ to, label: badInline, validFrom: '2024', validUntil: '2023' }] },
        ],
      };
      const answer = which === 'rest'
        ? await http_('POST', `/api/brain/spaces/${S}/bulk`, body).then(r => ({ status: r.status, data: r.body, text: r.text }))
        : await mcpCall('save_bulk', { space: S, ...body }).then(o => ({ status: o.status, data: o.sc, text: o.text }));
      const stored = await edgeByLabel(top);
      if (stored?.validFrom !== '2021-03-15T08:30:00.000Z' || stored?.validUntil !== '2024-01-01T00:00:00.000Z') {
        failures.push(`${which}: the top-level edge holds ${fmt([stored?.validFrom, stored?.validUntil])} (${answer.text.slice(0, 200)})`);
      }
      const storedInline = await edgeByLabel(inline);
      if (storedInline?.validUntil !== '2022-07-01T00:00:00.000Z') failures.push(`${which}: the inline edge holds validUntil ${fmt(storedInline?.validUntil)}`);
      if (await edgeByLabel(badTop)) failures.push(`${which}: the top-level edge with an unparseable validFrom was stored`);
      if (await edgeByLabel(badInline)) failures.push(`${which}: the inline edge with an inverted period was stored`);
      const errors = Array.isArray(answer.data?.errors) ? answer.data.errors : [];
      if (!errors.some(e => e.type === 'edge' && e.index === 1 && /validFrom/.test(e.reason))) {
        failures.push(`${which}: no item error names validFrom for edges[1]: ${fmt(errors)}`);
      }
      if (!errors.some(e => e.type === 'entity' && e.index === 1 && /validFrom/.test(e.reason) && /validUntil/.test(e.reason))) {
        failures.push(`${which}: no item error names both fields for entities[1]'s edge: ${fmt(errors)}`);
      }
    }
    assert.deepEqual(failures, [], 'save_bulk stores and refuses an edge period as save_edge does, top-level and inline');
  });

  it('a period that holds no instant is refused quoting the texts sent and how a date-only end is read, on every writer and door (Q-878)', async () => {
    // `validFrom: "2025", validUntil: "2024"`: the end is read as the first instant after it, 2025-01-01, the same as the start, so the refusal used to
    // print two equal instants to a caller who wrote two different years. The read path (`validBetween`) already quotes what was sent.
    const quotes = (which, a, sent, why) => {
      if (!a.refused) return `${which}: ${why}: expected a refusal, got ${a.status}: ${a.text.slice(0, 200)}`;
      const lost = sent.filter(t => !a.text.includes(JSON.stringify(t)) && !a.text.includes(`\\"${t}\\"`));
      if (lost.length > 0) return `${which}: ${why}: the refusal does not quote the text sent ${lost.join(', ')}: ${a.text.slice(0, 300)}`;
      if (!/first instant after/.test(a.text)) return `${which}: ${why}: the refusal does not say how a date-only end is read: ${a.text.slice(0, 300)}`;
      return null;
    };
    const failures = [];
    for (const which of DOORS) {
      const create_ = await ask(which, await create({ ...(await ends()), label: label(), validFrom: '2025', validUntil: '2024' }));
      failures.push(quotes(which, create_, ['2025', '2024'], 'create'));
      const to = await seed('entity');
      const inlineBody = { name: uniq('Ada'), type: 'person', edges: [{ to, label: label(), validFrom: '2025', validUntil: '2024' }] };
      const inline = await ask(which, {
        rest: { method: 'POST', url: `/api/brain/spaces/${S}/entities`, body: JSON.stringify(inlineBody) },
        tool: { name: 'save_entity', args: { space: S, ...inlineBody } },
      });
      failures.push(quotes(which, inline, ['2025', '2024'], 'inline'));
      // One bound stored, one sent: the sent text is quoted.
      const e = { ...(await ends()), label: label() };
      const first = await ask(which, await create({ ...e, validFrom: '2022' }));
      if (first.refused) { failures.push(`${which}: the first write was refused: ${first.text.slice(0, 200)}`); continue; }
      failures.push(quotes(which, await ask(which, await create({ ...e, validFrom: '2022', validUntil: '2021' })), ['2021'], 'converge'));
      const edge = await following(await seed('edge'));
      const set = await ask(which, patch(await edge.id(), { validFrom: '2022' }));
      if (set.refused) { failures.push(`${which}: setting validFrom was refused: ${set.text.slice(0, 200)}`); continue; }
      failures.push(quotes(which, await ask(which, patch(await edge.id(), { validUntil: '2021' })), ['2021'], 'update'));
      failures.push(quotes(which, await ask(which, patch(await edge.id(), { validFrom: '2030', validUntil: '2029' })), ['2030', '2029'], 'update both'));
    }
    assert.deepEqual(failures.filter(Boolean), [], 'every writer refuses a reversed period quoting what the caller sent');
  });

  it('a write that omits the start of a stored period is another edge on every door: a second, startless edge is stored (04f; Q-879 R6)', async () => {
    const failures = [];
    for (const which of DOORS) {
      const e = { ...(await ends()), label: label() };
      const first = await ask(which, await create({ ...e, validFrom: '2022', validUntil: '2023' }));
      if (first.refused) { failures.push(`${which}: the first write was refused: ${first.text.slice(0, 200)}`); continue; }
      const bare = await ask(which, await create({ ...e }));
      if (bare.refused) { failures.push(`${which}: the write without a start was refused: ${bare.text.slice(0, 200)}`); continue; }
      const rows = await door.mongo.col(`${S}_edges`).find({ from: e.from, to: e.to, label: e.label }).toArray();
      const starts = rows.map(r => r.validFrom ?? null);
      if (rows.length !== 2 || !starts.includes(null) || !starts.includes('2022-01-01T00:00:00.000Z')) failures.push(`${which}: the edges held are ${fmt(rows.map(r => [r._id, r.validFrom, r.validUntil]))}`);
    }
    assert.deepEqual(failures, [], 'omitting the start does not converge onto the stored period: it is the edge with no start');
  });

  it('bulk and inline: a converge onto a stored start is judged against the stored bound and refused per item naming both bounds, the store unchanged (Q-879 R6)', async () => {
    const failures = [];
    for (const which of ['rest', 'mcp']) {
      const { from, to } = await ends();
      const l = label();
      const stored = await ask('rest', await create({ from, to, label: l, validFrom: '2022' }));
      if (stored.refused) { failures.push(`${which}: the first write was refused: ${stored.text.slice(0, 200)}`); continue; }
      const was = await snapshot();
      const body = { edges: [{ from, to, label: l, validFrom: '2022', validUntil: '2021' }] };
      const answer = which === 'rest'
        ? await http_('POST', `/api/brain/spaces/${S}/bulk`, body).then(r => ({ status: r.status, data: r.body, text: r.text }))
        : await mcpCall('save_bulk', { space: S, ...body }).then(o => ({ status: o.status, data: o.sc, text: o.text }));
      const errors = Array.isArray(answer.data?.errors) ? answer.data.errors : [];
      if (!errors.some(e => e.type === 'edge' && e.index === 0 && /validFrom/.test(e.reason) && /validUntil/.test(e.reason))) {
        failures.push(`${which}: no item error names both bounds for the converging edge: ${fmt(errors)}`);
      }
      if (await snapshot() !== was) failures.push(`${which}: a refused converge in a bulk changed the store`);
      // Inline: the entity item carries an edge whose end is the stored edge's: converges onto it when the stored `from` is the item's own id.
      const item = { id: from, name: uniq('Ada'), type: 'person', edges: [{ to, label: l, validFrom: '2022', validUntil: '2021' }] };
      const inline = which === 'rest'
        ? await http_('POST', `/api/brain/spaces/${S}/bulk`, { entities: [item] }).then(r => ({ data: r.body, text: r.text }))
        : await mcpCall('save_bulk', { space: S, entities: [item] }).then(o => ({ data: o.sc, text: o.text }));
      const inlineErrors = Array.isArray(inline.data?.errors) ? inline.data.errors : [];
      if (!inlineErrors.some(e => /validFrom/.test(e.reason) && /validUntil/.test(e.reason))) failures.push(`${which}: no item error names both bounds for the inline converge: ${fmt(inlineErrors)}`);
      const stillStored = await edgeByLabel(l);
      if (stillStored?.validFrom !== '2022-01-01T00:00:00.000Z' || 'validUntil' in stillStored) failures.push(`${which}: the stored edge is ${fmt([stillStored?.validFrom, stillStored?.validUntil])}`);
    }
    assert.deepEqual(failures, [], 'a converge through the bulk and inline doors is refused like the single doors');
  });
});
