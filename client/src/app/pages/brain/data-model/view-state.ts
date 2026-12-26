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
 *   pair whose two ends are one box, is ignored, and a switch that hides the selection leaves it, as does a model read again that does not draw it.
 *   The guard is here, so no caller can skip it.
 * - A hit index pointing past the hits: it goes back to the first on every query, mode or switch change and with every model, and wraps when stepped.
 * - A selection or filter carried from one space into another: a model loaded for a new space clears the switches, the search and the selection.
 * - A kind box mistaken for a type named like its id (`kind:facts`): a kind box is selected as a `record-kind`, never as a `type`.
 */
import type { RecordKind } from '../../../core/graph-cloud/record-kinds';
import type { Selection } from './selection';
import { recordKindOfBox } from './categories';
import { KIND_KEYS, kindId } from './er-scene-model';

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
  | { readonly type: 'loaded'; readonly sameSpace: boolean }
  /** A model of the open space took the place of the one shown (`ctx` is of the new one): its types changed. */
  | { readonly type: 'reread' };

/** What the reducer reads from the shown scene. */
export interface ViewCtx {
  /** The ids the shown scene draws (`cloudOf(shown)`). */
  readonly drawable: ReadonlySet<string>;
  /** The current search hits, in drawn order. */
  readonly hits: readonly string[];
  /** The kind of record a node id stands for; null for an id the model does not hold. */
  readonly kindOfId: (id: string) => RecordKind | null;
}

/** The opening state as a fresh object, so no caller shares the opening state's set. */
const opening = (): ViewState => ({ ...INITIAL_VIEW, hidden: new Set<RecordKind>() });

/** The kinds of record a selection's core stands for: a type is an entity, a kind box its kind, a line each of its two ends. */
function kindsOf(selection: Selection, ctx: ViewCtx): (RecordKind | null)[] {
  if (selection.kind === 'type') return ['entity'];
  if (selection.kind === 'record-kind') return [recordKindOfBox(selection.key)];
  return [ctx.kindOfId(selection.a), ctx.kindOfId(selection.b)];
}

/**
 * Whether the shown scene draws what `selection` names: a type drawn as a type, a kind box drawn, or a line between two different drawn boxes.
 * The B1 guard: everything else (the shelf, a switched-off kind, an unknown id, a line from a box to itself) is never selected.
 */
function isDrawn(selection: Selection, ctx: ViewCtx): boolean {
  if (selection.kind === 'type') return ctx.drawable.has(selection.id) && ctx.kindOfId(selection.id) === 'entity';
  if (selection.kind === 'record-kind') return ctx.drawable.has(kindId(selection.key));
  return selection.a !== selection.b && ctx.drawable.has(selection.a) && ctx.drawable.has(selection.b);
}

/** A hit's id as a selection: a kind box by its key, anything else as a type. */
function selectionOfHit(id: string, ctx: ViewCtx): Selection {
  const kind = ctx.kindOfId(id), key = KIND_KEYS.find((k) => recordKindOfBox(k) === kind);
  return kind !== 'entity' && key && kindId(key) === id ? { kind: 'record-kind', key } : { kind: 'type', id };
}

/** `selection` if it is still drawn under `hidden`; null when a switched-off kind holds its core. */
function keptUnder(selection: Selection | null, hidden: ReadonlySet<RecordKind>, ctx: ViewCtx): Selection | null {
  return selection && kindsOf(selection, ctx).some((k) => k !== null && hidden.has(k)) ? null : selection;
}

/** The state after `event`. */
export function viewStep(state: ViewState, event: ViewEvent, ctx: ViewCtx): ViewState {
  switch (event.type) {
    case 'toggle': {
      const hidden = new Set(state.hidden);
      if (!hidden.delete(event.kind)) hidden.add(event.kind);
      return { ...state, hidden, hit: 0, selection: keptUnder(state.selection, hidden, ctx) };
    }
    case 'query':
      return { ...state, query: event.text, hit: 0 };
    case 'mode':
      return { ...state, mode: event.mode, hit: 0 };
    case 'step': {
      const n = ctx.hits.length;
      return n ? { ...state, hit: (((state.hit + event.by) % n) + n) % n } : { ...state, hit: 0 };
    }
    case 'enter': {
      const id = ctx.hits[state.hit];
      return id === undefined ? state : viewStep(state, { type: 'pick', selection: selectionOfHit(id, ctx) }, ctx);
    }
    case 'pick':
      if (event.selection === null) return { ...state, selection: null };
      return isDrawn(event.selection, ctx) ? { ...state, selection: event.selection } : state;
    case 'escape':
      return { ...state, selection: null };
    case 'reset':
      return opening();
    case 'loaded':
      return event.sameSpace ? { ...state, hit: 0, selection: null } : opening();
    case 'reread':
      return { ...state, hit: 0, selection: state.selection && isDrawn(state.selection, ctx) ? state.selection : null };
  }
}
