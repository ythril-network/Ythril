/**
 * The pick of the Graph tab's cloud as one pure reducer (Q-1079; row C2 of the f48 decomposition, D-97): the picked record and the search text,
 * and every way they change, as events.
 *
 * ## What it answers
 *
 * `selectionStep(state, event)`: the selection after a pick (a dot, Enter on the hovered dot, an entry of the Relations tab, a focus record), a
 * click on the canvas, Escape, the record panel's close, Whole cloud, a new load, a search text or a filter (bundle-441). An event that changes
 * nothing answers the same state object, so a caller tells "nothing happened" by identity; one that changes it answers a new frozen object, and
 * the old one is never written.
 *
 * ## What it prevents
 *
 * A selection that cannot be cleared (D-97). Every way to clear it is an event of one function, each pinned by its spec, so none is forgotten
 * in one place or broken unseen in another: a click on empty space that travelled under {@link CLICK_SLOP_PX} (a drag of that or more is a
 * camera move and changes nothing), a click on the picked dot, Escape from anything but a text field (a field's Escape is the field's), the
 * panel's close, Whole cloud, which clears the search text too, a search text, so its matches are what is lit, and a filter that hides the
 * picked record (`hide` keeps the pick only where the visibility's byte is exactly 1, so a short or stale bitset clears it). The rules import
 * nothing of Angular, so they run without a browser. Whether a key belongs to a text field is `core/text-field.ts`'s answer, re-exported here,
 * so the reducer and the Data model scene read one function.
 */
import { isTextField, type KeyTarget } from '../text-field';
import { isSearching } from './search';

export { isTextField, type KeyTarget } from '../text-field';

/** A press that travels less than this many CSS pixels is a click, not a drag (mockup C). */
export const CLICK_SLOP_PX = 4;
/** The picked index when no record is picked. */
export const NO_PICK = -1;

/** The picked edge index when no line is picked. */
export const NO_EDGE = -1;

/**
 * The picked record (its index in the cloud, or {@link NO_PICK}), the picked line (its index in `src`, or {@link NO_EDGE}; bundle-443) and the
 * text of the search (row D1 fills it). A record and a line are never picked together: picking one clears the other.
 */
export interface Selection {
  readonly picked: number;
  readonly edge: number;
  readonly search: string;
}

/** No pick and no search. */
export const NO_SELECTION: Selection = Object.freeze({ picked: NO_PICK, edge: NO_EDGE, search: '' });

/** Every way the selection changes. */
export type SelectionEvent =
  /** A record picked by index: a dot clicked or Entered, an entry of the Relations tab, the focus record a table sent. */
  | { readonly kind: 'pick'; readonly index: number }
  /** A line picked by index: a line clicked, or the open-edge button of a relation row (bundle-443). */
  | { readonly kind: 'pickEdge'; readonly index: number }
  /**
   * A primary-button press lifted on the canvas: the dot under it (or {@link NO_PICK}), the line under it (or {@link NO_EDGE}), and how far
   * the pointer travelled, CSS px. A dot wins over a line at the same point.
   */
  | { readonly kind: 'click'; readonly hit: number; readonly edgeHit: number; readonly travel: number }
  /** Escape, with the element that had the focus (null for none). */
  | { readonly kind: 'escape'; readonly target: KeyTarget | null }
  /** The record panel's close. */
  | { readonly kind: 'close' }
  /** Whole cloud: the pick and the search cleared. */
  | { readonly kind: 'whole' }
  /** A new cloud is read: the picked index named a record of the old one, so it goes; the search text stays. */
  | { readonly kind: 'reload' }
  /** The search text changed: text clears the pick, so the matches are what is lit; an empty text (the field's own Escape) keeps it. */
  | { readonly kind: 'search'; readonly text: string }
  /**
   * A filter changed: its visibility, one byte per record and one per line; the picked record stays only where its byte in `dot` is exactly 1,
   * the picked line only where its byte in `edge` is.
   */
  | { readonly kind: 'hide'; readonly dot: Uint8Array; readonly edge: Uint8Array };

/** `state` with `picked` and `edge` as given; the same object when both are already so. */
const withPicks = (state: Selection, picked: number, edge: number): Selection =>
  state.picked === picked && state.edge === edge ? state : Object.freeze({ ...state, picked, edge });

/** The selection after `event`; the same object when the event changes nothing. */
export function selectionStep(state: Selection, event: SelectionEvent): Selection {
  switch (event.kind) {
    case 'pick': return withPicks(state, event.index, NO_EDGE);
    case 'pickEdge': return withPicks(state, NO_PICK, event.index);
    case 'click':
      if (event.travel >= CLICK_SLOP_PX) return state;
      // a click on another dot picks it; on the picked dot again it clears the pick (owner, 2026-12-04); a dot wins over a line under it
      if (event.hit >= 0) return withPicks(state, event.hit !== state.picked ? event.hit : NO_PICK, NO_EDGE);
      // a click on another line picks it, on the picked line again clears it; on empty space it clears whatever is picked
      return withPicks(state, NO_PICK, event.edgeHit >= 0 && event.edgeHit !== state.edge ? event.edgeHit : NO_EDGE);
    case 'escape': return isTextField(event.target) ? state : withPicks(state, NO_PICK, NO_EDGE);
    case 'close':
    case 'reload': return withPicks(state, NO_PICK, NO_EDGE);
    case 'whole': return state.picked === NO_PICK && state.edge === NO_EDGE && state.search === '' ? state : NO_SELECTION;
    case 'search': {
      if (event.text === state.search) return state;
      // a blank text matches nothing, so it lights nothing in place of the pick: only text that can match clears it (challenge F1)
      const clears = isSearching(event.text);
      return Object.freeze({ picked: clears ? NO_PICK : state.picked, edge: clears ? NO_EDGE : state.edge, search: event.text });
    }
    case 'hide':
      // a short or stale bitset reads undefined, never 1, so it clears the pick instead of keeping it on a guess (vet g3 S2)
      return withPicks(state, state.picked === NO_PICK || event.dot[state.picked] === 1 ? state.picked : NO_PICK,
        state.edge === NO_EDGE || event.edge[state.edge] === 1 ? state.edge : NO_EDGE);
  }
}
