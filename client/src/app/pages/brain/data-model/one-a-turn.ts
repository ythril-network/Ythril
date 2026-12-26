/**
 * Work of a large space cut into parts, one a turn of the page (Q-1121), so the page paints and answers between two of them.
 *
 * - `oneATurn(count, limit)`: `count` says how many parts there are, and it goes up by one in each turn until it reaches `limit`. What reads it makes
 *   only the parts it counts.
 * - `partsMade(parts, of)`: such a count for a list, which starts again when the list is about something else.
 * - `rowsInTurns(selection, all)`: the rows of a side panel's list that are made so far.
 *
 * What it prevents: a page that stands still while the panels, the keyboard list and the scene of thousands of types are made in one turn; and a part
 * that arrives after what it belongs to is gone or has been counted anew. A long list is filled in turns rather than left out of the layout while it
 * is out of sight (`content-visibility`): the browser tells a screen reader nothing of a row it leaves out.
 */
import { computed, effect, linkedSignal, type Signal, type WritableSignal } from '@angular/core';
import { nextTask } from '../../../core/diagram-layout';
import { sameSelection, type Selection } from './selection';

/** How many rows of a list one turn of the page makes: few enough that the page answers between two parts. */
export const PART_ROWS = 200;

/** Called in an injection context, and ends with it. A count set from outside goes on from there. */
export function oneATurn(count: WritableSignal<number>, limit: () => number): void {
  effect((onCleanup) => {
    if (count() >= limit()) return;
    let gone = false;
    onCleanup(() => { gone = true; });
    void nextTask().then(() => { if (!gone) count.update((n) => n + 1); });
  });
}

/**
 * How many parts of a list of `parts()` parts are made: one at first, and one more a turn. It starts again when the list is about another selection
 * (`of`), and it never counts more parts than there are, so a list that was emptied and is filled again is made in turns too. A list read again in
 * place keeps what is made: no row is taken from under the reader. Called in an injection context.
 */
export function partsMade(parts: () => number, of: () => Selection | null = () => null): WritableSignal<number> {
  const made = linkedSignal<{ readonly parts: number; readonly of: Selection | null }, number>({
    source: () => ({ parts: parts(), of: of() }),
    computation: (now, before) => (before && sameSelection(before.source.of, now.of) ? Math.max(1, Math.min(before.value, now.parts)) : 1),
  });
  oneATurn(made, parts);
  return made;
}

/** The rows of a list that are made so far, of `all()` that `selection` lists. Called in an injection context. */
export function rowsInTurns<T>(selection: () => Selection | null, all: () => readonly T[]): Signal<readonly T[]> {
  const rows = computed(all), made = partsMade(() => Math.ceil(rows().length / PART_ROWS), selection);
  return computed(() => rows().slice(0, made() * PART_ROWS));
}
