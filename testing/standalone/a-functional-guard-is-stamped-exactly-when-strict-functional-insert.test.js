/**
 * A functional edge insert carries the write guard exactly when the space is strict, the label is functional and the
 * write is an INSERT — and "strict" is one predicate that every site asks (`Q-439`).
 *
 * ## The rule
 *
 * The planner stamps `_functionalGuard` (the marker the unique partial index collides on) on the document it plans for an
 * edge INSERT under a label that is functional in a STRICT space, and on nothing else:
 *
 *  - a CONVERGE never stamps (the stored edge is the subject's one edge, and a second stamp could only collide with itself);
 *  - `warn` and `off` never stamp (they let a second edge through, and a marker would refuse it with a duplicate key);
 *  - a label that is not functional never stamps (no subject has "at most one").
 *
 * An over-stamp is the worse half: it refuses a write the space allows, with a duplicate-key error nobody can explain.
 * An under-stamp is the race the marker exists to close. So the truth table is asserted over every row, and the planner is
 * exercised, not read.
 *
 * ## One predicate for "strict"
 *
 * `applyValidation` already says what `strict` means. The stamp, the relabel (`updateEdgeById`) and `applyValidation` each
 * deciding it for themselves is the defect this repo produces most: two spellings of one rule, and the weaker one wins
 * silently — a space flipped to `warn` that still refuses a second manager, or a strict space that stamps nothing. So
 * `validationRefuses(meta)` is the one exported predicate, `applyValidation` and both stamping sites call it, and the
 * comparison against `'strict'` is spelled in exactly one place.
 *
 * ## Names the code will use, and the one this test chose
 *
 * `_functionalGuard` and `validationRefuses` come from the plan. The plan does not fix WHERE `validationRefuses` is
 * exported: this test reads it from `spaces/schema-validation.ts`, beside `applyValidation`, whose strict test it is. The
 * marker is asserted to be a non-empty string, never a particular value.
 *
 * ## Seen red / mutations
 *
 * Red on 9a4b41c6: no planned insert carries `_functionalGuard`, and `validationRefuses` does not exist. The rows that are
 * green today (converge, warn, off, non-functional) are proven by a mutation: make the stamp unconditional and each of
 * them goes red; make it follow `meta.validationMode !== 'off'` and the `warn` row goes red.
 *
 * Bundle-265 (Q-736, Q1): the stamping sites decide the guard with `guardIn(meta, from, label)`, the meta the write already read for
 * its schema stamp, never with `guardFor(spaceId, …)`, a second read. Red on ce37b83a: `guardIn` does not exist.
 *
 * Run: node --test testing/standalone/a-functional-guard-is-stamped-exactly-when-strict-functional-insert.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';
import { bodyOf } from './_structural-window.mjs';
import { LABELS, fixtureTypeSchemas } from './_inline-edge-doors.mjs';

const MARKER = '_functionalGuard';
const SPACE = 'guard-space';
const FROM = 'subject-1';
const TO = 'manager-1';

let dir;
let getConfig;
let planEdge;
let ReadSet;
let schemaValidation;

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'ythril-guard-stamp-'));
  const cfgPath = path.join(dir, 'config.json');
  writeFileSync(cfgPath, JSON.stringify({
    instanceId: 'i-1', instanceLabel: 'Test', tokens: [], networks: [],
    spaces: [{ id: SPACE, label: 'Guard', folders: [], meta: {} }],
  }), 'utf8');
  // Imported AFTER CONFIG_PATH is set: the loader reads it once, at module load.
  process.env['CONFIG_PATH'] = cfgPath;
  const loader = await import('../../server/dist/config/loader.js');
  loader.loadConfig();
  getConfig = loader.getConfig;
  ({ planEdge } = await import('../../server/dist/brain/write-plan/plan-edge.js'));
  ({ ReadSet } = await import('../../server/dist/brain/write-plan/read-set.js'));
  schemaValidation = await import('../../server/dist/spaces/schema-validation.js');
});
after(() => rmSync(dir, { recursive: true, force: true }));

/** The space's meta, in memory: the planner reads it through `getSpaceMeta`, which reads the loaded config. */
function declare({ validationMode }) {
  const space = getConfig().spaces.find(s => s.id === SPACE);
  // `strictLinkage: false` so the planner asks nothing about whether the ends exist: this test is about the stamp.
  space.meta = { strictLinkage: false, ...(validationMode ? { validationMode } : {}), typeSchemas: fixtureTypeSchemas() };
}

/**
 * Plan one edge with no database: the subject is a record this batch minted, so nothing stored can be an edge from it
 * and the read set answers without a read; `stored` is an edge the plan lands on (a converge).
 */
async function planned(label, { stored = false } = {}) {
  const view = new ReadSet(SPACE, async () => []);
  view.mint(FROM);
  view.noteWritten('entity', { _id: FROM, name: 'subject', type: 'person' }, false);
  view.noteWritten('entity', { _id: TO, name: 'manager', type: 'person' }, false);
  if (stored) {
    const { edgeIdFor } = await import('../../server/dist/brain/edge-id.js');
    view.noteWritten('edge', {
      _id: edgeIdFor(FROM, TO, label), spaceId: SPACE, from: FROM, to: TO, label, tags: [], seq: 5,
      author: { instanceId: 'i-1', label: 'Test' }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }, false);
  }
  return planEdge(SPACE, { from: FROM, to: TO, label }, view);
}

/** What the plan writes, whichever shape it has: the inserted document, or the converge's `$set` and `$unset`. */
const writtenKeys = ({ plan }) => Object.keys(plan.op === 'insert' ? plan.doc : { ...plan.set, ...plan.unset });

describe('the guard is stamped exactly when a strict space inserts an edge under a functional label', () => {
  it('strict + functional + insert: the planned document carries the marker, a non-empty string', async () => {
    declare({ validationMode: 'strict' });
    const out = await planned(LABELS.functional);
    assert.equal(out.plan.op, 'insert');
    assert.equal(typeof out.plan.doc[MARKER], 'string', `the planned insert carries no ${MARKER}: two writers can both pass the planner's count`);
    assert.ok(out.plan.doc[MARKER].length > 0);
  });

  it('strict + functional + converge: not stamped (the edge already holds the subject\'s one slot)', async () => {
    declare({ validationMode: 'strict' });
    const out = await planned(LABELS.functional, { stored: true });
    assert.equal(out.plan.op, 'converge', 'the fixture did not land on the stored edge');
    assert.ok(!writtenKeys(out).includes(MARKER), `a converge writes ${MARKER}`);
  });

  it('warn + functional + insert: not stamped (warn lets a second edge through; a marker would refuse it)', async () => {
    declare({ validationMode: 'warn' });
    const out = await planned(LABELS.functional);
    assert.equal(out.plan.op, 'insert');
    assert.ok(!(MARKER in out.plan.doc), `a warn space stamps ${MARKER}`);
  });

  it('off + functional + insert: not stamped', async () => {
    declare({ validationMode: 'off' });
    const out = await planned(LABELS.functional);
    assert.ok(!(MARKER in out.plan.doc), `an off space stamps ${MARKER}`);
  });

  it('no validation mode declared + functional + insert: not stamped', async () => {
    declare({});
    const out = await planned(LABELS.functional);
    assert.ok(!(MARKER in out.plan.doc), `a space with no mode stamps ${MARKER}`);
  });

  it('strict + a label that is not functional + insert: not stamped', async () => {
    declare({ validationMode: 'strict' });
    for (const label of [LABELS.plain, LABELS.endpoints]) {
      const out = await planned(label);
      assert.ok(!(MARKER in out.plan.doc), `a strict space stamps ${MARKER} on the non-functional label '${label}'`);
    }
  });

  it('warn + a label the schema does not declare + insert: not stamped (strict refuses it outright, which is not this rule)', async () => {
    declare({ validationMode: 'warn' });
    const out = await planned(LABELS.undeclared);
    assert.ok(!(MARKER in out.plan.doc), `an undeclared label is stamped with ${MARKER}`);
  });
});

describe('"strict" is ONE predicate, `validationRefuses`', () => {
  const read = (rel) => stripComments(readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
  // What a mode means lives in its leaf since Q-995 (`validation-mode.ts`); `schema-validation.ts` re-exports it.
  const SCHEMA = 'server/src/spaces/schema-validation.ts';
  const MODE = 'server/src/spaces/validation-mode.ts';

  it('is exported, and answers true for strict only', () => {
    assert.equal(typeof schemaValidation.validationRefuses, 'function',
      'spaces/schema-validation.js exports no `validationRefuses`: the stamp and applyValidation each decide what strict means');
    const { validationRefuses } = schemaValidation;
    assert.equal(validationRefuses({ validationMode: 'strict' }), true);
    assert.equal(validationRefuses({ validationMode: 'warn' }), false);
    assert.equal(validationRefuses({ validationMode: 'off' }), false);
    assert.equal(validationRefuses({}), false);
    assert.equal(validationRefuses(undefined), false);
  });

  // A boolean, not `assert.match`: a failing match prints the whole function body.
  const calls = (body) => /\bvalidationRefuses\(/.test(body);

  it('applyValidation asks it', () => {
    assert.ok(calls(bodyOf(read(SCHEMA), 'applyValidation', 'applyValidation')), 'applyValidation spells the strict test itself');
  });

  // The stamp is decided in ONE function, `guardIn(meta, from, label)` (plan-edge.ts), which takes the meta the write already read
  // (bundle-265 Q1: one meta read per write, so the guard and the schema stamp are decided from the same schema). `guardFor(spaceId, …)`
  // stays for the sites that decide what to LOAD before planning, and asks `guardIn`. A site that decides the stamp asks `guardIn`, and
  // `guardIn` asks the predicate — a site that spelled the strict test itself would be the second implementation this section is about.
  // `guardsIn` (pre-ship R1) is `guardIn` plus the symmetric pair's guard, asked with the same meta; a relabel asks it through `declareRelabel(spaceId, write.meta, ...)`.
  const asksGuardIn = (body) => /\bguardsIn\(|\bguardIn\(|\bdeclareRelabel\(\s*spaceId,\s*write\.meta\b/.test(body);
  const PLAN_EDGE = 'server/src/brain/write-plan/plan-edge.ts';

  it('`guardIn` is the one place that decides a stamp, and it asks validationRefuses; `guardFor` asks `guardIn`', () => {
    const src = read(PLAN_EDGE);
    assert.ok(/function\s+guardIn\s*\(/.test(src), 'plan-edge.ts declares no guardIn(meta, from, label): the guard cannot be decided from the meta the write read');
    assert.ok(calls(bodyOf(src, 'guardIn', 'guardIn')), 'guardIn decides the stamp without asking validationRefuses');
    const forBody = bodyOf(src, 'guardFor', 'guardFor');
    assert.ok(asksGuardIn(forBody) || calls(forBody), 'guardFor decides the stamp by a rule of its own');
  });

  it('the planner\'s stamp asks it (through guardIn, in edgeRefusal or planEdge, wherever the stamp is decided)', () => {
    const src = read(PLAN_EDGE);
    const decided = ['edgeRefusal', 'planEdge'].map(n => bodyOf(src, n, n)).join('\n');
    assert.ok(asksGuardIn(decided), 'the planner decides which writes are stamped without asking guardIn with the meta it validated with');
  });

  it('the relabel (`updateEdgeById`) asks it, so a relabel stamps by the same rule as a create', () => {
    const body = bodyOf(read('server/src/brain/edges.ts'), 'updateEdgeById', 'updateEdgeById');
    assert.ok(asksGuardIn(body), 'updateEdgeById decides the stamp of a relabel without asking guardIn with the meta it validated with');
  });

  it('`validationMode === \'strict\'` is spelled in exactly one place, inside validationRefuses', () => {
    const src = read(MODE);
    const spellings = [...src.matchAll(/validationMode\s*[!=]==?\s*'strict'/g)];
    assert.ok(spellings.length >= 1, 'no strict comparison found in validation-mode.ts: re-point this gate');
    const body = bodyOf(src, 'validationRefuses', 'validationRefuses');
    for (const m of spellings) {
      assert.ok(body.includes(m[0]), `\`${m[0]}\` is spelled outside validationRefuses`);
    }
  });
});

/*
 * Q-773 (D-75 C1): an inverse-functional label allows an OBJECT one edge, and its race guard is `_inverseFunctionalGuard`, the key of
 * `(to, label)` in a field and a unique index of its own (an F key of `Fluffy owns X` equals the IF key of `X owns Fluffy`, so one shared
 * field would refuse unrelated edges: probe-c1, P5). It is stamped by the same rule as the functional guard (`guardsIn`: strict, an
 * insert, the label declaring it), and as a member of the one guard class it is carried, dropped and withheld wherever the class is.
 * The relabel's restamp, the relink's drop and the arrival's carry run against a store: `an-inverse-functional-label-holds-one-edge-per-object-db`.
 */
describe('the inverse-functional guard is stamped exactly when a strict space inserts under an inverse-functional label', () => {
  const IF_MARKER = '_inverseFunctionalGuard';
  const OWNS = 'owns-one-only';
  let functionalSubjectKey;
  before(async () => { ({ functionalSubjectKey } = await import('../../server/dist/brain/functional-subject.js')); });

  function declareIf({ validationMode }) {
    const space = getConfig().spaces.find(s => s.id === SPACE);
    space.meta = { strictLinkage: false, ...(validationMode ? { validationMode } : {}),
      typeSchemas: { entity: { person: {} }, edge: { [OWNS]: { inverseFunctional: true }, plain: {} } } };
  }

  /** As `planned`, with the object minted too: nothing stored can be an edge INTO a record this batch minted, so its count needs no read. */
  async function plannedIf(label, { stored = false } = {}) {
    const view = new ReadSet(SPACE, async () => []);
    view.mint(TO);
    view.mint(FROM);
    view.noteWritten('entity', { _id: FROM, name: 'subject', type: 'person' }, false);
    view.noteWritten('entity', { _id: TO, name: 'object', type: 'person' }, false);
    if (stored) {
      const { edgeIdFor } = await import('../../server/dist/brain/edge-id.js');
      view.noteWritten('edge', {
        _id: edgeIdFor(FROM, TO, label), spaceId: SPACE, from: FROM, to: TO, label, tags: [], seq: 5,
        author: { instanceId: 'i-1', label: 'Test' }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }, false);
    }
    return planEdge(SPACE, { from: FROM, to: TO, label }, view);
  }

  it('strict + inverse-functional + insert: the document carries the key of (to, label), and no functional guard', async () => {
    declareIf({ validationMode: 'strict' });
    const out = await plannedIf(OWNS);
    assert.equal(out.plan.op, 'insert');
    assert.equal(out.plan.doc[IF_MARKER], functionalSubjectKey(TO, OWNS), `the planned insert carries no ${IF_MARKER} of (to, label): two writers into one object can both pass the count`);
    assert.ok(!(MARKER in out.plan.doc), `an inverse-functional label stamped ${MARKER}: it is not functional`);
  });

  it('strict + inverse-functional + converge: not stamped', async () => {
    declareIf({ validationMode: 'strict' });
    const out = await plannedIf(OWNS, { stored: true });
    assert.equal(out.plan.op, 'converge', 'the fixture did not land on the stored edge');
    assert.ok(!writtenKeys(out).includes(IF_MARKER), `a converge writes ${IF_MARKER}`);
  });

  it('warn and off + inverse-functional + insert, and strict + a plain label: not stamped', async () => {
    for (const validationMode of ['warn', 'off']) {
      declareIf({ validationMode });
      const out = await plannedIf(OWNS);
      assert.ok(!(IF_MARKER in out.plan.doc), `a ${validationMode} space stamps ${IF_MARKER}`);
    }
    declareIf({ validationMode: 'strict' });
    assert.ok(!(IF_MARKER in (await plannedIf('plain')).plan.doc), `a strict space stamps ${IF_MARKER} on a plain label`);
  });

  it('is a member of the one guard class: never exported or restored, unset by a relink and a relabel, dropped by a re-key, kept across a suppressed arrival', async () => {
    const lo = await import('../../server/dist/sync/local-only-fields.js');
    assert.ok(lo.WRITE_GUARD_FIELDS.has(IF_MARKER), `${IF_MARKER} is not a write guard`);
    assert.ok(lo.NOT_CARRIED_BY_BACKUP.has(IF_MARKER), 'an export or a restore would carry it');
    assert.ok(IF_MARKER in lo.UNSET_GUARD, 'a relink or a relabel would leave it');
    assert.ok(!(IF_MARKER in lo.rekeyedRow({ _id: 'a', [IF_MARKER]: 'k' }, { _id: 'b' })), 'a re-keyed row keeps it');
    assert.ok(lo.carriedFields({ restore: false, suppressed: true }).has(IF_MARKER), 'a suppressed arrival does not carry it');
    assert.ok(!lo.carriedFields({ restore: true, suppressed: false }).has(IF_MARKER), 'a restore carries it');
  });
});

/*
 * Q-1067: a label both symmetric AND functional holds one edge per end, and two writers at different ends (`Ann marriedTo Bob`,
 * `Bob marriedTo Cid`) carry functional guards of different subjects and symmetric guards of different pairs, so no index met them and both
 * landed. `_bothEndsGuard` is the sorted pair of both ends' functional keys, stamped by the functional guard's rule plus `symmetric`: strict,
 * an insert, a label declaring both. A label that is only functional or only symmetric must NOT get it: it would refuse a write the rule
 * allows (a person may be the object of many `reportsTo` edges, and a symmetric pair label allows many partners).
 *
 * Expected red at 44cc45d21 (red run by the lead): the strict symmetric functional insert carries no `_bothEndsGuard`.
 */
describe('the both-ends guard is stamped exactly when a strict space inserts under a label both symmetric and functional', () => {
  const BOTH = '_bothEndsGuard';
  const MARRIES = 'marries-one';
  const TWIN = 'twin-of';
  const BOSS = 'boss-of';
  let functionalSubjectKey;
  before(async () => { ({ functionalSubjectKey } = await import('../../server/dist/brain/functional-subject.js')); });

  function declareBoth({ validationMode }) {
    const space = getConfig().spaces.find(s => s.id === SPACE);
    space.meta = { strictLinkage: false, ...(validationMode ? { validationMode } : {}),
      typeSchemas: { entity: { person: {} }, edge: {
        [MARRIES]: { symmetric: true, functional: true }, [TWIN]: { symmetric: true }, [BOSS]: { functional: true }, plain: {},
      } } };
  }

  /** As `plannedIf`: both ends minted, so neither end's count needs a read. */
  async function plannedBoth(label, { stored = false } = {}) {
    const view = new ReadSet(SPACE, async () => []);
    view.mint(TO);
    view.mint(FROM);
    view.noteWritten('entity', { _id: FROM, name: 'subject', type: 'person' }, false);
    view.noteWritten('entity', { _id: TO, name: 'object', type: 'person' }, false);
    if (stored) {
      const { edgeIdFor } = await import('../../server/dist/brain/edge-id.js');
      view.noteWritten('edge', {
        _id: edgeIdFor(FROM, TO, label), spaceId: SPACE, from: FROM, to: TO, label, tags: [], seq: 5,
        author: { instanceId: 'i-1', label: 'Test' }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }, false);
    }
    return planEdge(SPACE, { from: FROM, to: TO, label }, view);
  }

  it('strict + symmetric and functional + insert: the document carries the sorted pair of both ends\' keys, beside the functional guard', async () => {
    declareBoth({ validationMode: 'strict' });
    const out = await plannedBoth(MARRIES);
    assert.equal(out.plan.op, 'insert');
    assert.deepEqual(out.plan.doc[BOTH], [functionalSubjectKey(FROM, MARRIES), functionalSubjectKey(TO, MARRIES)].sort(),
      `the planned insert carries no ${BOTH} of both ends: two writers at different ends both pass the planner's count`);
    assert.equal(out.plan.doc[MARKER], functionalSubjectKey(FROM, MARRIES), `the functional guard is no longer stamped beside ${BOTH}`);
  });

  it('every row of mode x symmetric x functional: only strict + both stamps it; a converge never does', async () => {
    const rows = [];
    for (const validationMode of ['strict', 'warn', 'off', undefined]) {
      declareBoth({ validationMode });
      for (const label of [MARRIES, TWIN, BOSS, 'plain']) {
        const out = await plannedBoth(label);
        rows.push(`${validationMode ?? 'none'} ${label}: ${out.plan.op} ${BOTH in (out.plan.doc ?? {}) ? 'stamped' : 'none'}`);
      }
    }
    declareBoth({ validationMode: 'strict' });
    const converge = await plannedBoth(MARRIES, { stored: true });
    rows.push(`strict ${MARRIES} stored: ${converge.plan.op} ${writtenKeys(converge).includes(BOTH) ? 'stamped' : 'none'}`);
    assert.deepEqual(rows, [
      `strict ${MARRIES}: insert stamped`, `strict ${TWIN}: insert none`, `strict ${BOSS}: insert none`, 'strict plain: insert none',
      `warn ${MARRIES}: insert none`, `warn ${TWIN}: insert none`, `warn ${BOSS}: insert none`, 'warn plain: insert none',
      `off ${MARRIES}: insert none`, `off ${TWIN}: insert none`, `off ${BOSS}: insert none`, 'off plain: insert none',
      `none ${MARRIES}: insert none`, `none ${TWIN}: insert none`, `none ${BOSS}: insert none`, 'none plain: insert none',
      `strict ${MARRIES} stored: converge none`,
    ]);
  });

  it('is a member of the one guard class: never exported or restored, unset by a relink and a relabel, dropped by a re-key, kept across a suppressed arrival', async () => {
    const lo = await import('../../server/dist/sync/local-only-fields.js');
    assert.ok(lo.WRITE_GUARD_FIELDS.has(BOTH), `${BOTH} is not a write guard`);
    assert.ok(lo.LOCAL_ONLY_FIELDS.has(BOTH), `${BOTH} is not local-only: a push would send it to every peer`);
    assert.ok(lo.NOT_CARRIED_BY_BACKUP.has(BOTH), 'an export or a restore would carry it');
    assert.ok(BOTH in lo.UNSET_GUARD, 'a relink or a relabel would leave it');
    assert.ok(!(BOTH in lo.rekeyedRow({ _id: 'a', [BOTH]: ['k1', 'k2'] }, { _id: 'b' })), 'a re-keyed row keeps it');
    assert.ok(lo.carriedFields({ restore: false, suppressed: true }).has(BOTH), 'a suppressed arrival does not carry it');
    assert.ok(!lo.carriedFields({ restore: true, suppressed: false }).has(BOTH), 'a restore carries it');
  });
});
