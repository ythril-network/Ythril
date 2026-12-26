/**
 * Work of a large space cut into parts, one a turn of the page (Q-1121), so the page paints and answers between two of them.
 *
 * - `oneATurn(count, limit)`: `count` says how many parts there are, and it goes up by one in each turn until it reaches `limit`. What reads it makes
 *   only the parts it counts. Every such count asks the page's one row of turns (`turn-row.ts`), so no two of them go up in the same turn.
 * - `partsMade(parts, of, first)`: such a count for a list, which starts again when the list is about something else.
 * - `rowsInTurns(selection, all)`: the rows of a side panel's list that are made so far.
 *
 * What it prevents: a page that stands still while the panels, the keyboard list and the scene of thousands of types are made in one turn; and a part
 * that arrives after what it belongs to is gone or has been counted anew. A long list is filled in turns rather than left out of the layout while it
 * is out of sight (`content-visibility`): the browser tells a screen reader nothing of a row it leaves out.
 */
import { computed, effect, inject, linkedSignal, type Signal, type WritableSignal } from '@angular/core';
import { sameSelection, type Selection } from './selection';
import { TurnRow } from './turn-row';

/** How many rows of a list one turn of the page makes: few enough that the page answers between two parts, on a slow computer too. */
export const PART_ROWS = 100;

/** Called in an injection context, and ends with it. A count set from outside goes on from there. */
export function oneATurn(count: WritableSignal<number>, limit: () => number): void {
  const row = inject(TurnRow);
  effect((onCleanup) => {
    if (count() < limit()) onCleanup(row.ask(() => count.update((n) => n + 1)));
  });
}

/**
 * How many parts of a list of `parts()` parts are made: `first()` at once, and one more a turn. It starts again when the list is about another selection
 * (`of`), and it never counts more parts than there are, so a list that was emptied and is filled again is made in turns too. A list read again in
 * place keeps what is made: no row is taken from under the reader. Called in an injection context.
 */
export function partsMade(parts: () => number, of: () => Selection | null = () => null, first: () => number = () => 1): WritableSignal<number> {
  const made = linkedSignal<{ readonly parts: number; readonly of: Selection | null; readonly first: number }, number>({
    source: () => ({ parts: parts(), of: of(), first: first() }),
    computation: (now, before) => {
      const start = Math.min(now.first, now.parts);
      return before && sameSelection(before.source.of, now.of) ? Math.max(start, Math.min(before.value, now.parts)) : start;
    },
  });
  oneATurn(made, parts);
  return made;
}

/**
 * The rows of a list that are made so far, of `all()` that `selection` lists. `all` answers no row while the list is not drawn: the parts of a list
 * nobody sees would take turns from what is drawn. Called in an injection context.
 */
export function rowsInTurns<T>(selection: () => Selection | null, all: () => readonly T[]): Signal<readonly T[]> {
  const rows = computed(all), made = partsMade(() => Math.ceil(rows().length / PART_ROWS), selection);
  return computed(() => rows().slice(0, made() * PART_ROWS));
}
