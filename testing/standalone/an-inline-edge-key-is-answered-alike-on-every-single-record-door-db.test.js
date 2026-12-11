/**
 * A key on an edge written INLINE with a single record is answered alike on REST and on MCP, and a retired name is refused by name on both (b451, Q-1104).
 *
 * ## The defect
 *
 * `POST /api/brain/spaces/S/entities` with `{ name, type, edges: [{ to, label, zz: 1 }] }` answered 201 and dropped `zz`, naming nothing, while MCP
 * `save_entity` answered 400 for the same body through the closed nested schema; and a RETIRED name on an inline edge (`entityIds`, `languages`) was
 * dropped by REST. A write door never drops a caller's key silently, and the top-level key of the same body is already warned about (or refused) by
 * the one judge, so the edges nested in a record are judged by that judge too.
 *
 * ## What is asserted, on the REST routes, the MCP tool and the tool route, for an entity, a fact and a chrono entry, on create and on update
 *
 * - `warn` (the default): the record and its edge are written, and ONE `unknown_field` row names the key as `edges[0].<key>`, `ignored`, with the same
 *   text on every door;
 * - `refuse`: the write is refused (400) with the row `not accepted`, and nothing is stored;
 * - a retired name on the inline edge is refused by its own sentence in either mode, and nothing is stored;
 * - a `suppressEmbeddings` that is not a boolean on an inline edge is a 400 in either mode, never coerced, and nothing is stored;
 * - the record's schema stamp on an inline edge (an echoed read) is not a key: no row, no refusal, the edge written without it;
 * - a key an inline edge takes is not unknown (the control, so the answer is not "everything is unknown").
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-inline-edge-key-is-answered-alike-on-every-single-record-door-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  skip, S, door, DOORS, uniq, fmt, FIXTURES, IGNORED, NOT_ACCEPTED,
  openUnknownFieldDoors, closeUnknownFieldDoors, cleanSpace, ask, requestOf, setMode, seed, snapshot, unknownRows,
} from './_unknown-field-doors.mjs';

/** A key no edge takes, far from every accepted key so it earns no near-miss hint. */
const KEY = 'zzNotAnEdgeKey';
const OPS = ['entity.create', 'entity.update', 'fact.create', 'fact.update', 'chrono.create', 'chrono.update'];
/** Retired names, one of each table: a link array, a reply-only field and the retired addressing field. */
const RETIRED_NAMES = ['entityIds', 'languages', 'targetSpace'];
const retiredWriteFieldHint = skip ? () => null : (await import('../../server/dist/brain/retired-write-fields.js')).retiredWriteFieldHint;
/** The record's own schema stamp: the one field a read reports that a write echoing it back must not be refused for. */
let STAMP = '';

describe('a key on an edge written inline with a record is answered alike on every door (b451)', { skip }, () => {
  before(async () => {
    await openUnknownFieldDoors('b451-inline-edge-key');
    // After the doors open: this module reads the config path the harness sets when they do.
    STAMP = (await import('../../server/dist/spaces/schema-stamp.js')).SCHEMA_FINGERPRINT_FIELD;
  });
  beforeEach(cleanSpace);
  after(closeUnknownFieldDoors);

  /** One write on every door, each on a fixture of its own: the answers, the snapshots around each, and the label each door's edge carries. */
  const onEveryDoor = async (op, edgeExtra) => {
    const out = [];
    for (const which of DOORS) {
      const fx = await FIXTURES[op]();
      const label = uniq('about').replace(/\s+/g, '_');
      const to = await seed('entity');
      const was = await snapshot();
      const a = await ask(which, requestOf(fx, { extra: { edges: [{ to, label, ...edgeExtra }] } }));
      out.push({ which, a, label, was, now: await snapshot() });
    }
    return out;
  };
  const edgeOf = (label) => door.mongo.col(`${S}_edges`).findOne({ label });

  for (const op of OPS) {
    it(`${op} in warn: the record and its edge are written and one row names edges[0].<key> as ignored, the same on every door`, async () => {
      setMode(S, 'absent');
      const failures = [];
      const reasons = {};
      for (const { which, a, label } of await onEveryDoor(op, { [KEY]: 1 })) {
        if (a.refused) { failures.push(`${which}: refused ${a.status}: ${a.error.slice(0, 160)}`); continue; }
        const rows = unknownRows(a.data);
        if (rows.length !== 1 || rows[0].field !== `edges[0].${KEY}` || !rows[0].reason.startsWith(IGNORED)) {
          failures.push(`${which}: expected one ignored row for edges[0].${KEY}, got ${fmt(a.data?.warnings)}`);
          continue;
        }
        reasons[which] = rows[0].reason;
        if (!await edgeOf(label)) failures.push(`${which}: the inline edge was not written`);
      }
      for (const which of DOORS) if (reasons[which] !== undefined && reasons[which] !== reasons.rest) failures.push(`${which} words the row ${fmt(reasons[which])}, REST ${fmt(reasons.rest)}`);
      assert.deepEqual(failures, [], 'a key an inline edge does not take is warned about like any other unknown key, on every door');
    });

    it(`${op} in refuse: a 400 with the row as not accepted, and nothing is stored, the same on every door`, async () => {
      setMode(S, 'refuse');
      const failures = [];
      try {
        for (const { which, a, label, was, now } of await onEveryDoor(op, { [KEY]: 1 })) {
          const rows = unknownRows(a.data);
          if (!a.refused || a.status !== 400) failures.push(`${which}: expected a 400, got ${a.status}: ${a.text.slice(0, 160)}`);
          if (rows.length !== 1 || rows[0].field !== `edges[0].${KEY}` || !rows[0].reason.startsWith(NOT_ACCEPTED) || 'value' in rows[0]) {
            failures.push(`${which}: expected one not-accepted row for edges[0].${KEY} with no value, got ${fmt(a.data?.warnings)}`);
          }
          if (now !== was) failures.push(`${which}: a refused write changed the store`);
          if (await edgeOf(label)) failures.push(`${which}: the edge of a refused write was stored`);
        }
      } finally { setMode(S, 'absent'); }
      assert.deepEqual(failures, [], 'under refuse a record carrying a key no inline edge takes is refused, on every door');
    });
  }

  for (const mode of ['absent', 'refuse']) {
    for (const name of RETIRED_NAMES) {
      it(`${mode}: a retired name (${name}) on an inline edge is refused by its own sentence on every door, and nothing is stored`, async () => {
        setMode(S, mode);
        const sentence = retiredWriteFieldHint(name);
        assert.ok(sentence, `${name} is no longer a retired name: re-anchor RETIRED_NAMES`);
        const failures = [];
        try {
          for (const op of ['entity.create', 'fact.update']) {
            for (const { which, a, label, was, now } of await onEveryDoor(op, { [name]: ['x'] })) {
              if (!a.refused || !a.error.includes(sentence.slice(0, 40))) failures.push(`${op} ${which}: expected the retired sentence for ${name}, got ${a.status}: ${a.text.slice(0, 200)}`);
              if (now !== was) failures.push(`${op} ${which}: a refused write changed the store`);
              if (await edgeOf(label)) failures.push(`${op} ${which}: the edge of a refused write was stored`);
            }
          }
        } finally { setMode(S, 'absent'); }
        assert.deepEqual(failures, [], 'a retired name is refused by name wherever an edge is written inline, not dropped');
      });
    }
  }

  for (const mode of ['absent', 'refuse']) {
    it(`${mode}: a non-boolean suppressEmbeddings on an inline edge is a 400 on every door, never coerced, and nothing is stored`, async () => {
      setMode(S, mode);
      const failures = [];
      try {
        for (const op of OPS) {
          for (const { which, a, label, was, now } of await onEveryDoor(op, { suppressEmbeddings: 'yes' })) {
            if (!a.refused || a.status !== 400 || !a.error.includes('suppressEmbeddings') || !/must be (a )?boolean/.test(a.error)) {
              // REST says "must be a boolean" (the one flag reader); MCP's published schema says "must be boolean".
              failures.push(`${op} ${which}: expected a 400 saying suppressEmbeddings must be a boolean, got ${a.status}: ${a.text.slice(0, 200)}`);
            }
            if (now !== was) failures.push(`${op} ${which}: a refused write changed the store`);
            if (await edgeOf(label)) failures.push(`${op} ${which}: the edge of a refused write was stored`);
          }
        }
      } finally { setMode(S, 'absent'); }
      assert.deepEqual(failures, [], 'a flag that is not a boolean is refused on an inline edge as on save_edge, not coerced or dropped');
    });
  }

  it('the schema stamp on an inline edge is not a key: no row, no refusal, the edge written without it, on every door', async () => {
    setMode(S, 'absent');
    const failures = [];
    for (const { which, a, label } of await onEveryDoor('entity.create', { [STAMP]: 'sha256:echoed' })) {
      if (a.refused) { failures.push(`${which}: refused ${a.status}: ${a.error.slice(0, 160)}`); continue; }
      if (unknownRows(a.data).length > 0) failures.push(`${which}: the stamp was named as an unknown key: ${fmt(a.data?.warnings)}`);
      const stored = await edgeOf(label);
      if (!stored) failures.push(`${which}: the inline edge was not written`);
      else if (stored[STAMP] === 'sha256:echoed') failures.push(`${which}: the echoed stamp was stored`);
    }
    assert.deepEqual(failures, [], 'a read-modify-write that echoes an edge back is answered like the record\'s own echoed stamp, on every door');
  });

  it('keys an inline edge takes are not unknown on any door (control: the answer is not "everything is unknown")', async () => {
    setMode(S, 'absent');
    const failures = [];
    for (const { which, a } of await onEveryDoor('entity.create', { weight: 0.5, type: 'causal', description: 'because', tags: ['t'], properties: { k: 'v' }, suppressEmbeddings: true })) {
      if (a.refused || unknownRows(a.data).length > 0) failures.push(`${which}: a well-formed inline edge drew ${fmt(a.data?.warnings)} (${a.status}): ${a.text.slice(0, 120)}`);
    }
    assert.deepEqual(failures, []);
  });
});
