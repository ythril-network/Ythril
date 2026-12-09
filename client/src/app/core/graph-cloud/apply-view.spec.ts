/**
 * The one pipeline a filter change runs (bundle-441, vet g2 T2; guards G1, G2, G3 and G-walk): `applyView(cloud, filter, search, picked, depth)`
 * answers the visibility, the matches, the pick after the filter (cleared when it is hidden), the neighbourhood walked over the shown edges and
 * the alphas, in one pure call the Graph tab and the budget spec both make. Each case asserts identities: which record is picked, which are
 * matches, which are walked.
 */
import { describe, expect, it } from 'vitest';
import { parseGraphCloud, type GraphCloud } from './cloud';
import { NO_FILTER, type CloudFilter } from './filters';
import { NO_PICK } from './selection';
import { applyView, viewOf } from './apply-view';
import { cloudVisibility } from './filters';

/** hub(person) joined to alpha(thing) by knows and to beta(thing) by cites; alpha to gamma(thing) by knows; delta(person) on its own. */
const IDS = ['hub', 'alpha', 'beta', 'gamma', 'delta'];
function sample(): GraphCloud {
  return parseGraphCloud({
    space: 's', revision: 'r', members: ['s'], memberRecords: [IDS.length], ids: IDS, names: ['Hub', 'Alpha', 'Beta', 'Gamma', 'Delta'],
    types: ['person', 'thing'], type: [0, 1, 1, 1, 0], labels: ['knows', 'cites'], edges: [0, 1, 0, 2, 1, 3], edgeLabel: [0, 1, 0], edgesLeftOut: 0,
  });
}
const f = (types: string[] = [], labels: string[] = []): CloudFilter => ({ hiddenTypes: new Set(types), hiddenLabels: new Set(labels), hiddenKinds: new Set() });
const at = (id: string): number => IDS.indexOf(id);
const ids = (records: ArrayLike<number>): string[] => Array.from(records, (i) => IDS[i]).sort();

describe('applyView', () => {
  it('clears a pick the filter hides and keeps one it shows (G1)', () => {
    const c = sample();
    expect(applyView(c, f(['thing']), '', at('alpha'), 1).picked).toBe(NO_PICK);
    expect(applyView(c, f(['thing']), '', at('hub'), 1).picked).toBe(at('hub'));
    expect(applyView(c, f(['thing']), '', at('hub'), 1).hood?.root).toBe(at('hub'));
    expect(applyView(c, f(['thing']), '', at('alpha'), 1).hood).toBeNull();
  });

  it('walks the pick\'s neighbourhood over the shown edges only (G-walk)', () => {
    const c = sample();
    expect(ids(applyView(c, NO_FILTER, '', at('hub'), 1).hood?.members ?? [])).toEqual(['alpha', 'beta', 'hub']);
    expect(ids(applyView(c, f([], ['cites']), '', at('hub'), 3).hood?.members ?? []), 'hub-beta is cites').toEqual(['alpha', 'gamma', 'hub']);
  });

  it('matches only shown records (G2)', () => {
    const c = sample();
    expect(ids(applyView(c, NO_FILTER, 'a', NO_PICK, 1).matches)).toEqual(['alpha', 'beta', 'delta', 'gamma']);
    expect(ids(applyView(c, f(['thing']), 'a', NO_PICK, 1).matches)).toEqual(['delta']);
  });

  it('draws hidden records at no alpha and shown ones above it (G3)', () => {
    const c = sample();
    const { alpha, visibility } = applyView(c, f(['person']), '', NO_PICK, 1);
    for (let i = 0; i < IDS.length; i++) {
      if (visibility.dot[i]) expect(alpha.dots[i], IDS[i]).toBeGreaterThan(0);
      else expect(alpha.dots[i], IDS[i]).toBe(0);
    }
    expect(ids(Array.from(visibility.dot.keys()).filter((i) => visibility.dot[i] === 0))).toEqual(['delta', 'hub']);
  });
});

describe('viewOf: a search, a pick or a save under the current filter', () => {
  it('keeps an open record its type hides and draws it, where a filter change would close it (F3, vet g3 S1)', () => {
    const c = sample();
    const hidden = cloudVisibility(c, f(['thing']));
    const view = viewOf(c, hidden, '', at('alpha'), 1);
    expect(view.picked).toBe(at('alpha'));
    expect(view.hood?.root).toBe(at('alpha'));
    expect(view.alpha.dots[at('alpha')], 'the open record is drawn though its type is hidden').toBeGreaterThan(0);
    expect(applyView(c, f(['thing']), '', at('alpha'), 1).picked, 'the filter change itself still closes it').toBe(NO_PICK);
  });
});
