/**
 * A key on an edge nested in a bulk item's `edges[]` is answered ALIKE on every door, and `suppressEmbeddings` on one is honoured (b451, Q-1104).
 *
 * ## The defect
 *
 * A cloud bench sent `suppressEmbeddings` on each nested edge of a bulk write. `POST /bulk` answered success with no warning, dropped the
 * key, and queued the edge embeds the caller had asked to skip. A bulk item's TOP-LEVEL keys are judged against the item schema
 * (`brain/bulk-unknown-fields.ts`, Q-320); the keys of an edge nested in an item were judged by nothing, so a key a nested edge does not take
 * was neither warned nor refused, and one it should take was dropped. A key is warned or refused, never silently dropped.
 *
 * ## What is asserted, on `POST /bulk`, the MCP `save_bulk` and the tool route
 *
 * - `warn` (the default): the item is written, and ONE `unknown_field` row of the item names the key as `edges[0].<key>`;
 * - `refuse`: the item is rejected with that row, and neither the record nor the edge is written;
 * - every door gives the same row text, so the three are held to one reference answer, never to each other alone;
 * - `suppressEmbeddings: true` on a nested edge is accepted (no unknown row), the stored edge carries the flag and NO vector, and no embed job is
 *   queued for it, while a sibling edge without the key is embedded (the control, so "no vector" is not "nothing embeds here");
 * - a `suppressEmbeddings` that is not a boolean on a nested edge rejects the item in either mode, and nothing is written.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-bulk-items-nested-edge-key-is-answered-alike-on-both-doors-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  skip, S, EMBED_SPACE, DIMS, door, DOORS, uniq, fmt,
  openUnknownFieldDoors, closeUnknownFieldDoors, cleanSpace, http_, ask, setMode, seed,
} from './_unknown-field-doors.mjs';

/** A key no edge takes, far from every accepted key so it earns no near-miss hint. */
const NESTED_UNKNOWN = 'zzNotAnEdgeKey';
const retiredWriteFieldHint = skip ? () => null : (await import('../../server/dist/brain/retired-write-fields.js')).retiredWriteFieldHint;
/** The record's own schema stamp: the one field a read reports that a write echoing it back must not be refused for. */
let STAMP = '';

const bulkOn = (which, space, body) => which === 'rest'
  ? ask('rest', { rest: { method: 'POST', url: `/api/brain/spaces/${space}/bulk`, body: JSON.stringify(body) } })
  : ask(which, { tool: { name: 'save_bulk', args: { space, ...body } } });
const rowsOf = (a) => (a.data?.errors ?? []).filter(e => String(e.reason).startsWith('unknown_field'));

describe('a key on an edge nested in a bulk item is answered alike on every door (b451)', { skip }, () => {
  before(async () => {
    await openUnknownFieldDoors('b451-nested-edge-key');
    // After the doors open: this module reads the config path the harness sets when they do.
    STAMP = (await import('../../server/dist/spaces/schema-stamp.js')).SCHEMA_FINGERPRINT_FIELD;
  });
  beforeEach(cleanSpace);
  after(closeUnknownFieldDoors);

  /** A bulk body of one fact carrying one nested edge to an entity that exists, the edge carrying `extra`. */
  const bodyOf = async (label, extra) => ({
    facts: [{ fact: uniq('nested'), edges: [{ to: await seed('entity'), label, ...extra }] }],
  });

  it('warn: the item is written and one row names the nested key as edges[0].<key>, the same on every door', async () => {
    setMode(S, 'absent');
    const failures = [];
    const reasons = {};
    for (const which of DOORS) {
      const label = uniq('about').replace(/\s+/g, '_');
      const a = await bulkOn(which, S, await bodyOf(label, { [NESTED_UNKNOWN]: 1 }));
      const rows = rowsOf(a).filter(r => r.type === 'fact' && r.index === 0);
      if (a.refused) { failures.push(`${which}: refused ${a.status}: ${a.error.slice(0, 160)}`); continue; }
      if (rows.length !== 1) { failures.push(`${which}: expected one unknown_field row for the item, got ${fmt(rowsOf(a))}`); continue; }
      reasons[which] = rows[0].reason;
      if (!rows[0].reason.includes(`edges[0].${NESTED_UNKNOWN}`)) failures.push(`${which}: the row does not name edges[0].${NESTED_UNKNOWN}: ${fmt(rows[0].reason)}`);
      if (!rows[0].reason.includes('ignored')) failures.push(`${which}: a written item's key is not said to be ignored: ${fmt(rows[0].reason)}`);
      if (a.data?.inserted?.facts !== 1) failures.push(`${which}: the item was not written: ${fmt(a.data?.inserted)}`);
      if (!await door.mongo.col(`${S}_edges`).findOne({ label })) failures.push(`${which}: the nested edge was not written`);
    }
    for (const which of DOORS) {
      if (reasons[which] !== undefined && reasons[which] !== reasons.rest) failures.push(`${which} words the row ${fmt(reasons[which])}, REST ${fmt(reasons.rest)}`);
    }
    assert.deepEqual(failures, [], 'a key a nested edge does not take is warned about like any other unknown key, on every door');
  });

  it('refuse: the item is rejected with that row and neither the record nor its edge is written, the same on every door', async () => {
    setMode(S, 'refuse');
    const failures = [];
    try {
      for (const which of DOORS) {
        const label = uniq('about').replace(/\s+/g, '_');
        const a = await bulkOn(which, S, await bodyOf(label, { [NESTED_UNKNOWN]: 1 }));
        const rows = rowsOf(a).filter(r => r.type === 'fact' && r.index === 0);
        if (rows.length !== 1 || !rows[0].reason.includes(`edges[0].${NESTED_UNKNOWN}`) || !rows[0].reason.includes('not accepted')) {
          failures.push(`${which}: expected one "not accepted" row naming edges[0].${NESTED_UNKNOWN}, got ${fmt(a.data?.errors)} (${a.status})`);
        }
        if (a.data?.inserted?.facts) failures.push(`${which}: the refused item was written: ${fmt(a.data?.inserted)}`);
        if (await door.mongo.col(`${S}_edges`).findOne({ label })) failures.push(`${which}: the edge of a refused item was written`);
      }
    } finally { setMode(S, 'absent'); }
    assert.deepEqual(failures, [], 'under refuse an item carrying a key no nested edge takes is rejected, on every door');
  });

  it('a key a nested edge takes is not unknown on any door (control: the answer is not "everything is unknown")', async () => {
    setMode(S, 'absent');
    const failures = [];
    for (const which of DOORS) {
      const label = uniq('about').replace(/\s+/g, '_');
      const a = await bulkOn(which, S, await bodyOf(label, { weight: 0.5, type: 'causal', description: 'because', tags: ['t'], properties: { k: 'v' } }));
      if (a.refused || rowsOf(a).length > 0) failures.push(`${which}: a well-formed nested edge drew ${fmt(a.data?.errors)} (${a.status})`);
    }
    assert.deepEqual(failures, []);
  });

  for (const mode of ['absent', 'refuse']) {
    for (const name of ['languages', 'entityIds', 'targetSpace']) {
      it(`${mode}: a retired name (${name}) on a nested edge is refused by its own sentence, as the same name on the item is, and nothing is written, on every door`, async () => {
        setMode(S, mode);
        const sentence = retiredWriteFieldHint(name);
        assert.ok(sentence, `${name} is no longer a retired name: re-anchor the names of this case`);
        const failures = [];
        try {
          for (const which of DOORS) {
            const label = uniq('about').replace(/\s+/g, '_');
            const reference = await bulkOn(which, S, { facts: [{ fact: uniq('top'), [name]: ['x'] }] });
            const nested = await bulkOn(which, S, await bodyOf(label, { [name]: ['x'] }));
            if (!reference.refused || !reference.error.includes(sentence.slice(0, 40))) failures.push(`${which}: the reference (the name on the item) was not refused by its sentence: ${reference.status} ${reference.text.slice(0, 160)}`);
            if (!nested.refused || !nested.error.includes(sentence.slice(0, 40))) failures.push(`${which}: the name on a nested edge was not refused by its sentence: ${nested.status} ${nested.text.slice(0, 200)}`);
            if (nested.status !== reference.status) failures.push(`${which}: the nested answer is ${nested.status}, the item's is ${reference.status}`);
            if (await door.mongo.col(`${S}_edges`).findOne({ label })) failures.push(`${which}: the edge of a refused batch was written`);
            if (nested.data?.inserted?.facts) failures.push(`${which}: the refused batch wrote its fact: ${fmt(nested.data?.inserted)}`);
          }
        } finally { setMode(S, 'absent'); }
        assert.deepEqual(failures, [], 'a retired name is refused by name on a nested edge, not dropped');
      });
    }
  }

  for (const mode of ['absent', 'refuse']) {
    it(`${mode}: a non-boolean suppressEmbeddings on a nested edge rejects the item on every door, never coerced, and nothing is written`, async () => {
      setMode(S, mode);
      const failures = [];
      try {
        for (const which of DOORS) {
          const label = uniq('about').replace(/\s+/g, '_');
          const a = await bulkOn(which, S, await bodyOf(label, { suppressEmbeddings: 'yes' }));
          const said = JSON.stringify(a.data?.errors ?? a.error ?? '');
          if (!said.includes('suppressEmbeddings') || !/must be (a )?boolean/.test(said)) failures.push(`${which}: expected the item rejected as suppressEmbeddings must be a boolean, got ${a.status}: ${a.text.slice(0, 200)}`);
          if (a.data?.inserted?.facts) failures.push(`${which}: the rejected item was written: ${fmt(a.data?.inserted)}`);
          if (await door.mongo.col(`${S}_edges`).findOne({ label })) failures.push(`${which}: the edge of a rejected item was written`);
        }
      } finally { setMode(S, 'absent'); }
      assert.deepEqual(failures, [], 'a flag that is not a boolean is refused on a nested edge as on save_edge, not coerced or dropped');
    });
  }

  it('the schema stamp on a nested edge is not a key: no row, no refusal, the edge written without it, on every door', async () => {
    setMode(S, 'absent');
    const failures = [];
    for (const which of DOORS) {
      const label = uniq('about').replace(/\s+/g, '_');
      const a = await bulkOn(which, S, await bodyOf(label, { [STAMP]: 'sha256:echoed' }));
      if (a.refused || rowsOf(a).length > 0) { failures.push(`${which}: the stamp drew ${fmt(a.data?.errors)} (${a.status})`); continue; }
      const stored = await door.mongo.col(`${S}_edges`).findOne({ label });
      if (!stored) failures.push(`${which}: the nested edge was not written`);
      else if (stored[STAMP] === 'sha256:echoed') failures.push(`${which}: the echoed stamp was stored`);
    }
    assert.deepEqual(failures, [], 'an echoed read is answered like the record\'s own echoed stamp, on every door');
  });

  it('suppressEmbeddings on a nested edge is accepted and honoured: no row, the flag stored, no vector and no embed job for it, on every door', async () => {
    const failures = [];
    const edgesOf = door.mongo.col(`${EMBED_SPACE}_edges`);
    const jobsOf = door.mongo.col(`${EMBED_SPACE}_embed_jobs`);
    for (const which of DOORS) {
      const mk = async (n) => (await http_('POST', `/api/brain/spaces/${EMBED_SPACE}/entities`, { name: uniq(n), type: 'thing' })).body._id;
      const [toA, toB] = [await mk('end a'), await mk('end b')];
      const suppressed = uniq('quiet').replace(/\s+/g, '_');
      const embedded = uniq('loud').replace(/\s+/g, '_');
      const a = await bulkOn(which, EMBED_SPACE, {
        facts: [{ fact: uniq('nested'), edges: [{ to: toA, label: suppressed, suppressEmbeddings: true }, { to: toB, label: embedded }] }],
      });
      if (a.refused) { failures.push(`${which}: refused ${a.status}: ${a.error.slice(0, 160)}`); continue; }
      if (rowsOf(a).length > 0) failures.push(`${which}: suppressEmbeddings is a key a nested edge takes, yet ${fmt(rowsOf(a))}`);
      const quiet = await edgesOf.findOne({ label: suppressed });
      const loud = await edgesOf.findOne({ label: embedded });
      if (!quiet || !loud) { failures.push(`${which}: the edges were not both written (${fmt({ quiet: !!quiet, loud: !!loud })})`); continue; }
      if (quiet.suppressEmbeddings !== true) failures.push(`${which}: the stored edge does not carry suppressEmbeddings: ${fmt(quiet.suppressEmbeddings)}`);
      // The control: the sibling is queued (or, where a worker runs, already embedded), so "nothing for the suppressed edge" is not "nothing
      // is queued or embedded here". The harness runs no embed worker, so the queue row is what is read; a vector counts as much.
      const reached = async (id) => {
        const doc = await edgesOf.findOne({ _id: id });
        const vector = Array.isArray(doc?.embedding) && doc.embedding.length === DIMS;
        return vector || !!await jobsOf.findOne({ recordType: 'edge', recordId: id });
      };
      if (!await reached(loud._id)) failures.push(`${which}: the control edge was neither queued nor embedded, so "nothing for the suppressed edge" proves nothing here`);
      if (await reached(quiet._id)) failures.push(`${which}: the suppressed edge was queued for an embed or holds a vector`);
    }
    assert.deepEqual(failures, [], 'a nested edge takes suppressEmbeddings the way save_edge does, and the write stores it without a vector');
  });
});
