/**
 * The pick of the Graph tab's cloud as one pure reducer (Q-1079; row C2 of the f48 decomposition, D-97: a selection must always be clearable).
 *
 * Each case is a clause of C2: the reducer is pure (the same state and event give the same new state, and the old state is never changed); each
 * of the five deselect ways clears the pick (a click on empty space under `CLICK_SLOP_PX` of travel, a click on the picked dot, Escape outside a
 * text field, the panel's close, Whole cloud); a drag of `CLICK_SLOP_PX` or more changes nothing; Whole cloud also clears the search text; an
 * Escape from an input, a textarea, a select or an editable element changes nothing.
 */
import { describe, expect, it } from 'vitest';
import { CLICK_SLOP_PX, NO_PICK, NO_SELECTION, selectionStep, type KeyTarget, type Selection, type SelectionEvent } from './selection';

/** The record picked in the cases, another record, and the search text typed. */
const PICKED = 2, OTHER = 3;
const TYPED = 'alpha';
const MISS = NO_PICK;
const picked = (search = ''): Selection => Object.freeze({ picked: PICKED, search });
const onCanvas: KeyTarget = { tagName: 'CANVAS' };

/** The five ways a pick is cleared, each from a state that has one. */
const FIVE_WAYS: ReadonlyArray<[string, SelectionEvent]> = [
  ['a click on empty space under the slop', { kind: 'click', hit: MISS, travel: CLICK_SLOP_PX - 1 }],
  ['a click on the picked dot', { kind: 'click', hit: PICKED, travel: 0 }],
  ['Escape outside a text field', { kind: 'escape', target: onCanvas }],
  ['the panel\'s close', { kind: 'close' }],
  ['Whole cloud', { kind: 'whole' }],
];

describe('the selection reducer is pure', () => {
  it('gives the same new state for the same state and event, and never changes the old state', () => {
    const before = picked(TYPED);
    const copy = { ...before };
    const events: SelectionEvent[] = [...FIVE_WAYS.map(([, e]) => e), { kind: 'pick', index: OTHER }, { kind: 'click', hit: OTHER, travel: 0 }];
    for (const event of events) {
      const first = selectionStep(before, event);
      expect(first, `${event.kind} answers a new state`).not.toBe(before);
      expect(selectionStep(before, event), event.kind).toEqual(first);
      expect(before, event.kind).toEqual(copy);
    }
  });

  it('a pick sets the picked record, and a click on another dot moves the pick to it', () => {
    expect(selectionStep(NO_SELECTION, { kind: 'pick', index: PICKED })).toEqual({ picked: PICKED, search: '' });
    expect(selectionStep(picked(), { kind: 'click', hit: OTHER, travel: 0 })).toEqual({ picked: OTHER, search: '' });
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
    expect(selectionStep(before, { kind: 'click', hit: MISS, travel: CLICK_SLOP_PX - 1 }).picked).toBe(NO_PICK);
    expect(selectionStep(before, { kind: 'click', hit: MISS, travel: CLICK_SLOP_PX })).toBe(before);
    expect(selectionStep(before, { kind: 'click', hit: OTHER, travel: CLICK_SLOP_PX })).toBe(before);
    expect(selectionStep(before, { kind: 'click', hit: PICKED, travel: CLICK_SLOP_PX })).toBe(before);
  });

  it('Whole cloud also clears the search text; the other four keep it', () => {
    expect(selectionStep(picked(TYPED), { kind: 'whole' })).toEqual(NO_SELECTION);
    for (const [way, event] of FIVE_WAYS.filter(([, e]) => e.kind !== 'whole')) {
      expect(selectionStep(picked(TYPED), event), way).toEqual({ picked: NO_PICK, search: TYPED });
    }
  });

  it('Whole cloud clears a search with no pick', () => {
    expect(selectionStep({ picked: NO_PICK, search: TYPED }, { kind: 'whole' })).toEqual(NO_SELECTION);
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
    expect(selectionStep(picked(), { kind: 'search', text: TYPED })).toEqual({ picked: NO_PICK, search: TYPED });
    expect(selectionStep(NO_SELECTION, { kind: 'search', text: TYPED })).toEqual({ picked: NO_PICK, search: TYPED });
  });

  it('an empty search clears the text and keeps the pick', () => {
    expect(selectionStep(picked(TYPED), { kind: 'search', text: '' })).toEqual({ picked: PICKED, search: '' });
  });

  it('the same text answers the same state, so nothing redraws', () => {
    const before = picked(TYPED);
    expect(selectionStep(before, { kind: 'search', text: TYPED })).toBe(before);
    const none = { picked: NO_PICK, search: '' };
    expect(selectionStep(none, { kind: 'search', text: '' })).toBe(none);
  });
});

describe('the hide event (R20, G1)', () => {
  const RECORDS = 5;
  const shownBut = (...hidden: number[]): Uint8Array => { const d = new Uint8Array(RECORDS).fill(1); for (const i of hidden) d[i] = 0; return d; };

  it('hide clears a pick whose record it hides and keeps one it shows', () => {
    expect(selectionStep(picked(TYPED), { kind: 'hide', dot: shownBut(PICKED) })).toEqual({ picked: NO_PICK, search: TYPED });
    const before = picked(TYPED);
    expect(selectionStep(before, { kind: 'hide', dot: shownBut(OTHER) }), 'the same state: nothing changed').toBe(before);
  });

  it('with no pick it changes nothing', () => {
    const none = { picked: NO_PICK, search: TYPED };
    expect(selectionStep(none, { kind: 'hide', dot: shownBut(0, 1, 2, 3, 4) })).toBe(none);
  });

  it('a bitset too short to hold the pick clears it, never keeps it on a guess (S2)', () => {
    expect(selectionStep(picked(), { kind: 'hide', dot: new Uint8Array(PICKED).fill(1) }).picked).toBe(NO_PICK);
  });
});

describe('a new load forgets the pick of the old cloud', () => {
  it('clears the pick, whose index read the old cloud, and keeps the search text', () => {
    expect(selectionStep(picked(TYPED), { kind: 'reload' })).toEqual({ picked: NO_PICK, search: TYPED });
  });
});
