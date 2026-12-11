/**
 * Checks of the green-lit mockup that a client spec can hold, ported to the shipped scene (bundle-432, Q-1109): the count of a routed line stands at
 * the middle of its longest drawn piece (spec-3d6:70), and each box's pencil is named for what it opens, "Edit the schema for X" on a declared
 * type and "Declare a schema for X" on an undeclared one (check.mjs:648,650). The mockup's browser-only checks are cases of
 * testing/data-model-3d-bench.mjs.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import en from '../../../../../public/assets/i18n/en.json';
import { Scene3dComponent } from './scene-3d.component';
import { yflowsErModel } from './er-model.fixture';
import { VIEW_H, VIEW_W, cardOf, mountScene, num, stubMotion, stubSceneSize, traces } from './scene-test-harness';

const undo: (() => void)[] = [];
/** Route points are written to two digits and the count's place to three: within this, px. */
const MID_SLACK = 0.02;
const PICK = 'Phase';
/** The type the pencil spec leaves undeclared. */
const UNDECLARED = 'Gate';

describe('mockup checks ported to the 3D scene (Q-1109)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('each routed line\'s count stands at the middle of the line\'s longest drawn piece (spec-3d6:70)', () => {
    const { fixture, el } = mountScene();
    cardOf(el, PICK).click();
    fixture.detectChanges();
    const routed = traces(el).filter((t) => t.dataset['route'] === '1');
    expect(routed.length, 'premise: the pick routed no line').toBeGreaterThan(2);
    let bent = 0;
    for (const t of routed) {
      const pts = JSON.parse(t.dataset['pts']!) as [number, number][], key = t.dataset['pair']!;
      let at = 0, best = -1;
      for (let i = 0; i + 1 < pts.length; i++) {
        const d = Math.hypot(pts[i + 1]![0] - pts[i]![0], pts[i + 1]![1] - pts[i]![1]);
        if (d > best) { best = d; at = i; }
      }
      if (pts.length > 2) bent++;
      const lbl = [...el.querySelectorAll<HTMLElement>('.lbl')].find((l) => l.dataset['pair'] === key)!;
      expect(lbl, `${key}: no count drawn`).toBeTruthy();
      expect(Math.abs(num(lbl, 'mx') - (pts[at]![0] + pts[at + 1]![0]) / 2), `${key}: the count is off its longest piece across`).toBeLessThan(MID_SLACK);
      expect(Math.abs(num(lbl, 'my') - (pts[at]![1] + pts[at + 1]![1]) / 2), `${key}: the count is off its longest piece down`).toBeLessThan(MID_SLACK);
    }
    expect(bent, 'premise: no routed line has a corner, so no longest piece was told apart').toBeGreaterThan(0);
  });

  it('a declared type\'s pencil is named "Edit the schema for" the type, an undeclared one\'s "Declare a schema for" it (check.mjs:648,650)', () => {
    TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule({ translation: { en } })] });
    const fixture = TestBed.createComponent(Scene3dComponent);
    const model = yflowsErModel();
    fixture.componentRef.setInput('model', { ...model, entityTypes: model.entityTypes.map((t) => (t.type === UNDECLARED ? { ...t, declared: false } : t)) });
    fixture.componentRef.setInput('canEdit', true);
    fixture.detectChanges();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const pens = [...el.querySelectorAll<HTMLElement>('.world .card[data-type] .pen')];
    expect(pens.length, 'premise: an admin\'s type boxes carry no pencils').toBeGreaterThan(2);
    for (const pen of pens) {
      const type = pen.closest<HTMLElement>('.card')!.dataset['type']!;
      const want = `${type === UNDECLARED ? 'Declare a schema for' : 'Edit the schema for'} ${type}`;
      expect(pen.getAttribute('aria-label'), `${type}: the pencil's name`).toBe(want);
      expect(pen.getAttribute('title'), `${type}: the pencil's tooltip`).toBe(want);
    }
    expect(pens.some((p) => p.closest<HTMLElement>('.card')!.dataset['type'] === UNDECLARED), `premise: ${UNDECLARED} carries no pencil`).toBe(true);
  });
});
