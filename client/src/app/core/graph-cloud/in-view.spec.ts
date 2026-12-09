/**
 * Which records are "in view" for the side lists and the screen reader (bundle-441, Q-1085 R29; design 5.4, guard G7, vet g3 S5).
 *
 * Each case is a clause of R29 or an amendment: with a pick, the pick's neighbourhood, the open record first; else the matches; else the most
 * connected records. Never a hidden record, except the open record, which a filter may hide after it was opened from Relations (challenge F3,
 * S5). At most `IN_VIEW_CAP` (200), so no list renders 100k buttons (G7). Identities are asserted, not counts alone.
 */
import { describe, expect, it } from 'vitest';
import { parseGraphCloud, type GraphCloud } from './cloud';
import { NO_FILTER, cloudVisibility, type CloudVisibility } from './filters';
import { neighbourhood } from './neighbourhood';
import { IN_VIEW_CAP, mostConnected, recordsInView, recordsInViewCount } from './in-view';

/** The cap the ticket names: "the 200 most connected". */
const TICKET_CAP = 200;

/**
 * A hub (0) joined to records 1..`leaves`, record 1 joined to 2 and 3 as well, and `loose` records joined to nothing. Types: even records
 * "even", odd records "odd".
 */
function star(leaves: number, loose = 0): GraphCloud {
  const n = 1 + leaves + loose;
  const ids = Array.from({ length: n }, (_, i) => `r${i}`);
  const pairs: number[] = [];
  for (let i = 1; i <= leaves; i++) pairs.push(0, i);
  if (leaves >= 3) pairs.push(1, 2, 1, 3);
  return parseGraphCloud({
    space: 's', revision: 'r', members: ['s'], memberRecords: [n], ids, names: ids, types: ['even', 'odd'], type: ids.map((_, i) => i % 2),
    labels: ['joins'], edges: pairs, edgeLabel: pairs.filter((_, k) => k % 2 === 0).map(() => 0), edgesLeftOut: 0,
  });
}
const visible = (c: GraphCloud, hiddenTypes: string[] = []): CloudVisibility => cloudVisibility(c, { hiddenTypes: new Set(hiddenTypes), hiddenLabels: new Set(), hiddenKinds: new Set() });
const ids = (c: GraphCloud, records: Int32Array): string[] => Array.from(records, (i) => c.ids[i]);

describe('recordsInView (R29)', () => {
  it('names the neighbourhood with a pick, else the matches, else the 200 most connected, never a hidden record', () => {
    const c = star(6, 2);
    const v = visible(c);
    const hood = neighbourhood(c, 1, 1, v.edge);
    const withPick = recordsInView(c, { hood, matches: Int32Array.from([5, 6]), searching: true, visibility: v });
    expect(withPick[0], 'the open record first').toBe(1);
    expect(ids(c, withPick).sort()).toEqual(['r0', 'r1', 'r2', 'r3']);
    const withMatches = recordsInView(c, { hood: null, matches: Int32Array.from([5, 6, 4]), searching: true, visibility: v });
    expect(ids(c, withMatches), 'the matches, in their order').toEqual(['r5', 'r6', 'r4']);
    const neither = recordsInView(c, { hood: null, matches: new Int32Array(0), searching: false, visibility: v });
    expect(ids(c, neither), 'the most connected, then ties by index').toEqual(ids(c, mostConnected(c, v.dot)));
    expect(ids(c, neither).slice(0, 2)).toEqual(['r0', 'r1']);
    const hidingOdd = visible(c, ['odd']);
    const filtered = recordsInView(c, { hood: null, matches: new Int32Array(0), searching: false, visibility: hidingOdd });
    expect(ids(c, filtered).every((id) => Number(id.slice(1)) % 2 === 0), 'no odd record is named').toBe(true);
    expect(ids(c, filtered)).toContain('r0');
  });

  it('counts what the answer stands for before the cap: the shown members, the open record whatever the filter (review-c 3)', () => {
    const c = star(450);
    const v = visible(c);
    const hood = neighbourhood(c, 0, 1, v.edge);
    const scene = { hood, matches: new Int32Array(0), searching: false, visibility: v };
    expect(recordsInView(c, scene).length).toBe(TICKET_CAP);
    expect(recordsInViewCount(c, scene), 'the hub and its 450 leaves').toBe(451);
    const odd = visible(c, ['odd']);
    const hiddenRoot = neighbourhood(c, 1, 1, null);
    const named = recordsInView(c, { hood: hiddenRoot, matches: new Int32Array(0), searching: false, visibility: odd });
    expect(recordsInViewCount(c, { hood: hiddenRoot, matches: new Int32Array(0), searching: false, visibility: odd })).toBe(named.length);
    expect(recordsInViewCount(c, { hood: null, matches: new Int32Array(0), searching: false, visibility: odd })).toBe(odd.shownRecords);
  });

  it('a search that matches nothing names nothing, not the most connected in its place (review-c 1)', () => {
    const c = star(6, 2);
    expect(recordsInView(c, { hood: null, matches: new Int32Array(0), searching: true, visibility: visible(c) }).length).toBe(0);
  });

  it('a match a filter has since hidden is not named', () => {
    const c = star(6);
    const v = visible(c, ['odd']);
    expect(ids(c, recordsInView(c, { hood: null, matches: Int32Array.from([2, 3, 4]), searching: true, visibility: v }))).toEqual(['r2', 'r4']);
  });

  it('names the open record even when a filter hides its type, and no other hidden member (S5)', () => {
    const c = star(6);
    const v = visible(c, ['odd']);
    const hood = neighbourhood(c, 1, 1, null);
    const named = ids(c, recordsInView(c, { hood, matches: new Int32Array(0), searching: false, visibility: v }));
    expect(named[0], 'the open record, hidden by its type, is still first').toBe('r1');
    expect(named.slice(1).sort()).toEqual(['r0', 'r2']);
    expect(named).not.toContain('r3');
  });

  it('holds at most the cap, 200 by default, the open record kept first', () => {
    expect(IN_VIEW_CAP).toBe(TICKET_CAP);
    const c = star(450);
    const v = visible(c);
    const most = recordsInView(c, { hood: null, matches: new Int32Array(0), searching: false, visibility: v });
    expect(most.length).toBe(TICKET_CAP);
    const hood = neighbourhood(c, 0, 1, v.edge);
    const picked = recordsInView(c, { hood, matches: new Int32Array(0), searching: false, visibility: v });
    expect(picked.length).toBe(TICKET_CAP);
    expect(picked[0]).toBe(0);
    expect(recordsInView(c, { hood, matches: new Int32Array(0), searching: false, visibility: v }, 10).length).toBe(10);
  });
});

describe('mostConnected', () => {
  it('orders by degree, then index, skips hidden records and stops at the cap', () => {
    const c = star(5, 1);
    const all = cloudVisibility(c, NO_FILTER);
    expect(ids(c, mostConnected(c, all.dot))).toEqual(['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6']);
    expect(ids(c, mostConnected(c, all.dot, 3))).toEqual(['r0', 'r1', 'r2']);
    expect(ids(c, mostConnected(c, visible(c, ['even']).dot))).toEqual(['r1', 'r3', 'r5']);
  });
});
