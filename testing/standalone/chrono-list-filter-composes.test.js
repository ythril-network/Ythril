/**
 * The chrono `status` filter finds every overdue entry, and no clause silently erases another.
 *
 * ## CH-1 — the entries a caller marked were invisible to the filter that names them
 *
 * `overdue` is DERIVED on read (C5): an entry stored `upcoming`/`active` whose due moment has passed is
 * returned as `overdue`. The list filter was translated to match that — and ONLY that:
 *
 * ```js
 * query['status'] = { $in: ['upcoming', 'active'] };
 * query['$expr']  = { $lt: [refDate, now] };
 * ```
 *
 * But `overdue` is a legal STORED value on every write door — the enum accepts it on `save_chrono`,
 * `update_chrono`, `save_bulk`, both REST routes, and the Brain UI's own status dropdown — and
 * `deriveChronoStatus` passes a stored one straight through. So `status: "overdue"` returned the entries
 * nobody had touched and hid the ones somebody had deliberately marked. Backwards.
 *
 * ## Why the fix needed an accumulator rather than one more clause
 *
 * Matching both kinds needs an `$or`, and the substring search is an `$or` too. Assigned to one key, the
 * later one ERASES the earlier constraint, silently and in the WIDENING direction. So compound clauses
 * accumulate into one `$and`. The point of these tests is less the `overdue` fix than that combinations
 * survive: an erased clause throws nothing, logs nothing, and returns MORE rows.
 *
 * ## Exercised, not grepped, on what the door runs
 *
 * These are real calls of `resolvePredicate` (the predicate the `filter` tool reads each member with, on MCP and on `POST /api/filter`)
 * and of `chronoStatusPredicate` (the clause and its clock decision). They were calls of `buildChronoQuery`, the builder of the chrono
 * list route; the route was deleted at `B-9` and the builder outlived it with no runtime caller, so it was deleted in bundle-275 (Q-771)
 * and these cases re-anchored to the door that serves the question now. Its `tags`/`tagsAny`/`after`/`before` cases went with it: no
 * door takes those arguments.
 *
 * Run: node --test testing/standalone/chrono-list-filter-composes.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A config with the one space the cases read (no schema): `resolvePredicate` reads the member's meta for its due-date policy.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrono-composes-'));
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ instanceId: 'chrono-composes', instanceLabel: 'chrono composes', tokens: [], networks: [],
  spaces: [{ id: 's1', label: 'S1', folders: [], meta: {} }] }), { mode: 0o600 });
process.env['CONFIG_PATH'] = path.join(dir, 'config.json');

let resolvePredicate, chronoStatusPredicate, deriveChronoStatus;
before(async () => {
  (await import('../../server/dist/config/loader.js')).loadConfig();
  ({ resolvePredicate } = await import('../../server/dist/brain/list-decorations.js'));
  ({ chronoStatusPredicate } = await import('../../server/dist/brain/chrono.js'));
  ({ deriveChronoStatus } = await import('../../server/dist/brain/chrono-status.js'));
});

const NOW = new Date('2026-08-16T12:00:00Z');
/** The predicate the `filter` door reads a member (one with no schema) with, for a derived-status chrono call. */
function build(filter, args = {}) {
  const r = resolvePredicate('chrono', { deriveStatus: true, ...args }, filter, 's1');
  assert.ok(!('error' in r), `refused: ${r.error}`);
  return r.predicate;
}

/** Every branch of an `$and` accumulator, flattened, so a test can ask "is this constraint still here". */
const clauses = (query) => [query, ...(query['$and'] ?? [])];
const someClause = (query, pred) => clauses(query).some(pred);

describe('status: overdue matches BOTH kinds', () => {
  it('the derived ones — stored upcoming/active, past due', () => {
    const or = build({ status: 'overdue' })['$or'];
    const derived = or.find(b => b['status']?.['$in']);
    assert.deepEqual(derived['status']['$in'], ['upcoming', 'active']);
    assert.ok(derived['$expr']['$lt'], 'compared against the clock, less-than the due moment');
  });

  it('AND an entry a caller stored as overdue — the half that was missing', () => {
    const or = build({ status: 'overdue' })['$or'];
    assert.ok(or.some(b => b['status'] === 'overdue'),
      'the enum accepts `overdue` on every write door, so a stored one must be findable');
  });

  it('and the stored one is consistent with what the derivation returns for it', () => {
    // If `deriveChronoStatus` ever stopped passing a stored `overdue` through, matching it here would
    // return rows the caller then sees under a different status.
    assert.equal(deriveChronoStatus({ status: 'overdue', startsAt: '2027-01-01T00:00:00Z' }, NOW), 'overdue');
  });
});

describe('the other status branches are unchanged', () => {
  it('upcoming and active still EXCLUDE the now-overdue ones', () => {
    for (const s of ['upcoming', 'active']) {
      const query = build({ status: s });
      assert.equal(query['status'], s);
      assert.ok(query['$expr']['$gte'], `${s} must exclude entries whose due moment has passed`);
    }
  });

  it('completed and cancelled are plain matches with no clock in them', () => {
    // set-claim: a deliberate SUBSET, not a set -- the two statuses with no clock in them, contrasted
    // with the clocked ones in the case above. Naming all five here would assert the opposite rule.
    for (const s of ['completed', 'cancelled']) {
      const query = build({ status: s });
      assert.equal(query['status'], s);
      assert.equal(query['$expr'], undefined, 'nothing to derive');
      assert.equal(chronoStatusPredicate(s, NOW).comparesAgainstTheClock, false);
    }
  });
});

describe('the scan budget follows the DECISION, not the query shape', () => {
  /**
   * The list route chose its `maxTimeMS` by asking `query['$expr'] ? SHORT : 60_000`. Moving the `overdue`
   * comparison inside an `$or` removes that top-level key while the per-document evaluation stays — so the
   * budget would have quietly gone back to 60 s on the one filter that got MORE expensive. A guard on the
   * wrong axis: it read the shape instead of the reason.
   */
  it('overdue compares against the clock even though $expr is no longer top-level', () => {
    const { clause, comparesAgainstTheClock } = chronoStatusPredicate('overdue', NOW);
    assert.equal(clause['$expr'], undefined, 'it lives inside the $or now — this is the trap');
    assert.equal(comparesAgainstTheClock, true, 'and the budget must still know that');
  });

  it('upcoming/active too', () => {
    assert.equal(chronoStatusPredicate('active', NOW).comparesAgainstTheClock, true);
  });
});

describe('no clause erases another', () => {
  it('status + search keeps both — the collision the fix would have introduced', () => {
    const query = build({ status: 'overdue' }, { search: 'launch' });
    assert.ok(someClause(query, c => c['$or']?.some(b => b['status'] === 'overdue')),
      'the status disjunction survived');
    assert.ok(someClause(query, c => c['$or']?.some(b => b['title'] ?? b['description'])),
      'and so did the substring search');
    assert.equal(query['$and'].length, 2, 'two independent constraints, ANDed');
  });

  it('status + tag + search keeps all three', () => {
    const query = build({ status: 'overdue' }, { tag: 'rel', search: 'x' });
    assert.ok(someClause(query, c => c['$or']?.some(b => b['status'] === 'overdue')), 'status survived');
    assert.match(JSON.stringify(query), /"tags":\{"\$regex":"rel"/, 'the tag box survived');
    assert.ok(someClause(query, c => c['$or']?.some(b => b['title'])), 'search survived');
    assert.equal(query['$and'].length, 3, 'status, tag, search — none dropped');
  });

  it('nothing ever assigns a bare top-level $or beside another clause', () => {
    // The erasure was possible because two writers shared one key. Nothing may write it directly again.
    for (const [f, a] of [[{}, { search: 'x' }], [{ status: 'overdue' }, { search: 'x' }]]) {
      assert.equal(build(f, a)['$or'], undefined,
        `\`${JSON.stringify({ ...f, ...a })}\` put an $or at the top level, where the next writer would overwrite it`);
    }
  });

  it('and a filter with nothing to derive stays the caller\'s, byte for byte — no empty $and', () => {
    const caller = { type: 'deadline' };
    assert.deepEqual(build(caller), caller, 'an accumulator that always fires makes every query harder to read');
  });
});
