/**
 * The start of an edge's period (`validFrom`) is part of the edge's identity when it is set, so two periods of one relationship are two edges,
 * and a functional label counts only the periods that overlap (Q-879, bundle-325 row A3; owner decision D-84).
 *
 * ## The rule
 *
 * Owner, D-84: "On our automations lets model as two edges." Two employments of Ada at Acme are two edges, so their identities must differ, and
 * they differ only in when each began. So `edgeIdFor` appends `validFrom` — AFTER the kinds, and ONLY when it is set:
 *
 * - **an edge without a start keeps its id byte for byte.** Every edge stored before this change has no start, and every peer on an older
 *   build derives without one; appending unconditionally would split every ordinary edge on a mixed-version network. The golden id of
 *   `an-edge-id-includes-its-endpoint-kinds.test.js` is asserted again here with the start stated absent.
 * - **an edge with a start derives a new id, pinned to a literal** measured from the length-prefixed encoding written out by hand (a test
 *   that derives its expectation from the function it checks cannot notice a re-derivation).
 * - **two starts are two ids, and a start is never confused with a kind**: the parts are length-prefixed, so four parts and five parts never meet.
 *
 * And the functional count (`functional-subject.ts`, the one definition the planner and the store's guard share) counts at a subject only the
 * other edges whose period OVERLAPS the edge being written, read half-open (`[validFrom, validUntil)`, an absent bound open): a second job after
 * the first ended is no second edge at a time, a job that ends when the next starts does not overlap it.
 *
 * ## Every derivation site passes the start
 *
 * A site that derives an edge's id without the start derives another edge's id for every edge with one (a merge would call two periods one
 * duplicate and delete the second). Scoped from the shape of a call over every tracked server source; a site that has no period to pass says
 * why in `an-edge-period-start-joins-its-identity.allow.json` (a reason and a review date per entry).
 *
 * ## Seen red
 *
 * On the tests-only commit `edgeIdFor` ignores a sixth argument, so the pinned id, the two-starts case and the overlap cases fail; the sweep
 * finds every caller passing five arguments.
 *
 * Run: node --test testing/standalone/an-edge-period-start-joins-its-identity.test.js  (requires a prior `npm run build` in server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripComments } from './_strip-comments.mjs';
import { argumentsOf } from './_structural-window.mjs';
import { trackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';

const { edgeIdFor } = await import('../../server/dist/brain/edge-id.js');
const { otherEdgesAtSubject } = await import('../../server/dist/brain/functional-subject.js');

const A = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const B = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

/** The shipped id of `(A)-[depends_on]->(B)`, as `an-edge-id-includes-its-endpoint-kinds.test.js` pins it. Never recomputed. */
const GOLDEN_ENTITY_EDGE = 'fa7d2d98-7b0e-5240-9102-8fea715712d0';
/** uuidv5 of `36:<A>36:<B>8:works_at24:2020-01-01T00:00:00.000Z` under the edge namespace, written out by hand. Never recomputed. */
const GOLDEN_PERIOD_EDGE = '3af3641a-0f3a-5e3e-99e0-09a90e3d6c39';
/** The same with an entity `from` and a fact `to`: the kinds, then the start. */
const GOLDEN_PERIOD_FACT_EDGE = 'f4ad749c-00de-5e2f-8e74-b2ea1d049e62';

const Y2020 = '2020-01-01T00:00:00.000Z';
const Y2023 = '2023-01-01T00:00:00.000Z';
const Y2024 = '2024-01-01T00:00:00.000Z';

describe('the start of a period joins an edge\'s identity only when it is set', () => {
  it('an edge without a start derives the id it always did, the start stated absent', () => {
    assert.equal(edgeIdFor(A, B, 'depends_on', undefined, undefined, undefined), GOLDEN_ENTITY_EDGE);
    assert.equal(edgeIdFor(A, B, 'depends_on', 'entity', 'entity', undefined), GOLDEN_ENTITY_EDGE);
  });

  it('an edge with a start derives the pinned id: the start appended after the kinds', () => {
    assert.equal(edgeIdFor(A, B, 'works_at', undefined, undefined, Y2020), GOLDEN_PERIOD_EDGE);
    assert.equal(edgeIdFor(A, B, 'works_at', 'entity', 'entity', Y2020), GOLDEN_PERIOD_EDGE, 'an entity end stated derives what an absent one does');
    assert.equal(edgeIdFor(A, B, 'works_at', 'entity', 'fact', Y2020), GOLDEN_PERIOD_FACT_EDGE);
  });

  it('two starts are two edges, and a start is never one of the kinds', () => {
    const ids = new Map();
    for (const [what, id] of [
      ['no start', edgeIdFor(A, B, 'works_at')],
      ['2020', edgeIdFor(A, B, 'works_at', undefined, undefined, Y2020)],
      ['2024', edgeIdFor(A, B, 'works_at', undefined, undefined, Y2024)],
      ['fact end, no start', edgeIdFor(A, B, 'works_at', 'entity', 'fact')],
      ['fact end, 2020', edgeIdFor(A, B, 'works_at', 'entity', 'fact', Y2020)],
      // A start whose text is a kind's: four parts against five, which the length prefixes keep apart.
      ['a start spelled like a kind', edgeIdFor(A, B, 'works_at', undefined, undefined, 'fact')],
    ]) {
      assert.equal(ids.get(id), undefined, `${what} derives the id of ${ids.get(id)}`);
      ids.set(id, what);
    }
  });
});

describe('a functional label counts only the periods that overlap', () => {
  const at = (to, validFrom, validUntil) => ({
    from: A, to, label: 'works_at', ...(validFrom ? { validFrom } : {}), ...(validUntil ? { validUntil } : {}),
  });
  const stored = [at('acme', Y2020, Y2023)];

  for (const [why, edge, expected] of [
    ['a job that starts after the first ended', at('beta', Y2024), 0],
    ['a job that starts the instant the first ended (half-open)', at('beta', Y2023), 0],
    ['a job that ended before the first began', at('beta', '2010-01-01T00:00:00.000Z', Y2020), 0],
    ['a job that began inside the first', at('beta', '2022-01-01T00:00:00.000Z'), 1],
    ['a job with no period (it holds always)', at('beta'), 1],
    ['a job open at its start that ends inside the first', at('beta', undefined, '2021-01-01T00:00:00.000Z'), 1],
  ]) {
    it(`${why}: ${expected} other edge${expected === 1 ? '' : 's'}`, () => {
      assert.equal(otherEdgesAtSubject(stored, edge), expected);
    });
  }

  it('a second period of the SAME relationship is another edge at the subject when it overlaps, none when it does not', () => {
    assert.equal(otherEdgesAtSubject(stored, at('acme', Y2024)), 0, 'Ada at Acme again from 2024 is a second edge, and no overlap');
    assert.equal(otherEdgesAtSubject(stored, at('acme', '2021-01-01T00:00:00.000Z')), 1, 'Ada at Acme from 2021 overlaps the 2020 period');
    assert.equal(otherEdgesAtSubject(stored, at('acme', Y2020, Y2023)), 0, 'the edge itself is not its own duplicate');
  });
});

describe('every derivation site passes the start', () => {
  const allowed = JSON.parse(readFileSync(new URL('./an-edge-period-start-joins-its-identity.allow.json', import.meta.url), 'utf8')).entries;

  it('the allowlist names a reason and a review date that has not passed for each entry', () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const e of allowed) {
      assert.ok(typeof e.reason === 'string' && e.reason.length > 20, `${e.file}: no reason`);
      assert.match(e.reviewBy ?? '', /^\d{4}-\d{2}-\d{2}$/, `${e.file}: no review date`);
      assert.ok(e.reviewBy >= today, `${e.file}: its review date ${e.reviewBy} has passed`);
    }
  });

  it('every caller of edgeIdFor passes a sixth argument, the start, or is allowed with its reason', () => {
    const found = trackedSources(SERVER_CODE_ROOTS)
      .filter(f => !f.endsWith('brain/edge-id.ts'))
      .flatMap(f => {
        const s = stripComments(readFileSync(f, 'utf8'));
        return [...s.matchAll(/\bedgeIdFor\(/g)].map(m => ({ file: f, args: argumentsOf(s, m.index, f) }));
      });
    assert.ok(found.length >= 8, `only ${found.length} call(s) of edgeIdFor found: the sweep is measuring nothing`);
    const offenders = found
      .filter(c => c.args.length < 6 && !allowed.some(a => c.file.replace(/\\/g, '/').endsWith(a.file)))
      .map(c => `${c.file}: edgeIdFor(${c.args.join(', ')})`);
    assert.deepEqual(offenders, [], 'these derive an edge id without its start, so an edge with a period gets another edge\'s id');
    const stale = allowed.filter(a => !found.some(c => c.file.replace(/\\/g, '/').endsWith(a.file) && c.args.length < 6)).map(a => a.file);
    assert.deepEqual(stale, [], 'these allowlist entries name no call that omits the start: remove them');
  });
});
