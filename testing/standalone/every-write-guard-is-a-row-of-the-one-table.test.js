/**
 * Every write guard is a row of THE one per-guard table, `WRITE_GUARDS` (server/src/brain/guard-names-its-edge.ts), and no source outside its
 * homes names a guard one by one (Q-773, D-75 row C1).
 *
 * ## What it prevents
 *
 * A write guard (`_functionalGuard`, `_symmetricGuard`, `_inverseFunctionalGuard`) is a field a unique index collides on, a pure function of the
 * edge it sits on. The classification (`WRITE_GUARD_FIELDS`, sync/local-only-fields.ts) carries a new guard to every set-driven writer, but the
 * consumers that need to know WHAT a guard is a function of were hand lists: `GUARD_FIELDS` (the heal loop, the commit's guard list), the index
 * rows, the arrival's carry, the fork keep's skip and the dry run's phantom check each named the functional guard, or the functional and the
 * symmetric one, by hand. Probe-c1 put a third guard into the classification and every one of those sites skipped it (B-773-1, B-773-2): the
 * heal would never clear an inverse-functional phantom, the arrival would carry it while `to` moved, and the dry run would never see it.
 * Bundle-274's Full run failed five times on exactly that class of hand list.
 *
 * ## What holds
 *
 * - The table's keys equal `WRITE_GUARD_FIELDS`, and `GUARD_FIELDS` is those keys: a guard added to one and not the other fails here.
 * - Each row answers what its guard is a function of: the inverse-functional guard is the key of `(to, label)`, and a row's own key names its
 *   edge while another relationship's does not. A value that is not a string names nothing, never a throw.
 * - A guard's value is a string or, for the both-ends guard of a symmetric functional label (Q-1067), the sorted array of both ends' keys;
 *   `guardKeys` and `sameGuard` say what a value holds and when two are one guard, for any value, so no consumer compares with `!==`.
 * - `EDGE_GUARD_INDEXES` indexes exactly the table's fields.
 * - No source outside the homes names a guard's constant (`FUNCTIONAL_GUARD`, ...) or quotes its field name in code. The homes are the
 *   classification, the table, and the planner's one stamping decision (`guardsIn`); `config/types.ts` declares the stored fields of
 *   `EdgeDoc` (the stored-field gate reads them there).
 *
 * The guard names are read from the classification itself (each `export const X = '<field>'` whose field `WRITE_GUARD_FIELDS` holds), so a
 * fourth guard is covered without editing this gate.
 *
 * ## Seen red
 *
 * At 523e8489c: guard-names-its-edge exports no `WRITE_GUARDS`, the classification holds no `_inverseFunctionalGuard`, and the hand sites
 * (fork-keep.ts, forks.ts, arrivals.ts, heal-stale-marker.ts, edge-guard-index.ts, functional-subject.ts, validate-stored-edges.ts) name the
 * guards one by one. Mutation after the change: re-add fork-keep's hand pair (`f === FUNCTIONAL_GUARD || f === SYMMETRIC_GUARD`) and the
 * hand-site case goes red naming fork-keep.ts.
 *
 * Expected red at 44cc45d21 (Q-1067, red run by the lead): the table has no both-ends row and exports no `guardKeys` or `sameGuard`.
 *
 * Run: node --test testing/standalone/every-write-guard-is-a-row-of-the-one-table.test.js   (after the schema and server builds)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, trackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';
import { withoutBodyOf } from './_structural-window.mjs';

const CLASSIFICATION = 'server/src/sync/local-only-fields.ts';
const TABLE = 'server/src/brain/guard-names-its-edge.ts';
const PLANNER = 'server/src/brain/write-plan/plan-edge.ts';
const EDGE_DOC = 'server/src/config/types.ts';

/** The homes, each with what of it may name a guard one by one and why. */
const HOMES = {
  [CLASSIFICATION]: { why: 'declares each guard\'s name and the class', strip: null },
  [TABLE]: { why: 'THE per-guard table: what each guard is a function of', strip: null },
  [PLANNER]: { why: '`guardsIn` is the one decision of which guards an insert and a relabel carry', strip: 'guardsIn' },
  [EDGE_DOC]: { why: 'EdgeDoc declares the stored fields (bare property names, no constant)', strip: null, fieldsOnly: true },
};

let lo; let table; let edgeIndex; let functionalSubjectKey;
before(async () => {
  lo = await import('../../server/dist/sync/local-only-fields.js');
  table = await import('../../server/dist/brain/guard-names-its-edge.js');
  edgeIndex = await import('../../server/dist/spaces/edge-guard-index.js');
  ({ functionalSubjectKey } = await import('../../server/dist/brain/functional-subject.js'));
});

/** The guards as the classification declares them: `{ constant, field }` for each `export const X = '<field>'` whose field is a write guard. */
function guardNames() {
  const src = readFileSync(join(REPO_ROOT, CLASSIFICATION), 'utf8');
  const out = [];
  for (const m of src.matchAll(/^export\s+const\s+([A-Z_]+)\s*=\s*'([^']+)'/gm)) if (lo.WRITE_GUARD_FIELDS.has(m[2])) out.push({ constant: m[1], field: m[2] });
  return out;
}

describe('the one table', () => {
  it('the classification holds the inverse-functional guard', () => {
    assert.ok(lo.WRITE_GUARD_FIELDS.has('_inverseFunctionalGuard'), `WRITE_GUARD_FIELDS: ${[...lo.WRITE_GUARD_FIELDS]}`);
  });

  it('WRITE_GUARDS\' keys equal WRITE_GUARD_FIELDS, and GUARD_FIELDS is those keys', () => {
    assert.ok(table.WRITE_GUARDS && typeof table.WRITE_GUARDS === 'object', 'guard-names-its-edge exports no WRITE_GUARDS table');
    assert.deepEqual(Object.keys(table.WRITE_GUARDS).sort(), [...lo.WRITE_GUARD_FIELDS].sort());
    assert.deepEqual([...table.GUARD_FIELDS].sort(), [...lo.WRITE_GUARD_FIELDS].sort());
    assert.equal(guardNames().length, lo.WRITE_GUARD_FIELDS.size, 'a write guard field has no exported constant in the classification');
  });

  it('each row says what its guard is a function of: the inverse-functional guard keys (to, label), and only its own key names its edge', () => {
    const row = { from: 'Bob', to: 'Fluffy', label: 'owns' };
    const ifRow = table.WRITE_GUARDS?.['_inverseFunctionalGuard'];
    assert.ok(ifRow, 'the table has no inverse-functional row');
    // Q-879: and of the period's end: a cardinality guard sits on an open-ended edge only.
    assert.deepEqual([...ifRow.subjectFields].sort(), ['label', 'to', 'validUntil']);
    assert.equal(ifRow.keyOf(row), functionalSubjectKey('Fluffy', 'owns'));
    assert.equal(table.WRITE_GUARDS['_functionalGuard'].keyOf(row), functionalSubjectKey('Bob', 'owns'));
    for (const [field, guard] of Object.entries(table.WRITE_GUARDS)) {
      const own = guard.keyOf(row);
      // A guard value is a string or an array of strings (Q-1067): `guardKeys` says which strings it holds, none for anything else.
      assert.ok(table.guardKeys(own).length > 0, `${field}: no key for a whole row (${JSON.stringify(own)})`);
      assert.equal(table.guardFieldNamesItsEdge(field, { ...row, [field]: own }), true, `${field}: its own key does not name its edge`);
      assert.equal(table.guardFieldNamesItsEdge(field, { ...row, to: 'Rex', from: 'Mia', [field]: own }), false, `${field}: another relationship's key names it`);
      assert.equal(table.guardFieldNamesItsEdge(field, { label: 7, [field]: own }), false, `${field}: a row whose fields are not strings names something`);
    }
  });

  /*
   * Q-1067: a label both symmetric and functional holds one edge per END, and two writers at different ends (`Ann marriedTo Bob`,
   * `Bob marriedTo Cid`) meet only in a value that holds both ends' keys. `_bothEndsGuard` is that value: the sorted, de-duplicated pair
   * `[functionalSubjectKey(from, label), functionalSubjectKey(to, label)]`, a pure function of `(from, to, label)`, an array the unique index
   * refuses a second document sharing ANY element of.
   */
  it('the both-ends guard keys (from, to, label) as the sorted pair of the ends\' keys; a live array names its edge, a moved end\'s or a lone string does not', () => {
    const both = table.WRITE_GUARDS?.['_bothEndsGuard'];
    assert.ok(both, 'the table has no both-ends row: two writers at different ends of a symmetric functional label meet in no guard');
    assert.deepEqual([...both.subjectFields].sort(), ['from', 'label', 'to', 'validUntil']);
    assert.equal(both.raceLost, 'functional', 'a race lost on the both-ends guard is the functional rule\'s race');
    const ann = functionalSubjectKey('Ann', 'marriedTo');
    const bob = functionalSubjectKey('Bob', 'marriedTo');
    const cid = functionalSubjectKey('Cid', 'marriedTo');
    const pair = [ann, bob].sort();
    const marriage = { from: 'Ann', to: 'Bob', label: 'marriedTo' };
    assert.deepEqual(both.keyOf(marriage), pair);
    assert.deepEqual(both.keyOf({ from: 'Bob', to: 'Ann', label: 'marriedTo' }), pair, 'the two directions of one pair key differently');
    assert.deepEqual(both.keyOf({ from: 'Ann', to: 'Ann', label: 'marriedTo' }), [ann], 'a self-loop holds its one end\'s key once');
    assert.equal(both.keyOf({ from: 'Ann', to: 7, label: 'marriedTo' }), undefined, 'an end that is not a string has a key');
    assert.equal(table.guardFieldNamesItsEdge('_bothEndsGuard', { ...marriage, _bothEndsGuard: pair }), true, 'a live array does not name its edge');
    assert.equal(table.guardFieldNamesItsEdge('_bothEndsGuard', { ...marriage, to: 'Cid', _bothEndsGuard: pair }), false,
      'an array stamped for Ann and Bob names the edge after its end moved to Cid: a phantom holding Bob\'s slot');
    assert.equal(table.guardFieldNamesItsEdge('_bothEndsGuard', { ...marriage, _bothEndsGuard: [ann, cid].sort() }), false, 'another pair\'s array names it');
    assert.equal(table.guardFieldNamesItsEdge('_bothEndsGuard', { ...marriage, _bothEndsGuard: ann }), false, 'a lone string names a both-ends edge');
    assert.equal(table.guardFieldNamesItsEdge('_bothEndsGuard', { ...marriage, _bothEndsGuard: [...pair].reverse() }), false, 'an unsorted array names it');
    assert.equal(table.guardFieldNamesItsEdge('_functionalGuard', { ...marriage, _functionalGuard: [ann] }), false, 'an array names a string guard\'s edge');
  });

  /*
   * Q-879: a functional label holds "at most one at a time", so its race guard sits on an open-ended edge only: a closed period is held by the count
   * of overlapping periods, and a cardinality guard found on one is a phantom the heal clears. The symmetric guard keys the start, as the edge's id does.
   */
  it('the cardinality guards key nothing on a closed period, and the symmetric guard keys the start of the period when set', () => {
    const open = { from: 'Ada', to: 'Acme', label: 'works_at', validFrom: '2024-01-01T00:00:00.000Z' };
    const closed = { ...open, validUntil: '2026-01-01T00:00:00.000Z' };
    for (const field of ['_functionalGuard', '_inverseFunctionalGuard', '_bothEndsGuard']) {
      const guard = table.WRITE_GUARDS[field];
      assert.ok(table.guardKeys(guard.keyOf(open)).length > 0, `${field}: no key on an open-ended edge`);
      assert.equal(guard.keyOf(closed), undefined, `${field}: a key on a closed period, so a second job after it ended would be refused`);
      assert.equal(table.guardFieldNamesItsEdge(field, { ...closed, [field]: guard.keyOf(open) }), false, `${field}: a guard on a closed period names its edge`);
    }
    const sym = table.WRITE_GUARDS['_symmetricGuard'];
    const { validFrom, ...noStart } = open;
    assert.ok(validFrom);
    assert.notEqual(sym.keyOf(open), sym.keyOf({ ...open, validFrom: '2020-01-01T00:00:00.000Z' }), 'two starts of one pair share a symmetric guard');
    assert.notEqual(sym.keyOf(open), sym.keyOf(noStart), 'a start and none share a symmetric guard');
    assert.equal(sym.keyOf({ from: 'Acme', to: 'Ada', label: 'works_at', validFrom: open.validFrom }), sym.keyOf(open), 'the two directions of one period key apart');
  });

  it('guardKeys and sameGuard are total: a string or an array of strings holds keys, anything else none, and two values are one guard only when equal in order', () => {
    assert.equal(typeof table.guardKeys, 'function', 'guard-names-its-edge exports no guardKeys: each consumer would decide what a guard value holds');
    assert.equal(typeof table.sameGuard, 'function', 'guard-names-its-edge exports no sameGuard: each consumer would compare a guard with !==');
    assert.deepEqual(table.guardKeys('k1'), ['k1']);
    assert.deepEqual(table.guardKeys(['k1', 'k2']), ['k1', 'k2']);
    for (const malformed of [['k1', 7], [null], 7, null, undefined, { k: 'k1' }]) {
      assert.deepEqual(table.guardKeys(malformed), [], `guardKeys(${JSON.stringify(malformed)}) holds keys: a hand-edited value would name an edge`);
    }
    assert.equal(table.sameGuard('k1', 'k1'), true);
    assert.equal(table.sameGuard(['k1', 'k2'], ['k1', 'k2']), true, 'two equal arrays (two reads of one stored value) are not one guard');
    assert.equal(table.sameGuard(['k1', 'k2'], ['k2', 'k1']), false);
    assert.equal(table.sameGuard(['k1'], ['k1', 'k2']), false);
    assert.equal(table.sameGuard('k1', ['k1']), false, 'a string and an array holding it are one guard');
    assert.equal(table.sameGuard('k1', 'k2'), false);
    assert.equal(table.sameGuard(undefined, undefined), false, 'two absent guards are one guard');
  });

  it('EDGE_GUARD_INDEXES indexes exactly the table\'s guards', () => {
    assert.deepEqual(edgeIndex.EDGE_GUARD_INDEXES.map(ix => ix.field).sort(), [...lo.WRITE_GUARD_FIELDS].sort());
  });
});

describe('no source outside the homes names a guard one by one', () => {
  it('every server source names the guards through the table or the class', () => {
    const names = guardNames();
    assert.ok(names.length >= 2, `found ${names.length} guard constants in ${CLASSIFICATION}: the derivation lost them`);
    const constants = new RegExp(`\\b(?:${names.map(n => n.constant).join('|')})\\b`);
    const fields = new RegExp(`(?:\\b|')(?:${names.map(n => n.field).join('|')})\\b`);
    const found = [];
    for (const file of trackedSources(SERVER_CODE_ROOTS, { untracked: true })) {
      if (!/\.ts$/.test(file) || file === CLASSIFICATION || file === TABLE) continue;
      // An import is not a use: the constant is named where it decides something.
      let src = stripComments(readFileSync(join(REPO_ROOT, file), 'utf8')).replace(/^import\s[^;]*;/gm, '');
      const home = HOMES[file];
      if (home?.strip) src = withoutBodyOf(src, home.strip);
      if (constants.test(src)) found.push(`${file}: names ${src.match(constants)[0]}`);
      else if (!home?.fieldsOnly && fields.test(src)) found.push(`${file}: spells ${src.match(fields)[0]}`);
    }
    assert.deepEqual(found, [], 'these name a write guard one by one: read WRITE_GUARDS (what a guard is a function of), WRITE_GUARD_FIELDS or UNSET_GUARD (the class), or decide it in guardsIn');
  });
});
