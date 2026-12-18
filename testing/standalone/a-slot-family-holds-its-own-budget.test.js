/**
 * `takeSlot(family, callerKey)` holds each family to its own budget, per instance and per caller, and a release is idempotent (bundle-271,
 * Q-756; r2 R4.6). The export took the first family (`export/export-slots.ts`); SPARQL and the Linked Data reads take `sparql`.
 *
 * ## What it prevents
 *
 * - **One door starving another.** Two exports running must not refuse a SPARQL query, nor two queries an export: the counts are per family.
 * - **A double release freeing another caller's slot.** A door releases on every ending (finish, close, error); the second release of one
 *   slot must change nothing.
 * - **A family nobody declared.** A misspelt family would be a budget of its own with no bound; it throws.
 *
 * ## Seen red
 *
 * On 2bfffd806: `server/src/util/slots.ts` does not exist. Mutation (seen red once it does): one counter shared by every family.
 *
 * Q-961 S13i (change 2, slot before judge): a SPARQL query takes its slot in `prepareSparql`, before its parameters and text are judged,
 * and the slot is released on every way the preparation ends. A busy caller is refused before anything of the query is read: on 7007b6bb2
 * the busy case fails at `Config not loaded` (the query was judged first). The release when the judging throws holds on 7007b6bb2 (no
 * slot was taken there); it fails on the mutation that drops the release from the preparation's throw path.
 *
 * Run: node --test testing/standalone/a-slot-family-holds-its-own-budget.test.js (a prior `npm run build:server`).
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { loadDistModule, needModule } from './_load-dist-module.mjs';

let slots, exportSlots, answer;

/** A query input as a door hands it in; nothing of it is valid past the slot (no config is loaded in this process, so judging throws). */
const queryInput = (callerKey) => ({
  spaceId: 's', spaces: ['s'], view: false, query: 'SELECT ?s WHERE {', limit: undefined, defaultGraphUri: undefined, namedGraphUri: undefined,
  accept: undefined, caller: undefined, callerKey, fingerprintOf: () => '',
});

describe('each slot family holds its own budget', () => {
  before(async () => {
    slots = await loadDistModule('../../server/dist/util/slots.js', import.meta.url);
    exportSlots = await loadDistModule('../../server/dist/export/export-slots.js', import.meta.url);
    answer = await loadDistModule('../../server/dist/rdf/sparql-answer.js', import.meta.url);
  });

  it('S13i: a SPARQL caller whose slot is held is refused busy before its query is judged', async () => {
    const { takeSlot } = needModule(slots, ['takeSlot'], 'the slot families');
    const { prepareSparql } = needModule(answer, ['prepareSparql'], 'the SPARQL act');
    const held = takeSlot('sparql', 's13i-busy');
    try {
      const r = await prepareSparql(queryInput('s13i-busy'));
      assert.equal(r.status, 503, `a busy caller was answered ${JSON.stringify(r).slice(0, 200)}`);
      assert.equal(r.code, 'sparql_busy');
      assert.equal(r.retryAfterSeconds, 5, 'the refusal tells the wait');
    } finally { held.release(); }
  });

  it('S13i: the slot a preparation took is released when judging the query throws', async () => {
    const { takeSlot } = needModule(slots, ['takeSlot'], 'the slot families');
    const { prepareSparql } = needModule(answer, ['prepareSparql'], 'the SPARQL act');
    await assert.rejects(() => prepareSparql(queryInput('s13i-throws')), /Config not loaded/);
    const both = [takeSlot('sparql', 's13i-throws'), takeSlot('sparql', 's13i-other')];
    try {
      assert.ok(both.every(Boolean), 'a slot of the preparation that threw is still held');
    } finally { for (const s of both) s?.release(); }
  });

  it('sparql: two at once on the instance and one per caller; a freed slot is taken again', () => {
    const { takeSlot, SLOT_FAMILIES } = needModule(slots, ['takeSlot', 'SLOT_FAMILIES'], 'the slot families');
    assert.equal(SLOT_FAMILIES.sparql.instance, 2);
    assert.equal(SLOT_FAMILIES.sparql.perCaller, 1);
    const a = takeSlot('sparql', 'caller-a');
    assert.ok(a, 'the first slot was refused');
    assert.equal(takeSlot('sparql', 'caller-a'), null, 'a second slot for one caller was given');
    const b = takeSlot('sparql', 'caller-b');
    assert.ok(b, 'a second caller was refused while the instance had room');
    assert.equal(takeSlot('sparql', 'caller-c'), null, 'a third slot was given on the instance');
    a.release();
    const c = takeSlot('sparql', 'caller-c');
    assert.ok(c, 'a freed slot was not taken again');
    b.release(); c.release();
  });

  it('a release is idempotent: a second release frees no other caller\'s slot', () => {
    const { takeSlot } = needModule(slots, ['takeSlot'], 'the slot families');
    const a = takeSlot('sparql', 'caller-a');
    const b = takeSlot('sparql', 'caller-b');
    a.release(); a.release();
    const c = takeSlot('sparql', 'caller-c');
    assert.ok(c, 'the freed slot was not given');
    assert.equal(takeSlot('sparql', 'caller-d'), null, 'the double release freed a second slot');
    b.release(); c.release();
  });

  it('the families count apart: a full sparql family refuses no export, and a full export family no query', () => {
    const { takeSlot } = needModule(slots, ['takeSlot'], 'the slot families');
    const { takeExportSlot } = needModule(exportSlots, ['takeExportSlot'], 'the export slots');
    const q = [takeSlot('sparql', 'q1'), takeSlot('sparql', 'q2')];
    assert.ok(q.every(Boolean));
    const e = [takeExportSlot('e1'), takeSlot('export', 'e2')];
    assert.ok(e.every(Boolean), 'a full sparql family refused an export');
    assert.equal(takeExportSlot('e3'), null, 'the export family took a third slot');
    for (const s of [...q, ...e]) s.release();
    const again = takeSlot('sparql', 'q3');
    assert.ok(again, 'releasing exports left the sparql family full');
    again.release();
  });

  it('a family nobody declared throws, never a budget of its own', () => {
    const { takeSlot } = needModule(slots, ['takeSlot'], 'the slot families');
    assert.throws(() => takeSlot('spqrql', 'x'), /spqrql/);
  });
});
