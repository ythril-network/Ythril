/**
 * The page's turns for a spec whose subject takes them (Q-1121): the spec begins each one itself, so what one turn did can be read before the next, on
 * every runner. When a turn begins on the page is `turn-row.spec.ts`'s own subject.
 */
import type { Provider } from '@angular/core';
import { nextTask } from '../../../core/diagram-layout';
import { NEXT_TURN, type NextTurn } from './turn-row';

const beginning = (useValue: NextTurn): Provider => ({ provide: NEXT_TURN, useValue });

/** `provider` goes into the test module; `run` begins the turn that was asked for and says whether there was one. */
export interface HeldTurns { readonly provider: Provider; run(): boolean }

export function heldTurns(): HeldTurns {
  const due: (() => void)[] = [];
  return {
    provider: beginning((begin) => { due.push(begin); }),
    run: () => { const begin = due.shift(); begin?.(); return begin !== undefined; },
  };
}

/** Turns that begin by themselves, each in a task and without a frame, for a spec that only waits until everything is there. */
export const turnsWithoutFrames: Provider = beginning((begin) => { void nextTask().then(begin); });
