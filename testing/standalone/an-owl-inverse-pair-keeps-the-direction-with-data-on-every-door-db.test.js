/**
 * An owl:inverseOf pair keeps the direction of the label with data, on every door that builds a schema from a file, and a probe that fails
 * refuses the whole import and writes nothing (bundle-277, Q-776; amendments A7, A13, A14, A24, A26, A30).
 *
 * ## The rule, on all three import doors
 *
 * The doors: `POST /api/spaces/:id/schema-rdf`, MCP `import_schema_rdf`, and the data import's schema step
 * (`POST /api/brain/spaces/:id/import/rdf?schema=generate&from=declared`). They share one probe (in proposeSchemaFromRdf, A24): which of the
 * file's inverse-pair labels have edges stored in the space.
 *
 * - A pair stated both ways keeps the direction of the label with data: here `wide`, which code-point order alone would make the inverse name
 *   (`psmile` sorts before `pwide`).
 * - A probe that fails is a store fault, answered as the door answers one (throwIfStoreSide), never read as "no data": the import writes no
 *   schema, and a dry run answers the same.
 * - The probe reads at most INVERSE_PROBE_LABELS_MAX labels (schema-rdf-import-act.ts): a file at the cap is decided, one past it leaves its
 *   pairs undecided and named too-large, never decided by code-point order (A14).
 * - The dropped IRI is named in the answer's notTaken list, its text bounded (peerText, REASON_TEXT_MAX), and no answer carries a raw
 *   control character (A26).
 *
 * - The probe has one deadline over all its reads: reads that each end within the per-read bound but together outlast the probe's deadline
 *   (`probeTotalMs`, a test knob) fail the import as a store fault and write nothing.
 *
 * ## Seen red
 *
 * With the probe's overall deadline removed (each read bounded by its own cap only), the slow reads all ended and the import answered 200 and wrote.
 *
 * Expected on 05fb57eb7: no probe exists and readInverse names a foreign pair no-field, so `wide` holds no inverse name (the first case), and
 * an import beside a failing edges collection succeeds.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-owl-inverse-pair-keeps-the-direction-with-data-on-every-door-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSchemaRdfImportDoors, spaceWith, actModule, knobs } from './_schema-rdf-import-doors.mjs';
import { withCollectionAsView } from './_write-faults.mjs';
import { withStalledReads } from './_stalled-reads.mjs';

const skip = await mongoSkipReason();
const EX = 'http://example.org/onto#';
const DOORS = ['rest', 'mcp', 'data'];
const SPACE = Object.fromEntries(DOORS.map(door => [door, `invdir-${door}`]));
const FAULT = Object.fromEntries([...DOORS, 'dry'].map(door => [door, `invfault-${door}`]));
const CAP = { at: 'invcap-at', past: 'invcap-past' };
const TEXT = 'invtext';
const SLOW = 'invslow';
const STAMP = '2026-03-04T05:06:07.000Z';
const PREFIXES = '@prefix owl: <http://www.w3.org/2002/07/owl#> .\n@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n';
/** The reason codes a statement is named by before this bundle: the dropped side's code is none of them. */
const EARLIER_WHYS = ['no-field', 'looser-field', 'unreadable-value', 'space-level', 'export-description', 'second-value', 'kept-as-stored', 'no-owner'];

/** One pair stated both ways: `<a>` and `<b>` with the names `na` and `nb`. */
const pairText = (a, na, b, nb) => `<${a}> a owl:ObjectProperty ; rdfs:label "${na}" ; owl:inverseOf <${b}> .\n<${b}> a owl:ObjectProperty ; rdfs:label "${nb}" ; owl:inverseOf <${a}> .\n`;
const FILE = PREFIXES + pairText(`${EX}pwide`, 'wide', `${EX}psmile`, 'smile');
const edgeDoc = (space, id, label) => ({ _id: id, spaceId: space, from: `${id}-a`, to: `${id}-b`, label, seq: 1, createdAt: STAMP, updatedAt: STAMP });

let d, admin;
const fmt = (a) => `${a.door} ${a.status ?? ''} ${a.code ?? ''} ${(a.text ?? '').slice(0, 400)}`;

/** Build through one door; `{ door, ok, status, code, body, text }`. */
async function build(door, space, text, params = {}) {
  if (door === 'rest') {
    const r = await d.buildRest(admin.key, space, text, { params: { mode: 'generate', from: ['declared'], ...params } });
    return { ...r, ok: r.status === 200 };
  }
  if (door === 'mcp') {
    const r = await d.buildMcp(admin.key, { space, document: text, format: 'turtle', mode: 'generate', from: ['declared'], ...params });
    return { ...r, ok: !r.isError };
  }
  const r = await d.importRest(admin.key, space, text, { params: { schema: 'generate', from: ['declared'], ...params } });
  return { door, status: r.status, code: r.body?.code ?? null, body: r.body, text: r.text, ok: r.status === 200 && r.body?.status === 'completed' };
}

describe('an inverse pair keeps the direction with data on every door', { skip, timeout: 300_000 }, () => {
  before(async () => {
    const ids = [...Object.values(SPACE), ...Object.values(FAULT), ...Object.values(CAP), TEXT, SLOW];
    d = await openSchemaRdfImportDoors({ suite: 'b277_invdir', spaces: ids.map(id => spaceWith(id)) });
    admin = await d.mint('invdir-admin', {}, { admin: true });
    for (const space of Object.values(SPACE)) await d.col(d.spaceCollection(space, 'edges')).insertOne(edgeDoc(space, `${space}-e1`, 'wide'));
  });
  after(async () => { await d?.close(); });

  for (const door of DOORS) {
    it(`${door}: the label with stored edges keeps its direction, against code-point order`, async () => {
      const a = await build(door, SPACE[door], FILE);
      assert.ok(a.ok, fmt(a));
      const held = d.heldTypes(SPACE[door]).edge ?? {};
      assert.equal(held.wide?.inverseOf, 'smile', `${door}: the label with data did not keep its direction: ${JSON.stringify(held)}`);
      assert.equal(held.smile, undefined, `${door}: the inverse name was stored as a label of its own`);
    });
  }

  for (const door of [...DOORS, 'dry']) {
    it(`${door}: a probe that fails refuses the whole import as a store fault and writes no schema`, async () => {
      const space = FAULT[door];
      const edges = d.spaceCollection(space, 'edges');
      const db = d.door.mongo.getDb();
      const before_ = JSON.stringify(d.heldTypes(space));
      let a;
      await db.collection(`${edges}_src`).insertOne({ _id: 'bad', label: 'wide', from: 'x', to: 'y' });
      // Every read of the edges collection that reaches the bad row throws (a `$toInt` of a word), so the probe fails at the store.
      await withCollectionAsView(db, edges, `${edges}_src`, async () => {
        a = await build(door === 'dry' ? 'rest' : door, space, FILE, door === 'dry' ? { dryRun: true } : {});
      }, { pipeline: [{ $addFields: { _probeFails: { $toInt: '$label' } } }] });
      assert.equal(a.ok, false, `${door}: the import went on past a probe that failed: ${fmt(a)}`);
      if (a.door === 'rest' || door === 'data') assert.ok(a.status >= 500, `${door}: a store fault is answered as one: ${fmt(a)}`);
      assert.equal(JSON.stringify(d.heldTypes(space)), before_, `${door}: a schema was written though the probe failed`);
    });
  }

  it('the probe cap: a file of exactly the cap in labels is decided, a file one pair past it is left undecided and named too-large', async () => {
    const cap = actModule.INVERSE_PROBE_LABELS_MAX;
    assert.ok(Number.isInteger(cap) && cap >= 2, 'INVERSE_PROBE_LABELS_MAX is not exported by server/src/spaces/schema-rdf-import-act.ts');
    // A pair is two labels, so a file of whole pairs states exactly the cap in labels only when the cap is even; a pair past it is the least a file can add.
    assert.equal(cap % 2, 0, `INVERSE_PROBE_LABELS_MAX (${cap}) is odd: no file of whole pairs states exactly the cap in labels`);
    const file = (labels) => PREFIXES + Array.from({ length: labels / 2 }, (_, i) => pairText(`${EX}a${i}`, `a${i}`, `${EX}b${i}`, `b${i}`)).join('');
    const at = await build('rest', CAP.at, file(cap));
    assert.ok(at.ok, fmt(at));
    assert.deepEqual((at.body?.notTaken ?? []).filter(n => n.why === 'too-large').slice(0, 3), [], `${cap} labels (exactly the cap) were named too-large`);
    const past = await build('rest', CAP.past, file(cap + 2));
    assert.ok(past.ok, fmt(past));
    assert.ok((past.body?.notTaken ?? []).some(n => n.why === 'too-large'), `${cap + 2} labels (a pair past the cap of ${cap}) named nothing too-large`);
  });

  // L2 (fix round 1): the probe's reads are chunked and each bounded; without one deadline over them all, a slow store took a read's bound per
  // chunk (the cap's chunks times the per-read bound) before the import failed.
  it('the probe has one deadline over all its reads, below what a bound per chunk would allow', () => {
    const { INVERSE_PROBE_TOTAL_MS: total, INVERSE_PROBE_MAX_MS: each, INVERSE_PROBE_CHUNK: chunk, INVERSE_PROBE_LABELS_MAX: cap } = actModule;
    assert.ok(Number.isInteger(total) && total > 0, 'INVERSE_PROBE_TOTAL_MS is not exported by server/src/spaces/schema-rdf-import-act.ts');
    const chunks = Math.ceil(cap / chunk);
    assert.ok(chunks > 1 && total >= each && total < each * chunks, `the probe may take ${total} ms in all, and ${each} ms a read over ${chunks} reads: the overall deadline bounds nothing`);
  });

  // The same L2, driven: three reads that each end well within the per-read bound but together outlast the probe's deadline.
  it('a probe whose reads together outlast its deadline fails the import as a store fault and writes no schema (L2)', async () => {
    const chunk = actModule.INVERSE_PROBE_CHUNK;
    assert.ok(Number.isInteger(chunk) && chunk >= 2, 'INVERSE_PROBE_CHUNK is not exported by server/src/spaces/schema-rdf-import-act.ts');
    const chunks = 3;
    const pairs = (chunks * chunk) / 2;
    const names = Array.from({ length: pairs }, (_, i) => [`a${i}`, `b${i}`]);
    const labels = names.flat();
    const file = PREFIXES + names.map(([a, b]) => pairText(`${EX}${a}`, a, `${EX}${b}`, b)).join('');
    const edges = d.spaceCollection(SLOW, 'edges');
    const db = d.door.mongo.getDb();
    const held = JSON.stringify(d.heldTypes(SLOW));
    // One stored row per label, each read (a chunk of the labels) sleeping a share of the stall: a read takes about a third of it, and no read nears the per-read bound.
    const seed = labels.map((label, i) => ({ _id: `slow-${i}`, label, from: 'x', to: 'y' }));
    const stallMs = 3_000;
    knobs({ probeTotalMs: 1_500 });
    let a;
    try {
      await withStalledReads(db, edges, `${edges}_src`, { ms: stallMs, readerFilter: { label: { $in: labels } }, seed }, async () => {
        a = await build('rest', SLOW, file);
      });
    } finally { knobs(null); }
    assert.equal(a.ok, false, `the import went on past a probe whose reads together outlasted its deadline: ${fmt(a)}`);
    assert.ok(a.status >= 500, `a store fault is answered as one: ${fmt(a)}`);
    assert.equal(JSON.stringify(d.heldTypes(SLOW)), held, 'a schema was written though the probe ran out of time');
  });

  it('the dropped IRI is named with its text bounded, and no answer carries a raw control character', async () => {
    const long = `${EX}${'x'.repeat(5_000)}`;
    await d.col(d.spaceCollection(TEXT, 'edges')).insertOne(edgeDoc(TEXT, 'text-e1', 'short'));
    // The long IRI is the dropped side (its partner has data). A parser refuses a control character in an IRI and the whole file with it, so the
    // control character (A26) sits in a literal the answer repeats: a comment with a language tag is named unreadable-value, its text the entry's object.
    const longFile = `${PREFIXES}${pairText(`${EX}short`, 'short', long, 'longone')}`;
    const controlFile = `${PREFIXES}<${EX}ctl> a owl:ObjectProperty ; rdfs:label "ctl" ; rdfs:comment "bell\\u0007here"@en .\n`;
    for (const door of ['rest', 'mcp']) {
      const c = await build(door, TEXT, controlFile, { dryRun: true });
      assert.ok(c.ok, `${door}: the file with a control character in a literal was not read, so the case asserts nothing: ${fmt(c)}`);
      const named = (c.body?.notTaken ?? []).filter(n => n.constraint === 'rdfs:comment');
      assert.equal(named.length, 1, `${door}: the language-tagged comment is not named: ${JSON.stringify(c.body?.notTaken ?? []).slice(0, 400)}`);
      assert.ok(String(named[0].object).includes('bell'), `${door}: the entry lost the text it names: ${JSON.stringify(named[0])}`);
      for (const e of c.body?.notTaken ?? []) {
        assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(`${e.subject}${e.message}${e.object ?? ''}`), `${door}: an entry carries a raw control character: ${JSON.stringify(e)}`);
      }
      assert.ok(!(c.text ?? '').includes('\u0007'), `${door}: the answer carries the raw character`);
      const a = await build(door, TEXT, longFile, { dryRun: true });
      assert.ok(a.ok, fmt(a));
      assert.ok(!(a.text ?? '').includes('x'.repeat(1_000)), `${door}: the answer carries the long IRI unbounded`);
      const entries = a.body?.notTaken ?? [];
      const dropped = entries.filter(n => typeof n.subject === 'string' && n.subject.startsWith(`${EX}xxxx`) && !EARLIER_WHYS.includes(n.why));
      assert.ok(dropped.length >= 1, `${door}: the dropped long IRI is not named by a code of its own: ${JSON.stringify(entries).slice(0, 400)}`);
      for (const e of entries) {
        assert.ok(e.subject.length <= 400 && e.message.length <= 400, `${door}: a not-taken entry is not bounded (${e.subject.length}, ${e.message.length})`);
        assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(`${e.subject}${e.message}${e.object ?? ''}`), `${door}: an entry carries a raw control character`);
      }
    }
  });
});
