/**
 * The pick of the Graph tab's cloud as one pure reducer (Q-1079; row C2 of the f48 decomposition, D-97): the picked record and the search text,
 * and every way they change, as events.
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

/** What a key went to: an element's tag name and whether its text is editable. */
export interface KeyTarget {
  readonly tagName: string;
  readonly isContentEditable?: boolean;
}

/** Every way the selection changes. */
export type SelectionEvent =
  | { readonly kind: 'pick'; readonly index: number }
  | { readonly kind: 'click'; readonly hit: number; readonly travel: number }
  | { readonly kind: 'escape'; readonly target: KeyTarget | null }
  | { readonly kind: 'close' }
  | { readonly kind: 'whole' }
  | { readonly kind: 'reload' };

/** The selection after `event`. */
export function selectionStep(state: Selection, event: SelectionEvent): Selection {
  void event;
  return state;
}
