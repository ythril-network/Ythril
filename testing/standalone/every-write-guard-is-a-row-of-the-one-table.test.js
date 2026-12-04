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
    assert.deepEqual([...ifRow.subjectFields].sort(), ['label', 'to']);
    assert.equal(ifRow.keyOf(row), functionalSubjectKey('Fluffy', 'owns'));
    assert.equal(table.WRITE_GUARDS['_functionalGuard'].keyOf(row), functionalSubjectKey('Bob', 'owns'));
    for (const [field, guard] of Object.entries(table.WRITE_GUARDS)) {
      const own = guard.keyOf(row);
      assert.equal(typeof own, 'string', `${field}: no key for a whole row`);
      assert.equal(table.guardFieldNamesItsEdge(field, { ...row, [field]: own }), true, `${field}: its own key does not name its edge`);
      assert.equal(table.guardFieldNamesItsEdge(field, { ...row, to: 'Rex', from: 'Mia', [field]: own }), false, `${field}: another relationship's key names it`);
      assert.equal(table.guardFieldNamesItsEdge(field, { label: 7, [field]: own }), false, `${field}: a row whose fields are not strings names something`);
    }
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
