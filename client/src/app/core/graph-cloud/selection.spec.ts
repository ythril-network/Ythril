/**
 * The pick of the Graph tab's cloud as one pure reducer (Q-1079; row C2 of the f48 decomposition, D-97: a selection must always be clearable).
 *
 * Each case is a clause of C2: the reducer is pure (the same state and event give the same new state, and the old state is never changed); each
 * of the five deselect ways clears the pick (a click on empty space under `CLICK_SLOP_PX` of travel, a click on the picked dot, Escape outside a
 * text field, the panel's close, Whole cloud); a drag of `CLICK_SLOP_PX` or more changes nothing; Whole cloud also clears the search text; an
 * Escape from an input, a textarea, a select or an editable element changes nothing.
 */
import { describe, expect, it } from 'vitest';
import { CLICK_SLOP_PX, NO_EDGE, NO_PICK, NO_SELECTION, selectionStep, type KeyTarget, type Selection, type SelectionEvent } from './selection';

/** The record picked in the cases, another record, and the search text typed. */
const PICKED = 2, OTHER = 3;
const TYPED = 'alpha';
const MISS = NO_PICK;
const picked = (search = ''): Selection => Object.freeze({ picked: PICKED, edge: NO_EDGE, search });
const onCanvas: KeyTarget = { tagName: 'CANVAS' };

/** The five ways a pick is cleared, each from a state that has one. */
const FIVE_WAYS: ReadonlyArray<[string, SelectionEvent]> = [
  ['a click on empty space under the slop', { kind: 'click', hit: MISS, edgeHit: MISS, travel: CLICK_SLOP_PX - 1 }],
  ['a click on the picked dot', { kind: 'click', hit: PICKED, edgeHit: MISS, travel: 0 }],
  ['Escape outside a text field', { kind: 'escape', target: onCanvas }],
  ['the panel\'s close', { kind: 'close' }],
  ['Whole cloud', { kind: 'whole' }],
];

describe('the selection reducer is pure', () => {
  it('gives the same new state for the same state and event, and never changes the old state', () => {
    const before = picked(TYPED);
    const copy = { ...before };
    const events: SelectionEvent[] = [...FIVE_WAYS.map(([, e]) => e), { kind: 'pick', index: OTHER }, { kind: 'click', hit: OTHER, edgeHit: MISS, travel: 0 }];
    for (const event of events) {
      const first = selectionStep(before, event);
      expect(first, `${event.kind} answers a new state`).not.toBe(before);
      expect(selectionStep(before, event), event.kind).toEqual(first);
      expect(before, event.kind).toEqual(copy);
    }
  });

  it('a pick sets the picked record, and a click on another dot moves the pick to it', () => {
    expect(selectionStep(NO_SELECTION, { kind: 'pick', index: PICKED })).toEqual({ picked: PICKED, edge: NO_EDGE, search: '' });
    expect(selectionStep(picked(), { kind: 'click', hit: OTHER, edgeHit: MISS, travel: 0 })).toEqual({ picked: OTHER, edge: NO_EDGE, search: '' });
  });
});

describe('each of the five deselect ways clears the pick', () => {
  for (const [way, event] of FIVE_WAYS) {
    it(way, () => {
      expect(selectionStep(picked(), event).picked).toBe(NO_PICK);
    });
  }

  it('a drag of the slop or more changes nothing, on empty space or on a dot, where the same press under the slop would', () => {
    const before = picked();
    expect(selectionStep(before, { kind: 'click', hit: MISS, edgeHit: MISS, travel: CLICK_SLOP_PX - 1 }).picked).toBe(NO_PICK);
    expect(selectionStep(before, { kind: 'click', hit: MISS, edgeHit: MISS, travel: CLICK_SLOP_PX })).toBe(before);
    expect(selectionStep(before, { kind: 'click', hit: OTHER, edgeHit: MISS, travel: CLICK_SLOP_PX })).toBe(before);
    expect(selectionStep(before, { kind: 'click', hit: PICKED, edgeHit: MISS, travel: CLICK_SLOP_PX })).toBe(before);
  });

  it('Whole cloud also clears the search text; the other four keep it', () => {
    expect(selectionStep(picked(TYPED), { kind: 'whole' })).toEqual(NO_SELECTION);
    for (const [way, event] of FIVE_WAYS.filter(([, e]) => e.kind !== 'whole')) {
      expect(selectionStep(picked(TYPED), event), way).toEqual({ picked: NO_PICK, edge: NO_EDGE, search: TYPED });
    }
  });

  it('Whole cloud clears a search with no pick', () => {
    expect(selectionStep({ picked: NO_PICK, edge: NO_EDGE, search: TYPED }, { kind: 'whole' })).toEqual(NO_SELECTION);
  });
});

describe('Escape from a text field is the field\'s, not the pick\'s', () => {
  const fields: ReadonlyArray<[string, KeyTarget]> = [
    ['an input', { tagName: 'INPUT' }],
    ['a textarea', { tagName: 'TEXTAREA' }],
    ['a select', { tagName: 'SELECT' }],
    ['an editable element', { tagName: 'DIV', isContentEditable: true }],
    ['an input named in lower case', { tagName: 'input' }],
  ];
  for (const [what, target] of fields) {
    it(`changes nothing from ${what}, where it clears the pick from the canvas`, () => {
      const before = picked(TYPED);
      expect(selectionStep(before, { kind: 'escape', target })).toBe(before);
      expect(selectionStep(before, { kind: 'escape', target: onCanvas }).picked).toBe(NO_PICK);
    });
  }

  it('clears the pick from a button of the panel and from no element at all', () => {
    expect(selectionStep(picked(), { kind: 'escape', target: { tagName: 'BUTTON' } }).picked).toBe(NO_PICK);
    expect(selectionStep(picked(), { kind: 'escape', target: null }).picked).toBe(NO_PICK);
  });
});

describe('Escape from an input that takes no text is the pick\'s', () => {
  const typed = ['text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'datetime-local', 'month', 'week', 'time'];
  const untyped = ['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image'];
  it.each(typed)('an input of type %s keeps its Escape', (type) => {
    const before = picked(TYPED);
    expect(selectionStep(before, { kind: 'escape', target: { tagName: 'INPUT', type } })).toBe(before);
  });
  it.each(untyped)('an input of type %s clears the pick', (type) => {
    expect(selectionStep(picked(TYPED), { kind: 'escape', target: { tagName: 'INPUT', type } }).picked).toBe(NO_PICK);
  });
  it('a real checkbox element clears the pick, a real text input does not', () => {
    const box = document.createElement('input');
    box.type = 'checkbox';
    expect(selectionStep(picked(), { kind: 'escape', target: box }).picked).toBe(NO_PICK);
    const text = document.createElement('input');
    expect(selectionStep(picked(), { kind: 'escape', target: text }).picked).toBe(PICKED);
  });
});

/**
 * bundle-441: the search and the filters reach the selection as two more events (design 5.1). `search` with text clears the pick, so the lit
 * matches show (challenge F1); `search ''` (the field's own Escape) keeps it (R8). `hide` carries the filter's visibility and clears a pick it
 * hides (R20, G1); a bitset that does not say "shown" for the pick, a short or stale one included, clears it (vet g3 S2).
 */
describe('the search event (R8, challenge F1)', () => {
  it('a search with text sets it and clears the pick, so the matches are what is lit', () => {
    expect(selectionStep(picked(), { kind: 'search', text: TYPED })).toEqual({ picked: NO_PICK, edge: NO_EDGE, search: TYPED });
    expect(selectionStep(NO_SELECTION, { kind: 'search', text: TYPED })).toEqual({ picked: NO_PICK, edge: NO_EDGE, search: TYPED });
  });

  it('an empty search clears the text and keeps the pick', () => {
    expect(selectionStep(picked(TYPED), { kind: 'search', text: '' })).toEqual({ picked: PICKED, edge: NO_EDGE, search: '' });
  });

  it('the same text answers the same state, so nothing redraws', () => {
    const before = picked(TYPED);
    expect(selectionStep(before, { kind: 'search', text: TYPED })).toBe(before);
    const none = { picked: NO_PICK, edge: NO_EDGE, search: '' };
    expect(selectionStep(none, { kind: 'search', text: '' })).toBe(none);
  });
});

describe('the hide event (R20, G1)', () => {
  const RECORDS = 5;
  const shownBut = (...hidden: number[]): Uint8Array => { const d = new Uint8Array(RECORDS).fill(1); for (const i of hidden) d[i] = 0; return d; };

  it('hide clears a pick whose record it hides and keeps one it shows', () => {
    expect(selectionStep(picked(TYPED), { kind: 'hide', dot: shownBut(PICKED), edge: new Uint8Array(0) })).toEqual({ picked: NO_PICK, edge: NO_EDGE, search: TYPED });
    const before = picked(TYPED);
    expect(selectionStep(before, { kind: 'hide', dot: shownBut(OTHER), edge: new Uint8Array(0) }), 'the same state: nothing changed').toBe(before);
  });

  it('with no pick it changes nothing', () => {
    const none = { picked: NO_PICK, edge: NO_EDGE, search: TYPED };
    expect(selectionStep(none, { kind: 'hide', dot: shownBut(0, 1, 2, 3, 4), edge: new Uint8Array(0) })).toBe(none);
  });

  it('a bitset too short to hold the pick clears it, never keeps it on a guess (S2)', () => {
    expect(selectionStep(picked(), { kind: 'hide', dot: new Uint8Array(PICKED).fill(1), edge: new Uint8Array(0) }).picked).toBe(NO_PICK);
  });
});

describe('a new load forgets the pick of the old cloud', () => {
  it('clears the pick, whose index read the old cloud, and keeps the search text', () => {
    expect(selectionStep(picked(TYPED), { kind: 'reload' })).toEqual({ picked: NO_PICK, edge: NO_EDGE, search: TYPED });
  });
});

/**
 * bundle-443: a line can be picked. The selection holds a record or an edge, never both: picking one clears the other, and every way of clearing a
 * pick clears the edge too (the deselect rule of D-97 covers a line as it covers a dot). Each case is one row of the contract's selection list.
 */
describe('the picked edge (bundle-443)', () => {
  const EDGE = 4, OTHER_EDGE = 6;
  const edgePicked = (search = ''): Selection => Object.freeze({ picked: NO_PICK, edge: EDGE, search });
  const recordPicked = (search = ''): Selection => Object.freeze({ picked: PICKED, edge: GONE, search });
  const NO_HIT = -1;
  /** The edge index of "no edge", written out here so a case that expects it cannot pass on a state that merely lacks the field. */
  const GONE = -1;

  it('starts with no edge picked: NO_SELECTION and a state that has none read the one index no line has', () => {
    expect(NO_SELECTION).toEqual({ picked: NO_PICK, edge: GONE, search: '' });
    expect(selectionStep(edgePicked(), { kind: 'close' }).edge).toBe(NO_EDGE);
    expect(NO_EDGE).toBe(GONE);
  });

  it('a pickEdge picks the line and clears the picked record; a pick of a record clears the edge', () => {
    expect(selectionStep(recordPicked(TYPED), { kind: 'pickEdge', index: EDGE })).toEqual({ picked: NO_PICK, edge: EDGE, search: TYPED });
    expect(selectionStep(edgePicked(TYPED), { kind: 'pick', index: PICKED })).toEqual({ picked: PICKED, edge: GONE, search: TYPED });
  });

  it('a pickEdge of the picked edge is the same state, and of another edge moves the pick', () => {
    const before = edgePicked();
    expect(selectionStep(before, { kind: 'pickEdge', index: EDGE })).toBe(before);
    expect(selectionStep(before, { kind: 'pickEdge', index: OTHER_EDGE })).toEqual({ picked: NO_PICK, edge: OTHER_EDGE, search: '' });
  });

  it('a click on a line (no dot under it) picks the line', () => {
    expect(selectionStep(NO_SELECTION, { kind: 'click', hit: NO_HIT, edgeHit: EDGE, travel: 0 })).toEqual({ picked: NO_PICK, edge: EDGE, search: '' });
    expect(selectionStep(recordPicked(), { kind: 'click', hit: NO_HIT, edgeHit: EDGE, travel: 0 }), 'a line replaces the picked record').toEqual({ picked: NO_PICK, edge: EDGE, search: '' });
    expect(selectionStep(edgePicked(), { kind: 'click', hit: NO_HIT, edgeHit: OTHER_EDGE, travel: 0 }).edge).toBe(OTHER_EDGE);
  });

  it('a click on the picked line clears it, and a click on empty space clears it, where a drag changes nothing', () => {
    expect(selectionStep(edgePicked(TYPED), { kind: 'click', hit: NO_HIT, edgeHit: EDGE, travel: 0 })).toEqual({ picked: NO_PICK, edge: GONE, search: TYPED });
    expect(selectionStep(edgePicked(TYPED), { kind: 'click', hit: NO_HIT, edgeHit: NO_HIT, travel: 0 })).toEqual({ picked: NO_PICK, edge: GONE, search: TYPED });
    const before = edgePicked();
    expect(selectionStep(before, { kind: 'click', hit: NO_HIT, edgeHit: NO_HIT, travel: CLICK_SLOP_PX })).toBe(before);
    expect(selectionStep(before, { kind: 'click', hit: NO_HIT, edgeHit: OTHER_EDGE, travel: CLICK_SLOP_PX })).toBe(before);
  });

  it('a dot beats a line at the same point: a click that hits both picks the record and leaves no edge', () => {
    expect(selectionStep(NO_SELECTION, { kind: 'click', hit: OTHER, edgeHit: EDGE, travel: 0 })).toEqual({ picked: OTHER, edge: GONE, search: '' });
    expect(selectionStep(edgePicked(), { kind: 'click', hit: OTHER, edgeHit: EDGE, travel: 0 })).toEqual({ picked: OTHER, edge: GONE, search: '' });
  });

  it('a click on the picked dot with a line under it clears the pick, as a click on the picked dot does', () => {
    expect(selectionStep(recordPicked(), { kind: 'click', hit: PICKED, edgeHit: EDGE, travel: 0 })).toEqual({ picked: NO_PICK, edge: GONE, search: '' });
  });

  it('Escape outside a text field, the panel\'s close, Whole cloud and a new load each clear the edge', () => {
    expect(selectionStep(edgePicked(TYPED), { kind: 'escape', target: onCanvas })).toEqual({ picked: NO_PICK, edge: GONE, search: TYPED });
    expect(selectionStep(edgePicked(TYPED), { kind: 'close' })).toEqual({ picked: NO_PICK, edge: GONE, search: TYPED });
    expect(selectionStep(edgePicked(TYPED), { kind: 'reload' })).toEqual({ picked: NO_PICK, edge: GONE, search: TYPED });
    expect(selectionStep(edgePicked(TYPED), { kind: 'whole' })).toEqual(NO_SELECTION);
  });

  it('Whole cloud with an edge and no search clears the edge', () => {
    expect(selectionStep(edgePicked(), { kind: 'whole' })).toEqual(NO_SELECTION);
  });

  it('Escape from a text field is the field\'s: the edge stays', () => {
    const before = edgePicked(TYPED);
    expect(selectionStep(before, { kind: 'escape', target: { tagName: 'INPUT', type: 'text' } })).toBe(before);
  });

  it('a search with text clears the edge, so the matches are what is lit; an empty search keeps it', () => {
    expect(selectionStep(edgePicked(), { kind: 'search', text: TYPED })).toEqual({ picked: NO_PICK, edge: GONE, search: TYPED });
    expect(selectionStep(edgePicked(TYPED), { kind: 'search', text: '' })).toEqual({ picked: NO_PICK, edge: EDGE, search: '' });
  });

  describe('the hide event keeps the picked edge only where its byte is exactly 1', () => {
    const DOTS = 5, EDGES = 8;
    const allDots = new Uint8Array(DOTS).fill(1);
    const edges = (byte: number | null): Uint8Array => { const e = new Uint8Array(EDGES).fill(1); if (byte !== null) e[EDGE] = byte; return e; };

    it('byte 1 keeps it, and it is the same state', () => {
      const before = edgePicked(TYPED);
      expect(selectionStep(before, { kind: 'hide', dot: allDots, edge: edges(null) })).toBe(before);
    });

    it('byte 0 clears it, and the search stays', () => {
      expect(selectionStep(edgePicked(TYPED), { kind: 'hide', dot: allDots, edge: edges(0) })).toEqual({ picked: NO_PICK, edge: GONE, search: TYPED });
    });

    it('a bitset too short to hold the edge clears it, never keeps it on a guess, and so does a byte that is not 1', () => {
      expect(selectionStep(edgePicked(), { kind: 'hide', dot: allDots, edge: new Uint8Array(EDGE).fill(1) }).edge).toBe(GONE);
      expect(selectionStep(edgePicked(), { kind: 'hide', dot: allDots, edge: edges(2) }).edge).toBe(GONE);
    });

    it('with no edge picked it changes nothing, whatever the edge bitset says; a hidden record still clears the record pick', () => {
      const before = recordPicked(TYPED);
      expect(selectionStep(before, { kind: 'hide', dot: allDots, edge: new Uint8Array(0) })).toBe(before);
      const hidden = new Uint8Array(DOTS).fill(1);
      hidden[PICKED] = 0;
      expect(selectionStep(before, { kind: 'hide', dot: hidden, edge: edges(null) })).toEqual({ picked: NO_PICK, edge: GONE, search: TYPED });
    });
  });
});
