/**
 * The shelf of the 3D scene: the types and kinds with nothing to draw, behind the button at its bottom left. A schema may declare types by the
 * thousand that no record has yet, and all of them are on it (Q-1121).
 *
 * - Its rows are in the page only while it is open, and a long one is filled a part a turn, in the scene model's order, each named as its box would be.
 *   A scene that cannot draw shows no shelf, so it fills none.
 * - Which boxes are drawn and which are on the shelf is told in work that follows the size of the space. The work is counted, never timed: how often
 *   the shelf's ids and the boxes' ids are read.
 *
 * What it prevents: a scene that makes thousands of rows nobody sees as it is mounted, and a tab that stands still because the whole shelf was
 * searched for each box, or all boxes for each row.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { ErModel } from '../../../core/er-model.types';
import { kindWordKey } from '../../../core/graph-cloud/record-kinds';
import { yflowsErModel } from './er-model.fixture';
import { kindId, sceneModelOf } from './er-scene-model';
import type { PainterLifecycle } from './painter-lifecycle';
import { cloudOf, shelfOf } from './scene-geometry';
import { VIEW_H, VIEW_W, mountScene, stubMotion, stubSceneSize } from './scene-test-harness';
import { TurnRow } from './turn-row';
import { heldTurns } from './turn-row.fixture';

/** The most rows one turn may add, and a shelf of a few such parts. */
const A_TURN = 100, IDLE = Array.from({ length: 250 }, (_, i) => `Idle-${i}`);
/** The y-flows model beside types that are declared and hold nothing. */
const withIdle = (): ErModel => {
  const model = yflowsErModel(), nothing = { facts: 0, chrono: 0, files: 0 };
  return { ...model, entityTypes: [...model.entityTypes, ...IDLE.map((type) => ({ type, count: 0, declared: true, properties: [], linkedFrom: nothing }))] };
};

const undo: (() => void)[] = [];
beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true)); });
afterEach(() => { while (undo.length) undo.pop()!(); });

describe('the shelf of a space with many types that hold nothing', () => {
  const EXPECTED = sceneModelOf(withIdle()).shelf;
  const mountIdle = () => {
    const turns = heldTurns();
    TestBed.configureTestingModule({ providers: [turns.provider] });
    const { fixture, el } = mountScene(withIdle());
    const rows = (): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('.shelf-chip')];
    /** The number of rows, now and after each turn, until no further one is asked for. */
    const whole = (): number[] => { const seen = [rows().length]; while (turns.run()) { fixture.detectChanges(); seen.push(rows().length); } return seen; };
    whole();
    return { fixture, turns, rows, whole, toggle: (): void => { el.querySelector<HTMLButtonElement>('.shelf-toggle')!.click(); fixture.detectChanges(); } };
  };
  const mostInATurn = (seen: readonly number[]): number => Math.max(...seen.map((n, i) => n - (seen[i - 1] ?? 0)));

  it('its rows are in the page only while it is open, no turn adds more than a part of them, and it ends with every one', () => {
    const { rows, whole, toggle } = mountIdle();
    expect(EXPECTED.length, 'premise: the shelf holds several parts').toBeGreaterThan(2 * A_TURN);
    expect(rows(), 'a closed shelf has rows in the page').toEqual([]);
    toggle();
    const seen = whole();
    expect(mostInATurn(seen), `a turn made too many rows at once: ${seen.join(', ')}`).toBeLessThanOrEqual(A_TURN);
    expect(rows().map((r) => r.dataset['node'])).toEqual(EXPECTED);
    // the kind without records stands after the types, by its word
    expect(rows().map((r) => r.textContent?.trim())).toEqual(EXPECTED.map((id) => (id === kindId('chrono') ? kindWordKey('chrono') : id)));
    toggle();
    expect(rows(), 'the shelf was closed and its rows are still in the page').toEqual([]);
  });

  it('while the scene cannot draw, its open shelf leaves its turn to the next asker, and after Retry it is filled in turns again', () => {
    const { fixture, turns, rows, whole, toggle } = mountIdle();
    toggle();
    expect(rows().length, 'premise: the shelf is still filling').toBeLessThan(EXPECTED.length);
    const { painting } = fixture.componentInstance as unknown as { painting: PainterLifecycle };
    painting.showUnavailable('lost');
    fixture.detectChanges();
    expect(rows(), 'premise: the shelf is not in the page').toEqual([]);
    let given = false;
    TestBed.inject(TurnRow).ask(() => { given = true; });
    turns.run();
    expect(given, 'a shelf that is not in the page took the turn').toBe(true);
    whole();
    painting.retry();
    fixture.detectChanges();
    const seen = whole();
    expect(mostInATurn(seen), `a turn made too many rows at once: ${seen.join(', ')}`).toBeLessThanOrEqual(A_TURN);
    expect(rows().map((r) => r.dataset['node'])).toEqual(EXPECTED);
  });
});

describe('what is drawn and what is on the shelf', () => {
  /** A list of ids that counts how often one of them is read, and boxes that count how often their id is. */
  const counted = (count: number) => {
    const seen = { reads: 0 }, ids = Array.from({ length: count }, (_, i) => `t${i}`);
    const nodes = ids.map((id) => ({ get id(): string { seen.reads++; return id; } }));
    const shelf = new Proxy(ids.filter((_, i) => i % 2 === 1), {
      get: (list, key, self): unknown => { if (typeof key === 'string' && /^\d+$/.test(key)) seen.reads++; return Reflect.get(list, key, self); },
    });
    return { seen, scene: { nodes, shelf } };
  };

  it.each([
    ['the drawn boxes', cloudOf, 0],
    ['the boxes on the shelf', shelfOf, 1],
  ])('%s are told in work that follows the size of the space', (_, tell, from) => {
    const once = counted(200), twice = counted(400);
    tell(once.scene);
    const found = tell(twice.scene), reads = [once.seen.reads, twice.seen.reads];
    expect(found.map((n) => n.id)).toEqual(Array.from({ length: 200 }, (_, i) => `t${2 * i + from}`));
    expect(reads[1], `reads for 200 and for 400 boxes: ${reads.join(', ')}`).toBeLessThanOrEqual(2 * reads[0]!);
  });
});
