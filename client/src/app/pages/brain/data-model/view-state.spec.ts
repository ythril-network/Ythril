/**
 * The Data model tab's view state (bundle-431, Q-1056; design 8.1, 8.4, 10.6, 10.10): one pure reducer, tested without Angular.
 *
 * Each case is one rule of the design over every event or kind it applies to:
 * - a switch that hides the selection leaves it, and one that hides something else keeps it;
 * - the current hit goes back to the first on a query, mode or switch change, and wraps when stepped;
 * - Enter selects the current hit; a pick of an id the shown scene does not draw (shelf, switched off, unknown), or of a pair whose two ends are
 *   one box, is ignored;
 * - Escape leaves the selection; Reset view returns the opening state; a model loaded keeps the switches and search on a Retry of the same space,
 *   clears them on a new one, and leaves no selection either way; the same model read again keeps the switches, the search and a selection it draws;
 * - a kind box's selection (`record-kind`) and a type named like the box's id (`kind:facts`) are told apart;
 * - the state given is never changed.
 */
import { describe, expect, it } from 'vitest';
import { RECORD_KINDS, type RecordKind } from '../../../core/graph-cloud/record-kinds';
import { INITIAL_VIEW, viewStep, type ViewCtx, type ViewEvent, type ViewState } from './view-state';
import type { Selection } from './selection';
import { kindId } from './er-scene-model';

/** What the shown scene draws: three types and two kind boxes (Chrono switched off). `Lonely` sits on the shelf; `Nowhere` is no id of the model. */
const FACTS_ID = kindId('facts'), FILES_ID = kindId('files'), CHRONO = kindId('chrono');
const DRAWN = ['Phase', 'Gate', 'Flow', FACTS_ID, FILES_ID] as const;
const KINDS: Readonly<Record<string, RecordKind>> = { [FACTS_ID]: 'fact', [CHRONO]: 'chrono', [FILES_ID]: 'file' };
const SHELF = 'Lonely', UNKNOWN = 'Nowhere';

function ctx(over: Partial<ViewCtx> = {}): ViewCtx {
  return {
    drawable: new Set<string>(DRAWN),
    hits: [],
    kindOfId: (id) => KINDS[id] ?? (id === UNKNOWN ? null : 'entity'),
    ...over,
  };
}

/** A state with every field away from the opening state, so a step that leaves a field untouched cannot pass for one that set it. */
function busy(over: Partial<ViewState> = {}): ViewState {
  return { hidden: new Set<RecordKind>(['chrono']), query: 'pha', mode: 'regex', hit: 2, selection: { kind: 'type', id: 'Phase' }, ...over };
}

const step = (s: ViewState, e: ViewEvent, c: ViewCtx = ctx()): ViewState => viewStep(s, e, c);
const PHASE: Selection = { kind: 'type', id: 'Phase' };
const FACTS_BOX: Selection = { kind: 'record-kind', key: 'facts' };
const PHASE_GATE: Selection = { kind: 'pair', key: 'Gate|Phase', a: 'Gate', b: 'Phase' };

describe('a switch (toggle)', () => {
  it('flips the kind it names and no other, for every kind, both ways', () => {
    for (const kind of RECORD_KINDS) {
      const off = step(busy({ hidden: new Set() }), { type: 'toggle', kind });
      expect([...off.hidden], `${kind} off`).toEqual([kind]);
      const on = step(off, { type: 'toggle', kind });
      expect([...on.hidden], `${kind} on again`).toEqual([]);
    }
  });

  it('that hides the selection leaves it: a type, a kind box, and a line with an end of that kind', () => {
    const cases: [RecordKind, Selection][] = [
      ['entity', PHASE],
      ['fact', FACTS_BOX],
      ['entity', PHASE_GATE],
      ['fact', { kind: 'pair', key: `Phase|${FACTS_ID}`, a: 'Phase', b: FACTS_ID }],
    ];
    for (const [kind, selection] of cases) {
      expect(step(busy({ hidden: new Set(), selection }), { type: 'toggle', kind }).selection, `${kind} hides ${JSON.stringify(selection)}`).toBeNull();
    }
  });

  it('that hides something else keeps the selection, and one that shows a kind again keeps it', () => {
    for (const [kind, selection] of [['fact', PHASE], ['file', FACTS_BOX], ['chrono', PHASE_GATE]] as [RecordKind, Selection][]) {
      expect(step(busy({ hidden: new Set(), selection }), { type: 'toggle', kind }).selection, `${kind} beside ${JSON.stringify(selection)}`).toEqual(selection);
    }
    expect(step(busy({ selection: PHASE }), { type: 'toggle', kind: 'chrono' }).selection, 'Chrono shown again').toEqual(PHASE);
  });

  it('never changes the state it is given', () => {
    const before = busy({ hidden: new Set<RecordKind>(['file']) });
    step(before, { type: 'toggle', kind: 'fact' });
    step(before, { type: 'toggle', kind: 'file' });
    expect([...before.hidden]).toEqual(['file']);
  });
});

describe('the current hit', () => {
  const HITS = ctx({ hits: ['Phase', 'Gate', 'Flow'] });

  it('goes back to the first on a query, a mode change and a switch', () => {
    const events: ViewEvent[] = [{ type: 'query', text: 'ga' }, { type: 'mode', mode: 'text' }, { type: 'toggle', kind: 'file' }];
    for (const e of events) expect(step(busy({ hit: 2 }), e, HITS).hit, e.type).toBe(0);
  });

  it('a query and a mode change set what they name', () => {
    expect(step(busy(), { type: 'query', text: 'gat' }).query).toBe('gat');
    expect(step(busy({ mode: 'regex' }), { type: 'mode', mode: 'text' }).mode).toBe('text');
    expect(step(busy({ mode: 'text' }), { type: 'mode', mode: 'regex' }).mode).toBe('regex');
  });

  it('steps forward and back through the hits and wraps at both ends', () => {
    const at = (hit: number, by: 1 | -1): number => step(busy({ hit }), { type: 'step', by }, HITS).hit;
    expect([at(0, 1), at(1, 1), at(2, 1)], 'forward').toEqual([1, 2, 0]);
    expect([at(0, -1), at(1, -1), at(2, -1)], 'back').toEqual([2, 0, 1]);
  });

  it('stays at the first when there is no hit to step to', () => {
    expect(step(busy({ hit: 0 }), { type: 'step', by: 1 }, ctx({ hits: [] })).hit).toBe(0);
    expect(step(busy({ hit: 0 }), { type: 'step', by: -1 }, ctx({ hits: [] })).hit).toBe(0);
  });
});

describe('Enter and a pick', () => {
  it('Enter selects the current hit', () => {
    expect(step(busy({ hit: 1, selection: null }), { type: 'enter' }, ctx({ hits: ['Phase', 'Gate', 'Flow'] })).selection).toEqual({ kind: 'type', id: 'Gate' });
  });

  it('Enter with no hit changes nothing', () => {
    const before = busy({ hit: 0, selection: PHASE });
    expect(step(before, { type: 'enter' }, ctx({ hits: [] })).selection).toEqual(PHASE);
  });

  it('a pick of a drawn type, kind box or line selects it, and a pick of nothing leaves the selection', () => {
    for (const selection of [{ kind: 'type', id: 'Flow' }, FACTS_BOX, PHASE_GATE] as Selection[]) {
      expect(step(busy({ selection: null }), { type: 'pick', selection }).selection, JSON.stringify(selection)).toEqual(selection);
    }
    expect(step(busy({ selection: PHASE }), { type: 'pick', selection: null }).selection).toBeNull();
  });

  it('a pick of anything the shown scene does not draw is ignored: the shelf, a switched-off kind, an unknown id, a line to one of them', () => {
    const undrawn: Selection[] = [
      { kind: 'type', id: SHELF },
      { kind: 'type', id: CHRONO },
      { kind: 'record-kind', key: 'chrono' },
      { kind: 'type', id: UNKNOWN },
      { kind: 'pair', key: `Phase|${SHELF}`, a: 'Phase', b: SHELF },
      { kind: 'pair', key: `${UNKNOWN}|Phase`, a: UNKNOWN, b: 'Phase' },
    ];
    for (const selection of undrawn) {
      expect(step(busy({ selection: PHASE }), { type: 'pick', selection }).selection, JSON.stringify(selection)).toEqual(PHASE);
    }
  });

  it('a pick of a line whose two ends are one box is ignored', () => {
    const self: Selection = { kind: 'pair', key: 'Phase|Phase', a: 'Phase', b: 'Phase' };
    expect(step(busy({ selection: null }), { type: 'pick', selection: self }).selection).toBeNull();
  });
});

describe('a kind box and a type named like it (10.6)', () => {
  /** A model with a type named `kind:facts` beside the Memories box: both drawn, each under its own id. */
  const CLASH = ctx({ drawable: new Set<string>([...DRAWN, 'kind:facts']) });

  it('a pick of the kind box selects the kind, not the type named like its id', () => {
    const picked = step(busy({ selection: null }), { type: 'pick', selection: FACTS_BOX }, CLASH).selection;
    expect(picked).toEqual(FACTS_BOX);
    expect(picked).not.toEqual({ kind: 'type', id: 'kind:facts' });
  });

  it('switching Memories off leaves the kind box\'s selection and keeps the type named kind:facts selected', () => {
    expect(step(busy({ hidden: new Set(), selection: FACTS_BOX }), { type: 'toggle', kind: 'fact' }, CLASH).selection).toBeNull();
    const named: Selection = { kind: 'type', id: 'kind:facts' };
    expect(step(busy({ hidden: new Set(), selection: named }), { type: 'toggle', kind: 'fact' }, CLASH).selection).toEqual(named);
  });
});

describe('Escape, Reset view and a model loaded', () => {
  it('Escape leaves the selection and keeps the switches', () => {
    const after = step(busy({ hidden: new Set<RecordKind>(['file']) }), { type: 'escape' });
    expect(after.selection).toBeNull();
    expect([...after.hidden]).toEqual(['file']);
  });

  it('Reset view returns the opening state: every kind shown, no search, text mode, the first hit, no selection', () => {
    const after = step(busy({ hidden: new Set<RecordKind>(['fact', 'file']) }), { type: 'reset' });
    expect({ ...after, hidden: [...after.hidden] }).toEqual({ ...INITIAL_VIEW, hidden: [...INITIAL_VIEW.hidden] });
    expect([...INITIAL_VIEW.hidden], 'the opening state hides nothing').toEqual([]);
    expect(INITIAL_VIEW.selection, 'the opening state selects nothing').toBeNull();
  });

  it('a Retry of the same space keeps the switches and the search, and leaves no selection and the first hit', () => {
    const after = step(busy({ hidden: new Set<RecordKind>(['file']), query: 'pha', hit: 2 }), { type: 'loaded', sameSpace: true });
    expect([...after.hidden]).toEqual(['file']);
    expect(after.query).toBe('pha');
    expect(after.selection).toBeNull();
    expect(after.hit).toBe(0);
  });

  it('a new space clears the switches and the search, and leaves no selection and the first hit', () => {
    const after = step(busy({ hidden: new Set<RecordKind>(['file']), query: 'pha', hit: 2 }), { type: 'loaded', sameSpace: false });
    expect([...after.hidden]).toEqual([]);
    expect(after.query).toBe('');
    expect(after.selection).toBeNull();
    expect(after.hit).toBe(0);
  });

  it('a model read again keeps the switches, the search and a selection it draws, and goes back to the first hit', () => {
    for (const selection of [PHASE, FACTS_BOX, PHASE_GATE, null]) {
      const before = busy({ selection }), after = step(before, { type: 'reread' });
      expect({ ...after, hidden: [...after.hidden] }).toEqual({ ...before, hidden: [...before.hidden], hit: 0 });
    }
  });

  it('a model read again leaves a selection it does not draw: a type, a kind box, a line to either end', () => {
    const gone = ctx({ drawable: new Set(['Flow']) }), noGate = ctx({ drawable: new Set(['Phase']) }), noPhase = ctx({ drawable: new Set(['Gate']) });
    for (const [selection, c] of [[PHASE, gone], [FACTS_BOX, gone], [PHASE_GATE, noGate], [PHASE_GATE, noPhase]] as const) {
      expect(step(busy({ selection }), { type: 'reread' }, c).selection, JSON.stringify(selection)).toBeNull();
    }
  });
});
