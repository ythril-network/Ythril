/**
 * A merge reads one spelling of a language, the one a read returns, and a record that holds two spellings of one language can still be
 * merged (Q-994, plan D-92; bundle-389 review of the fix round, R2-1 and R2-6).
 *
 * ## What it prevents
 *
 * A peer can deliver `{label@de: 'Stuhl', label@DE: 'Stuhl'}` (an arrival stores what the sender sent) and the type marks `label` as text in
 * several languages, so the record reads as ONE German label (`companionsOf` keeps the least key) and breaks `language_repeated`.
 *
 * - R2-1: such an ABSORBED record entered the plan as two keys the survivor lacks; the merge stored both, the validator named the repetition
 *   as introduced, and the merge was refused in every mode with a plan that said "resolved": no resolution could help, and the duplicate
 *   scanner's automerge failed on every scan of the pair. The same root, a survivor `label@de` against an absorbed `label@DE` and
 *   `label@de--ltr` of different values, planned two conflicts with one key, and one resolution covered both. The absorbed keys are grouped
 *   by language: one entry per language, valued as a read returns it (the least key), and one conflict at most.
 * - R2-6: the plan kept the survivor's FIRST-INSERTED spelling of a language; a read returns the LEAST key. A survivor
 *   `{label@de: 'a', label@DE: 'b'}` against an absorbed `{label@de: 'b'}` planned a false conflict, and the reverse hid a real one.
 *
 * Each case runs through the REST merge route, `graph_merge` and the automerge's own call (`mergeEntities` with no resolutions, as
 * `tryAutoMerge` makes it), in `warn`: the repetition refuses in every mode, so a base that stores both keys is red for that reason.
 *
 * Run: node --test testing/standalone/a-merge-reads-one-spelling-of-a-language-db.test.js   (needs a harness database and a build of schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { build } from './_push-door.mjs';
import { openUndeclaredKeyDoors } from './_undeclared-key-doors.mjs';

const skip = await mongoSkipReason();
const SPACE = 'mrgspelling';
const TYPE = 'Chair';

let d, mergeEntities;
before(async () => {
  if (skip) return;
  d = await openUndeclaredKeyDoors({
    suite: 'mrgspelling',
    extraSpaces: [{
      id: SPACE, label: SPACE, folders: [], completeLinkage: true,
      meta: { validationMode: 'warn', suppressEmbeddings: true, typeSchemas: { entity: { [TYPE]: { propertySchemas: { label: { type: 'string', carries: { kind: 'languages' } } } } } } },
    }],
  });
  ({ mergeEntities } = await import('../../server/dist/brain/merge.js'));
});
after(async () => { await d?.close(); });

async function pair(survivorProps, absorbedProps) {
  const s = randomUUID(), a = randomUUID();
  await d.door.coll(SPACE, 'entities').insertMany([
    build.entity(SPACE, s, 3, { name: `S ${s}`, type: TYPE, properties: survivorProps }),
    build.entity(SPACE, a, 3, { name: `A ${a}`, type: TYPE, properties: absorbedProps }),
  ]);
  return { s, a };
}
const DOORS = {
  'REST merge': async ({ s, a }, resolutions) => {
    const r = await d.rest('POST', `/api/brain/spaces/${SPACE}/entities/${s}/merge/${a}`, { resolutions });
    return { merged: r.status === 200, plan: r.body?.plan ?? r.body, text: r.text };
  },
  graph_merge: async ({ s, a }, resolutions) => {
    const r = await d.mcp('graph_merge', { space: SPACE, survivorId: s, absorbedId: a, resolutions });
    // An unresolved plan is answered in prose: one line per conflict, `✗ <key> (<type>): ...`.
    const propertyConflicts = [...r.text.matchAll(/^\s+[✓✗] (\S+) \(/gm)].map(m => ({ key: m[1] }));
    return { merged: !r.isError && !/unresolved conflicts remain/.test(r.text), plan: { propertyConflicts }, text: r.text };
  },
  'the automerge call': async ({ s, a }, resolutions) => {
    // The scanner calls `mergeEntities` with no resolutions and counts anything but `merged` (or a throw) as a pair it left for review.
    try {
      const out = await mergeEntities(SPACE, s, a, resolutions, { tokenLabel: 'dupe-scanner' });
      return { merged: out.kind === 'merged', plan: out.plan ?? { propertyConflicts: [] }, text: JSON.stringify(out).slice(0, 400) };
    } catch (err) {
      return { merged: false, plan: { propertyConflicts: [] }, text: `threw: ${err?.message ?? err}` };
    }
  },
};
const stored = (id) => d.door.coll(SPACE, 'entities').findOne({ _id: id });
const conflictKeys = (r) => (r.plan?.propertyConflicts ?? []).map(c => c.key);

describe('an absorbed record holding two spellings of one language is merged (R2-1)', { skip }, () => {
  for (const [name, merge] of Object.entries(DOORS)) {
    it(`${name}: label@de and label@DE with equal values are one German label, stored once in canonical case`, async () => {
      const ids = await pair({}, { 'label@de': 'Stuhl', 'label@DE': 'Stuhl' });
      const r = await merge(ids, []);
      assert.equal(r.merged, true, r.text.slice(0, 400));
      assert.deepEqual((await stored(ids.s)).properties, { 'label@de': 'Stuhl' });
    });
    it(`${name}: label@ar beside label@ar--rtl on the absorbed record is one language too`, async () => {
      const ids = await pair({}, { 'label@ar': 'kursi', 'label@ar--rtl': 'kursi' });
      const r = await merge(ids, []);
      assert.equal(r.merged, true, r.text.slice(0, 400));
      assert.equal(Object.keys((await stored(ids.s)).properties).length, 1, JSON.stringify((await stored(ids.s)).properties));
    });
    it(`${name}: three spellings against the survivor's one are ONE conflict, resolved once`, async () => {
      const ids = await pair({ 'label@de': 'Stuhl' }, { 'label@DE': 'Sessel', 'label@de--ltr': 'Hocker', 'label@De': 'Sessel' });
      const open = await merge(ids, []);
      assert.equal(open.merged, false, open.text.slice(0, 400));
      assert.deepEqual(conflictKeys(open), ['label@de'], `one key, one conflict: ${open.text.slice(0, 400)}`);
      const done = await merge(ids, [{ key: 'label@de', resolution: 'absorbed' }]);
      assert.equal(done.merged, true, done.text.slice(0, 400));
      assert.deepEqual((await stored(ids.s)).properties, { 'label@de': 'Sessel' });
    });
  }
});

describe('the merge compares the spelling a read returns, the least key (R2-6)', { skip }, () => {
  for (const [name, merge] of Object.entries(DOORS)) {
    it(`${name}: a survivor {label@de: a, label@DE: b} against an absorbed label@de: b is no conflict (a read says b)`, async () => {
      const ids = await pair({ 'label@de': 'a', 'label@DE': 'b' }, { 'label@de': 'b' });
      const r = await merge(ids, []);
      // The plan is what is compared. The survivor's OWN repetition is a stored break the merge answers for as it does for any value rule
      // (`classifyMergedEntity` carries only a stored undeclared key as the survivor's), so the merge itself is not asserted here.
      assert.deepEqual(conflictKeys(r), [], `a false conflict: ${r.text.slice(0, 400)}`);
    });
    it(`${name}: a survivor {label@de: a, label@DE: b} against an absorbed label@de: a is a conflict (a read says b)`, async () => {
      const ids = await pair({ 'label@de': 'a', 'label@DE': 'b' }, { 'label@de': 'a' });
      const open = await merge(ids, []);
      assert.equal(open.merged, false, `a real conflict was hidden: ${open.text.slice(0, 400)}`);
      assert.deepEqual(conflictKeys(open), ['label@de']);
      const done = await merge(ids, [{ key: 'label@de', resolution: 'absorbed' }]);
      assert.equal(done.merged, true, done.text.slice(0, 400));
      assert.deepEqual((await stored(ids.s)).properties, { 'label@de': 'a' });
    });
  }
});
