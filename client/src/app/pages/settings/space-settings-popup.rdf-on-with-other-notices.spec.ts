/**
 * The switch-on advice never hides the other notices of the same save (Q-1069 review, L3).
 *
 * ## What it prevents
 *
 * A save that switched RDF on answered with the `rdf_switched_on` warning, and the popup set its advice and returned: the rest of the answer
 * was never read. A save that also converted records showed no run, a save held for a vote in one network showed no "applied here, held there"
 * line, and a save that left records outside a unit's new bounds showed no number. The advice is one more notice beside them, and the dialog
 * stays open on it whichever of the others there is.
 *
 * ## Seen red
 *
 * Red at 811729006: each of the three saves below shows the advice and none of the notice that goes with it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { of } from 'rxjs';
import { EN, customers, doneStatus, mountPopup, okStatus } from '../../testing/popup-convert-fixtures';
import { runningStatus } from '../../testing/review-unconverted-fixtures';

const BASE = 'https://rdf.example.org/ld/';
const ROW = {
  code: 'rdf_switched_on', declarations: ['entity:Cat.subTypeOf'], storedEdges: { sameAs: 2 }, counted: true,
  dryRun: { method: 'POST', path: '/api/spaces/customers/validate-schema', tool: 'schema_validate', body: { against: 'current' } }, message: 'server English',
};
const STARTED = { state: 'started', types: [{ kind: 'entity', type: 'person' }], toFp: 'fp1' };

function mountSwitchingOn(update: Parameters<typeof mountPopup>[0]['update'], extra: Parameters<typeof mountPopup>[0] = {}) {
  const h = mountPopup({ ...extra, update });
  h.open();
  h.state.rdfStored = { enabled: false, base: BASE } as never;
  h.state.rdfForm = { enabled: true, base: BASE, vocab: '' };
  return h;
}

describe('a save that switches RDF on keeps the notices of the rest of its answer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('a save that also converts: the advice and the run are both shown', () => {
    const h = mountSwitchingOn(() => of({ space: customers(), convert: STARTED, warnings: [ROW] }), {
      statuses: [okStatus(runningStatus({ left: 500 })), okStatus(doneStatus())],
    });
    h.renameCompany();
    h.popup.saveSettings();
    h.settle();
    h.click('cv-primary');
    vi.advanceTimersByTime(0);
    h.settle();
    expect(h.q('rdf-switch-on-warning'), 'the advice is gone').not.toBeNull();
    expect(h.text('cv-title'), 'the run of the conversion is not shown beside the advice').toBe(EN['spaces.schema.convert.run.titleRunning']);
    expect(h.state.settingsSpace()).not.toBeNull();
  });

  it('a save held for a vote in one network and applied in another: the advice and the "applied here, held there" line are both shown', () => {
    const h = mountSwitchingOn(() => of({
      space: customers(), warnings: [ROW],
      layers: [{ outcome: 'applied', networkLabel: 'Alpha' }, { outcome: 'vote_pending', networkLabel: 'Beta' }],
    }));
    h.popup.saveSettings();
    h.settle();
    expect(h.q('rdf-switch-on-warning'), 'the advice is gone').not.toBeNull();
    expect(h.state.settingsNotice(), 'the mixed outcome is not said beside the advice').toContain('Alpha');
    expect(h.state.settingsNotice()).toContain('Beta');
    expect(h.state.settingsSpace()).not.toBeNull();
  });

  it('a save that leaves records outside a unit\'s new bounds: the advice and the number are both shown', () => {
    const stamp = { kind: 'entity', type: 'Product', property: 'weight', from: 'kg', to: 'g', records: 412, counted: 'all', outOfBounds: { records: 3, counted: 'all' } };
    const h = mountSwitchingOn(() => of({
      space: customers(), convert: { state: 'started', types: [], unitStamps: [stamp] },
      warnings: [ROW, { code: 'unit_stamp_leaves_bounds', kind: 'entity', type: 'Product', property: 'weight', records: 3, counted: 'all' }],
    }));
    h.popup.saveSettings();
    h.settle();
    expect(h.q('rdf-switch-on-warning'), 'the advice is gone').not.toBeNull();
    expect(h.state.unitStamps(), 'the unit-stamp lines are gone').toHaveLength(1);
    expect(h.state.settingsSpace()).not.toBeNull();
  });
});
