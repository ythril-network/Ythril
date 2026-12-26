/**
 * The W3C User Timing mark the Data model tab's 3D scene writes for the browser bench (bundle-432, Q-1061).
 *
 * testing/data-model-3d-bench.mjs times a pick from the pointer press to this mark, which the scene writes when a new selection's boxes have
 * arrived on the focus plane and the router's first step is there (its first lines are then drawn), and one mark per routing step drawn. The bench is plain JavaScript and repeats the name;
 * testing/standalone/the-data-model-bench-reads-the-mark-the-scene-writes.test.js holds the two spellings equal.
 *
 * What it prevents: a bench that guesses a settled pick from screenshots or from route markup that later changes move, and a mark left from an
 * earlier pick read as this one's (each selection clears it first).
 */
import { clearTimings, markTiming } from '../../../core/user-timing';

export const DATA_MODEL_MARKS = {
  /** A new selection's boxes have arrived and its routes are drawn: once per pick; never for leaving the selection. */
  selectionSettled: 'data-model:selection-settled',
  /** A routing step of the pick is drawn (Q-1115): one per step drawn, so the bench reads the gaps between steps. */
  routeStep: 'data-model:route-step',
  /** The pick's routing went on (Q-1115, speed round): one per frame in which the router's step came, new state or not, so the bench reads that progress is seen each second. */
  routeProgress: 'data-model:route-progress',
  /** The scene has drawn the model for the first time since it was mounted (Q-1121): the end of a large space's opening. */
  modelShown: 'data-model:model-shown',
} as const;

/** The marks of one pick: a new selection clears these and leaves the opening's. */
const PICK_MARKS = [DATA_MODEL_MARKS.selectionSettled, DATA_MODEL_MARKS.routeStep, DATA_MODEL_MARKS.routeProgress];

/** The selection's boxes have arrived on the focus plane and its first routing step is drawn. */
export const markSelectionSettled = (): void => markTiming(DATA_MODEL_MARKS.selectionSettled);

/** A routing step of the pick is drawn. */
export const markRouteStep = (): void => markTiming(DATA_MODEL_MARKS.routeStep);

/** The pick's routing went on: a step came, with a new state to draw or not. */
export const markRouteProgress = (): void => markTiming(DATA_MODEL_MARKS.routeProgress);

/** The mounted scene's first picture is drawn. */
export const markModelShown = (): void => markTiming(DATA_MODEL_MARKS.modelShown);

/** A selection starts (or is left): the last pick's mark goes, so the next one read is this selection's own. */
export const clearDataModelMarks = (): void => clearTimings(PICK_MARKS);
