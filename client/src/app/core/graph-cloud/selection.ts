/**
 * The pick of the Graph tab's cloud as one pure reducer (Q-1079; row C2 of the f48 decomposition, D-97): the picked record and the search text,
 * and every way they change, as events.
 *
 * ## What it answers
 *
 * `selectionStep(state, event)`: the selection after a pick (a dot, Enter on the hovered dot, an entry of the Relations tab, a focus record), a
 * click on the canvas, Escape, the record panel's close, Whole cloud or a new load. An event that changes nothing answers the same state object,
 * so a caller tells "nothing happened" by identity; one that changes it answers a new frozen object, and the old one is never written.
 *
 * ## What it prevents
 *
 * A selection that cannot be cleared (D-97). The five ways to clear it are five events of one function, each pinned by its spec, so none is
 * forgotten in one place or broken unseen in another: a click on empty space that travelled under {@link CLICK_SLOP_PX} (a drag of that or more
 * is a camera move and changes nothing), a click on the picked dot, Escape from anything but a text field (a field's Escape is the field's),
 * the panel's close, and Whole cloud, which clears the search text too. The folder imports nothing of Angular or the app, so the rules run
 * without a browser.
 */

/** A press that travels less than this many CSS pixels is a click, not a drag (mockup C). */
export const CLICK_SLOP_PX = 4;
/** The picked index when no record is picked. */
export const NO_PICK = -1;

/** The picked record (its index in the cloud, or {@link NO_PICK}) and the text of the search (row D1 fills it). */
export interface Selection {
  readonly picked: number;
  readonly search: string;
}

/** No pick and no search. */
export const NO_SELECTION: Selection = Object.freeze({ picked: NO_PICK, search: '' });

/** What a key went to: an element's tag name, whether its text is editable, and for an input its `type` (absent is `text`). */
export interface KeyTarget {
  readonly tagName: string;
  readonly isContentEditable?: boolean;
  readonly type?: string;
}

/** Every way the selection changes. */
export type SelectionEvent =
  /** A record picked by index: a dot clicked or Entered, an entry of the Relations tab, the focus record a table sent. */
  | { readonly kind: 'pick'; readonly index: number }
  /** A primary-button press lifted on the canvas: the dot under it (or {@link NO_PICK}) and how far the pointer travelled, CSS px. */
  | { readonly kind: 'click'; readonly hit: number; readonly travel: number }
  /** Escape, with the element that had the focus (null for none). */
  | { readonly kind: 'escape'; readonly target: KeyTarget | null }
  /** The record panel's close. */
  | { readonly kind: 'close' }
  /** Whole cloud: the pick and the search cleared. */
  | { readonly kind: 'whole' }
  /** A new cloud is read: the picked index named a record of the old one, so it goes; the search text stays. */
  | { readonly kind: 'reload' };

/** The elements whose Escape is their own (a typed value, an open list). */
const TEXT_FIELD_TAGS: ReadonlySet<string> = new Set(['TEXTAREA', 'SELECT']);
/** The input types that take typed text or a typed date or time; a checkbox, a radio, a button or a slider takes none. */
const TEXT_INPUT_TYPES: ReadonlySet<string> = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'datetime-local', 'month', 'week', 'time']);

/** Whether a key sent to `target` belongs to a text field: a text-like input, a textarea, a select or an editable element. */
export function isTextField(target: KeyTarget | null): boolean {
  if (!target) return false;
  const tag = target.tagName.toUpperCase();
  if (tag === 'INPUT') return TEXT_INPUT_TYPES.has((target.type ?? 'text').toLowerCase());
  return TEXT_FIELD_TAGS.has(tag) || target.isContentEditable === true;
}

const withPick = (state: Selection, picked: number): Selection =>
  state.picked === picked ? state : Object.freeze({ ...state, picked });

/** The selection after `event`; the same object when the event changes nothing. */
export function selectionStep(state: Selection, event: SelectionEvent): Selection {
  switch (event.kind) {
    case 'pick': return withPick(state, event.index);
    case 'click':
      if (event.travel >= CLICK_SLOP_PX) return state;
      // a click on another dot picks it; on empty space, or on the picked dot again, it clears the pick (owner, 2026-12-04)
      return withPick(state, event.hit >= 0 && event.hit !== state.picked ? event.hit : NO_PICK);
    case 'escape': return isTextField(event.target) ? state : withPick(state, NO_PICK);
    case 'close':
    case 'reload': return withPick(state, NO_PICK);
    case 'whole': return state.picked === NO_PICK && state.search === '' ? state : NO_SELECTION;
  }
}
