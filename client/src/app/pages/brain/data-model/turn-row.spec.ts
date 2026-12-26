/**
 * The page's row of turns (Q-1121): whoever has a part to make asks for a turn, and one part is made in each.
 *
 *  - Two askers never share a turn, and they are served in the order they asked.
 *  - An asker that waits stands in the row once, and one that took its turn back is passed over.
 *  - A part that throws is told to the page's error handler, and the row goes on.
 *  - `afterDrawn` begins a turn only when the browser has drawn a frame; a page out of sight draws none and goes on without.
 */
import { ErrorHandler } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NEXT_TURN, TurnRow, afterDrawn } from './turn-row';

describe('the row of turns', () => {
  let begin: (() => void)[];
  let made: string[];
  let faults: unknown[];
  let row: TurnRow;
  const part = (name: string) => (): void => { made.push(name); };
  /** The next turn begins. */
  const turn = (): void => { begin.shift()?.(); };

  beforeEach(() => {
    begin = []; made = []; faults = [];
    TestBed.configureTestingModule({ providers: [
      { provide: NEXT_TURN, useValue: (b: () => void) => { begin.push(b); } },
      { provide: ErrorHandler, useValue: { handleError: (e: unknown) => { faults.push(e); } } },
    ] });
    row = TestBed.inject(TurnRow);
  });

  it('makes one part a turn, in the order asked, and asks for no turn when nobody waits', () => {
    row.ask(part('a')); row.ask(part('b')); row.ask(part('c'));
    expect(made, 'nothing is made at once').toEqual([]);
    const after = [1, 2, 3].map(() => { expect(begin.length, 'one turn is asked for at a time').toBe(1); turn(); return [...made]; });
    expect(after).toEqual([['a'], ['a', 'b'], ['a', 'b', 'c']]);
    expect(begin).toEqual([]);
  });

  it('gives an asker one place while it waits, and a new one at the end once it was served', () => {
    const list = part('list');
    const again = (): void => { made.push('again'); if (made.length < 4) row.ask(again); };
    row.ask(list); row.ask(list); row.ask(again); row.ask(list);
    while (begin.length) turn();
    expect(made).toEqual(['list', 'again', 'again', 'again']);
  });

  it('serves the others before an asker that asks from inside its turn', () => {
    const greedy = (): void => { made.push('greedy'); if (made.length < 4) row.ask(greedy); };
    row.ask(greedy); row.ask(part('other'));
    while (begin.length) turn();
    expect(made).toEqual(['greedy', 'other', 'greedy', 'greedy']);
  });

  it('passes over a part that was taken back, and leaves the others', () => {
    const back = row.ask(part('gone'));
    row.ask(part('stays'));
    back();
    back();
    while (begin.length) turn();
    expect(made).toEqual(['stays']);
  });

  it('tells a part that throws to the error handler, and makes the next one', () => {
    const fault = new Error('no memory');
    row.ask(() => { throw fault; });
    row.ask(part('next'));
    while (begin.length) turn();
    expect([faults, made]).toEqual([[fault], ['next']]);
  });
});

describe('when a turn begins', () => {
  let frames: Map<number, FrameRequestCallback>;
  let hidden: boolean;
  const drawFrame = (): void => { const due = [...frames.values()]; frames.clear(); for (const f of due) f(0); };
  /** Every task that was posted has run. */
  const tasks = async (): Promise<void> => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); };
  const outOfSight = (is: boolean): void => { hidden = is; document.dispatchEvent(new Event('visibilitychange')); };

  beforeEach(() => {
    frames = new Map(); hidden = false;
    let n = 0;
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { frames.set(++n, f); return n; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('waits for a frame, and begins in a task of its own after it', async () => {
    const begun = vi.fn();
    afterDrawn(begun);
    await tasks();
    expect(begun, 'no frame was drawn').not.toHaveBeenCalled();
    drawFrame();
    // what the frame's own callback left to do right behind it has run now, and no task has: a browser lays the page out in between
    await Promise.resolve();
    expect(begun, 'the frame that is being drawn holds no part').not.toHaveBeenCalled();
    await tasks();
    expect(begun).toHaveBeenCalledTimes(1);
  });

  it('begins without a frame in a page out of sight', async () => {
    hidden = true;
    const begun = vi.fn();
    afterDrawn(begun);
    await tasks();
    expect(begun).toHaveBeenCalledTimes(1);
  });

  it('goes on when the page goes out of sight while it waits, once', async () => {
    const begun = vi.fn();
    afterDrawn(begun);
    outOfSight(false);
    await tasks();
    expect(begun, 'the page is still in sight').not.toHaveBeenCalled();
    outOfSight(true);
    await tasks();
    expect(begun, 'the turn still waits for a frame, and a page out of sight draws none').toHaveBeenCalledTimes(1);
    outOfSight(true);
    drawFrame();
    await tasks();
    expect(begun).toHaveBeenCalledTimes(1);
  });

  it('holds for the row as the page uses it, with nothing put in its place', async () => {
    TestBed.resetTestingModule();
    const made = vi.fn();
    TestBed.inject(TurnRow).ask(made);
    await tasks();
    expect(made, 'a part was made before a frame was drawn').not.toHaveBeenCalled();
    drawFrame();
    await tasks();
    expect(made).toHaveBeenCalledTimes(1);
  });
});
