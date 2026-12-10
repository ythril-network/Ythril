/**
 * An arrival THIS instance suppresses holds no vector afterwards — on every door, at every tier (Q-230).
 *
 * ## The rule
 *
 * The writer carries the receiver's local-only fields across a peer's replace (`LOCAL_ONLY_FIELDS`), so a peer's
 * edit does not cost this instance its vector. That is right for a record this instance still embeds and wrong for
 * one it suppresses: the stored vector, its model and its `matchedText` were derived from the PREVIOUS content, and
 * carrying them keeps a record its author (record tier), its type (schema tier) or its space (space tier) retired
 * from meaning-ranked search findable by exactly that mechanism. `matchedText` is the lexical channel's text, so
 * carrying it also keeps REMOVED text searchable (the `Q-94` defect, arriving through sync). A suppressed arrival is
 * not queued for embedding either, so nothing ever cleans it up.
 *
 * So: when the receiver suppresses the arriving record (`record > schema > space` on THIS instance; a file has two
 * tiers), only the record-tier local fields (`RESTORED_LOCAL_FIELDS`) and the write guard (`WRITE_GUARD_FIELDS`, an
 * edge's `_functionalGuard`: suppression is not a change of subject) cross the replace — `embedding`,
 * `embeddingModel` and `matchedText` are never carried from the stored copy — and a file's chunk rows (`parentFileId`)
 * lose their vectors too. What the arrival IS stored with is this instance's own `matchedText` of the arriving content
 * (Q-262, `a-suppressed-arrival-is-found-by-its-text-on-the-receiver-db`), so here the stored copy's text must be gone,
 * not that the field is absent.
 * The admin import is a restore and takes nothing from the replaced copy, the guard included.
 * A record the receiver does NOT suppress keeps every local-only field (the existing pin, held here per door).
 *
 * ## The table
 *
 * Doors: `POST /batch-upsert`, the family's single route where it has one, the real engine's pull, and the admin
 * import (a restore). Families: every `REPLICATED_FAMILIES` member with a record type (a link has nothing to embed),
 * the record type read from `RECORD_TYPE_OF`. Tiers: record, type schema (not for a file: it has no type), space.
 * The import is in the suppressed rows only: a restore takes nothing from the replaced copy, suppressed or not,
 * which is `a-restore-keeps-the-backups-stamps-db`'s question.
 *
 * Seen red on the base (0b066822): every suppressed row keeps the stored vector, model and matchedText, and every
 * file's chunks keep theirs; the non-suppressed rows are green (pins).
 *
 * Run: node --test testing/standalone/a-suppressed-arrival-holds-no-vector-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build, FAMILIES } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

/** Suppression stated by a type schema per knowledge type (`muted`), and nowhere at space level. */
const OPEN = 'sup-open';
/** Suppression stated at SPACE level. */
const QUIET = 'sup-quiet';
const MUTED = 'muted';
const TOKEN = Object.freeze({ rights: { perSpace: {}, spaceAdmin: { floor: true, spaces: [] } }, peerInstanceId: PEER });
const DERIVED = ['embedding', 'embeddingModel', 'embeddingConfiguration', 'matchedText'];

/** One value per local-only field the store may hold — a fixture; the field SET is the module's. */
const LOCAL_VALUES = {
  embedding: [0.25, 0.5, 0.75],
  embeddingModel: 'receiver-model',
  embeddingConfiguration: '["receiver-model",3,"none"]',
  matchedText: 'what this instance embedded from the PREVIOUS content',
  _expireAt: new Date('2099-01-01T00:00:00.000Z'),
  _contentExpireAt: new Date('2098-01-01T00:00:00.000Z'),
  syncBase: { 'some-peer': 'sha-agreed' },
  // Who delivered the stored version (bundle-51): a fixture so the table covers it, and the one local-only field an arrival
  // REPLACES rather than keeps — it names who delivered THIS version, so the new delivery's stamp wins (`BY_THE_ARRIVAL`).
  deliveredBy: 'the-earlier-deliverer',
  // bundle-70 (Q-337): when THIS disk was first found without a file's bytes; local, carried across an arrival like the rest.
  bytesAbsentSince: '2026-10-01T00:00:00.000Z',
  // bundle-70 lens fix: why THIS instance retired a file row no person deleted. Only a retired row carries it; carried like the flag it sits on.
  retiredBy: 'bytes-lost',
  // The write guards (Q-439, bundle-274, Q-773) are filled in per stored edge from the one table (`guardsOf`: `WRITE_GUARDS[field].keyOf`), so a
  // guard added to the class is seeded and checked without an edit here. The arrival keeps the stored copy's ends, so it carries each.
  // Bundle-81: where this instance stored the copy, and that it wrote it. An arrival LANDS afresh (`LANDED`), so neither survives it.
  pos: 1_700_000_000_000_000,
  posAtSeq: 5,
  writtenHere: true,
  // Q-624 (design rev 4 section 9a): a decision owed here, the fifth local-only class: who resolved this fork elsewhere behind a tombstone this
  // instance declined. A literal entry in the mark's own shape; the field SET is still the module's.
  _resolvedElsewhere: [{ by: 'instance-that-resolved-it', at: '2026-10-25T00:00:00.000Z', seq: 4, proven: true }],
  // Q-992: each quantity of a typed record in THIS instance's usual unit. An arrival never carries the stored copy's: it computes its own from what
  // arrived (these fixture records are untyped, so it computes none), so a stale value cannot outlive a replace that changed the quantity (`CONVERTED`).
  _converted: { weight: 0.3 },
};
/**
 * The local-only fields that exist on ONE family only: a write guard is an edge's marker, and a fact or an entity has no
 * `(from, label)` for it to be a function of. The stored copy of any other family is seeded without it, and the arrival is
 * not expected to keep it.
 */
const heldBy = (fam, field) => !(field in WRITE_GUARDS) || fam.collection === 'edges';
/** The table's guards (read from the module in `before`), and each one's value on one stored edge: the key of its own ends. */
let WRITE_GUARDS = {};
/** Whether two guard values are one guard (`sameGuard`, read from the module in `before`): a value may be a string or an array of strings. */
let sameGuard;
const guardsOf = (doc) => Object.fromEntries(Object.entries(WRITE_GUARDS).map(([f, g]) => [f, g.keyOf(doc)]).filter(([, v]) => v !== undefined));
/** What a stored copy holds of one local-only field, the guards included. */
const localValueOf = (stored, f) => (f in WRITE_GUARDS ? stored[f] : LOCAL_VALUES[f]);
/** The write guards (`WRITE_GUARD_FIELDS`, read from the module in `before`) cross a peer's replace — suppressed or not — because suppression is not a change of subject; a restore takes nothing. */
let GUARD_FIELDS = new Set();
/** Local-only fields a peer's arrival replaces by its own delivery instead of carrying across: what a "keeps" check leaves out. */
const BY_THE_ARRIVAL = new Set(['deliveredBy']);
/** The ones a landing stamps afresh (`isLandingStamped`, read from the module in `before`): the position taken for the arriving version, and not written here. */
let LANDED = () => false;
/** The converted class (Q-992), read from the module in `before`: the arrival writes its own value, so the stored copy's is gone, not kept. */
let CONVERTED = new Set();
const KIND = { facts: 'fact', entities: 'entity', edges: 'edge', chrono: 'chrono', filemeta: 'filemeta' };

let door, importMod, families, TYPE_FIELD, LOCAL_ONLY;

/** Every replicated family that holds something to embed: `{ key, collection, recordType }`. */
const embeddable = () => families.filter(f => f.recordType !== null);

function arriving(fam, space, id, seq, tier) {
  const extra = { author: { ...PEER_AUTHOR } };
  if (tier === 'record') extra.suppressEmbeddings = true;
  if (tier === 'schema') extra[TYPE_FIELD[fam.recordType]] = MUTED;
  return build[KIND[fam.key]](space, id, seq, { ...extra, ...(fam.key === 'filemeta' ? {} : { [contentField(fam)]: 'the new content' }) });
}
const contentField = (fam) => ({ facts: 'fact', entities: 'name', edges: 'description', chrono: 'title' })[fam.key];

/** The stored copy before the arrival: the receiver's own local fields on it, and for a file, an embedded chunk. */
async function seedStored(fam, space, id, tier) {
  const base = build[KIND[fam.key]](space, id, 5, { author: { ...PEER_AUTHOR } });
  const stored = { ...base, ...Object.fromEntries(Object.entries(LOCAL_VALUES).filter(([f]) => heldBy(fam, f))), ...(fam.collection === 'edges' ? guardsOf(base) : {}) };
  if (tier === 'schema') stored[TYPE_FIELD[fam.recordType]] = MUTED;
  await door.coll(space, fam.collection).insertOne({ ...stored });
  if (fam.key === 'filemeta') {
    await door.coll(space, 'files').insertOne({ _id: `${id}#chunk0`, spaceId: space, path: `${id}#chunk0`, parentFileId: id,
      content: 'a passage', tags: [], embedding: [0.9, 0.1], embeddingModel: 'receiver-model', matchedText: 'a passage' });
  }
  return stored;
}

/** Deliver one document through one door. */
async function deliver(via, fam, space, doc) {
  const at = { spaceId: space, networkId: door.NET, token: TOKEN };
  if (via === 'batch') {
    const r = await door.push('/batch-upsert', { [fam.key]: [doc] }, at);
    assert.equal(r.code, 200, JSON.stringify(r.body));
  } else if (via === 'single') {
    const r = await door.push(FAMILIES[fam.key].single, doc, at);
    assert.equal(r.code, 200, JSON.stringify(r.body));
  } else if (via === 'pull') {
    door.state.records[space] = { [fam.key]: [doc] };
    await door.sync();
  } else {
    await importMod.importDocuments(space, { [fam.collection]: [doc] });
  }
  await door.settled();
}

const DOORS = ['batch', 'single', 'pull', 'import'];
const doorReaches = (via, fam) => via !== 'single' || Boolean(FAMILIES[fam.key]?.single);

describe('a suppressed arrival holds no vector (Q-230)', { skip }, () => {
  before(async () => {
    const muted = { [MUTED]: { suppressEmbeddings: true } };
    door = await openPullDoor({
      suite: 'suppressed-arrival', spaces: [OPEN, QUIET],
      meta: {
        [OPEN]: { typeSchemas: { fact: muted, entity: muted, edge: muted, chrono: { ...muted, event: {} } } },
        [QUIET]: { suppressEmbeddings: true },
      },
    });
    // After the door: it sets CONFIG_PATH, and these modules read the config they are loaded under.
    ({ TYPE_FIELD } = await import('../../server/dist/brain/ttl.js'));
    importMod = await import('../../server/dist/sync/space-import.js');
    const { REPLICATED_FAMILIES, RECORD_TYPE_OF } = await import('../../server/dist/sync/replicated-families.js');
    families = REPLICATED_FAMILIES.map(f => ({ key: f.payloadKey, collection: f.collection, recordType: RECORD_TYPE_OF[f.collection] }));
    const localOnly = await import('../../server/dist/sync/local-only-fields.js');
    LOCAL_ONLY = localOnly.LOCAL_ONLY_FIELDS;
    LANDED = localOnly.isLandingStamped;
    CONVERTED = localOnly.CONVERTED_FIELDS;
    GUARD_FIELDS = localOnly.WRITE_GUARD_FIELDS;
    ({ WRITE_GUARDS, sameGuard } = await import('../../server/dist/brain/guard-names-its-edge.js'));
  });
  after(async () => { await door?.close(); });

  it('the table is derived: families with a record type, every local-only field has a fixture value', () => {
    assert.ok(embeddable().length >= 5, `only ${embeddable().length} embeddable families: ${JSON.stringify(families)}`);
    assert.ok(embeddable().some(f => f.recordType === 'file'), 'file metadata is not among the embeddable families');
    assert.deepEqual([...LOCAL_ONLY].filter(f => !(f in LOCAL_VALUES) && !(f in (WRITE_GUARDS ?? {}))), [], 'a local-only field with no fixture goes unchecked');
    assert.deepEqual(Object.keys(WRITE_GUARDS ?? {}).sort(), [...GUARD_FIELDS].sort(), 'the guard table is not the guard class: a guard would be seeded by nothing');
    assert.equal(typeof sameGuard, 'function', 'guard-names-its-edge exports no sameGuard: an array guard (Q-1067) would be compared with !==, and two reads of one array differ');
    assert.ok(DERIVED.every(f => LOCAL_ONLY.has(f)), 'the derived embed fields are no longer local-only');
  });

  for (const via of DOORS) {
    for (const tier of ['record', 'schema', 'space']) {
      it(`${via}, ${tier} tier: the suppressed arrival holds no embedding or embeddingModel and none of the stored matchedText; chunks hold no vector`, async () => {
        const wrong = [];
        for (const fam of embeddable()) {
          if (!doorReaches(via, fam)) continue;
          if (tier === 'schema' && fam.recordType === 'file') continue; // a file has no type, so no schema tier
          await door.reset();
          const space = tier === 'space' ? QUIET : OPEN;
          const id = fam.key === 'filemeta' ? `docs/${via}-${tier}.md` : `${fam.key}-${via}-${tier}`;
          const stored = await seedStored(fam, space, id, tier);
          await deliver(via, fam, space, arriving(fam, space, id, 6, tier));
          const after = await door.coll(space, fam.collection).findOne({ _id: id });
          if (after?.seq !== 6) { wrong.push(`${fam.key}: fixture check — the arrival did not land (${JSON.stringify(after)})`); continue; }
          // The vector and its model are the stored copy's and never carried; `matchedText` may be there, but only as this instance's own text of
          // what arrived, never the stored copy's.
          const kept = DERIVED.filter(f => f in after && (f !== 'matchedText' || after[f] === LOCAL_VALUES.matchedText));
          if (kept.length) wrong.push(`${fam.key}: kept ${kept.join(', ')} from the content it replaced`);
          // What a suppressed arrival DOES keep of the write guard: it is not derived from content, so only a restore drops it.
          for (const guard of GUARD_FIELDS) {
            if (heldBy(fam, guard)) {
              const expected = via === 'import' ? undefined : stored[guard];
              if (via !== 'import' && expected === undefined) wrong.push(`${fam.key}: fixture check — the stored edge was seeded without ${guard}`);
              // Through the table's `sameGuard`, never `!==`: a guard value may be an array (the both-ends guard, Q-1067), and two reads of one
              // stored array are two objects.
              const held = expected === undefined ? !(guard in after) : sameGuard(after[guard], expected);
              if (!held) wrong.push(`${fam.key}: the write guard ${guard} is ${JSON.stringify(after[guard])}, expected ${JSON.stringify(expected)}`);
            } else if (guard in after) wrong.push(`${fam.key}: carries the write guard ${guard}, which only an edge has`);
          }
          if (fam.key === 'filemeta') {
            const chunks = await door.coll(space, 'files').find({ parentFileId: id }).toArray();
            const vectored = chunks.filter(c => 'embedding' in c || 'embeddingModel' in c).map(c => c._id);
            if (vectored.length) wrong.push(`${fam.key}: chunk row(s) ${vectored.join(', ')} still hold a vector`);
          }
        }
        assert.deepEqual(wrong, [], `${via}, ${tier} tier: a record this instance suppresses stays findable by the `
          + 'vector and the lexical text of content it no longer has');
      });
    }
  }

  for (const via of DOORS.filter(d => d !== 'import')) {
    it(`PIN ${via}: an arrival the receiver does NOT suppress keeps every local-only field`, async () => {
      const wrong = [];
      for (const fam of embeddable()) {
        if (!doorReaches(via, fam)) continue;
        await door.reset();
        const id = fam.key === 'filemeta' ? `docs/${via}-kept.md` : `${fam.key}-${via}-kept`;
        const stored = await seedStored(fam, OPEN, id, 'none');
        await deliver(via, fam, OPEN, arriving(fam, OPEN, id, 6, 'none'));
        const after = await door.coll(OPEN, fam.collection).findOne({ _id: id });
        if (after?.seq !== 6) { wrong.push(`${fam.key}: fixture check — the arrival did not land`); continue; }
        const lost = [...LOCAL_ONLY].filter(f => heldBy(fam, f) && !BY_THE_ARRIVAL.has(f) && !LANDED(f) && !CONVERTED.has(f) && !isDeepStrictEqual(after[f], localValueOf(stored, f)));
        if (lost.length) wrong.push(`${fam.key}: lost ${lost.join(', ')}`);
        // The converted value is not carried: the stored copy's must not survive the arrival.
        for (const f of CONVERTED) if (isDeepStrictEqual(after[f], LOCAL_VALUES[f])) wrong.push(`${fam.key}: kept the stored copy's ${f}`);
        // What it landed instead: a position taken for the version that arrived, above the stored copy's, and no claim that this instance wrote it.
        if (!(typeof after.pos === 'number' && after.pos > LOCAL_VALUES.pos) || after.posAtSeq !== 6 || 'writtenHere' in after) {
          wrong.push(`${fam.key}: the arrival did not land afresh (pos ${after.pos}, posAtSeq ${after.posAtSeq}, writtenHere ${after.writtenHere})`);
        }
      }
      assert.deepEqual(wrong, [], `${via}: a peer's edit of a record this instance still embeds erased its own fields`);
    });
  }
});
