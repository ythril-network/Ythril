/**
 * Every type box is drawn (Q-1118, bench finding B4): the opening view's depth fade took the farthest type box to opacity 0 (`farOpacity: 0`,
 * look-defaults.json, read by drawScene), which the scene neither draws nor picks, so one box of the space was never on the canvas (Profile of 31
 * on y-flows, Flow-12 of 120). The fade now stops at a floor above what is drawn.
 *
 * What it prevents: a type that is in the model and nowhere on the screen, which no reader can select, search to or edit.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cards, mountScene, stubMotion, stubSceneSize, VIEW_H, VIEW_W } from './scene-test-harness';

/** What a box at the far end of the fade must at least be drawn at: the scene draws and picks from half a per cent; this is a box a reader sees. */
const DRAWN_AT_LEAST = 0.05;

describe('every type box is drawn, the farthest one dimmest (B4)', () => {
  const undo: (() => void)[] = [];
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('no type box is drawn at nothing, and the farthest is still the dimmest', () => {
    const { el } = mountScene();
    const types = cards(el).filter((c) => c.dataset['type'] !== undefined);
    expect(types.length).toBeGreaterThan(1);
    const drawnOp = (c: HTMLElement): number => Number(c.dataset['drawnOp']);
    expect(types.filter((c) => !(drawnOp(c) >= DRAWN_AT_LEAST)).map((c) => `${c.dataset['node']} ${c.dataset['drawnOp']}`), 'type boxes drawn at nothing').toEqual([]);
    expect(Math.min(...types.map(drawnOp)), 'the farthest is still the dimmest').toBeLessThan(Math.max(...types.map(drawnOp)));
  });

  it('the scene\'s hook lists every type box as drawn', () => {
    const { el } = mountScene();
    const types = cards(el).filter((c) => c.dataset['type'] !== undefined);
    expect(types.length).toBeGreaterThan(1);
    expect(types.filter((c) => c.dataset['visible'] !== '1').map((c) => c.dataset['node'])).toEqual([]);
  });
});
