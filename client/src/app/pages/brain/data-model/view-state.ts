/**
 * The Data model tab's view state as one pure reducer (bundle-431, Q-1056; design 8.1, 10.6): which kinds are switched off, the search text and
 * mode, the current search hit, and the selection.
 *
 * ## What it answers
 *
 * `viewStep(state, event, ctx)`: the state after one event (a switch toggled, the query or mode changed, a step through the hits, Enter, a pick,
 * Escape, Reset view, a model loaded), given what the shown scene draws (`ctx.drawable`), the current hits (`ctx.hits`) and each id's kind
 * (`ctx.kindOfId`).
 *
 * ## What it prevents
 *
 * - A selection of something not drawn: a pick or an Enter of an id the shown scene does not draw (on the shelf, switched off, unknown), or of a
 *   pair whose two ends are one box, is ignored, and a switch that hides the selection leaves it. The guard is here, so no caller can skip it.
 * - A hit index pointing past the hits: it goes back to the first on every query, mode or switch change, and wraps when stepped.
 * - A selection or filter carried from one space into another: a model loaded for a new space clears the switches, the search and the selection.
 * - A kind box mistaken for a type named like its id (`kind:facts`): a kind box is selected as a `record-kind`, never as a `type`.
 */
import type { RecordKind } from '../../../core/graph-cloud/record-kinds';
import type { Selection } from './selection';

export interface ViewState {
  readonly hidden: ReadonlySet<RecordKind>;
  readonly query: string;
  readonly mode: 'text' | 'regex';
  readonly hit: number;
  readonly selection: Selection | null;
}

/** Every kind shown, no search, no selection: the tab's state on open and after Reset view. */
export const INITIAL_VIEW: ViewState = { hidden: new Set<RecordKind>(), query: '', mode: 'text', hit: 0, selection: null };

export type ViewEvent =
  | { readonly type: 'toggle'; readonly kind: RecordKind }
  | { readonly type: 'query'; readonly text: string }
  | { readonly type: 'mode'; readonly mode: 'text' | 'regex' }
  | { readonly type: 'step'; readonly by: 1 | -1 }
  | { readonly type: 'enter' }
  | { readonly type: 'pick'; readonly selection: Selection | null }
  | { readonly type: 'escape' }
  | { readonly type: 'reset' }
  | { readonly type: 'loaded'; readonly sameSpace: boolean };

/** What the reducer reads from the shown scene. */
export interface ViewCtx {
  /** The ids the shown scene draws (`cloudOf(shown)`). */
  readonly drawable: ReadonlySet<string>;
  /** The current search hits, in drawn order. */
  readonly hits: readonly string[];
  /** The kind of record a node id stands for; null for an id the model does not hold. */
  readonly kindOfId: (id: string) => RecordKind | null;
}

/** The state after `event`. */
export function viewStep(state: ViewState, event: ViewEvent, ctx: ViewCtx): ViewState {
  void state;
  void event;
  void ctx;
  throw new Error('not built: viewStep');
}
