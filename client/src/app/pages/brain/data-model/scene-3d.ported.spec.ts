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
import { VIEW_H, VIEW_W, cards, clickBox, frameOf, hoverAt, installSceneGl, mountScene, stubMotion, stubSceneSize, traces } from './scene-test-harness';
import { BOX_W, HEAD_H } from './look-defaults';
import { PEN_RIGHT, PEN_SIZE } from './scene-gl/face-texture';
import { HALF } from './vec3';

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
    clickBox(el, PICK);
    fixture.detectChanges();
    const routed = traces(el).filter((t) => t.dataset['route'] === '1');
    const f = frameOf(fixture);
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
      // the count as the frame hands it to the painter
      const li = f.lineKeys.indexOf(key);
      let c = -1;
      for (let k = 0; k < f.counts.count; k++) if (f.counts.line[k] === li) c = k;
      expect(c, `${key}: no count drawn`).toBeGreaterThanOrEqual(0);
      expect(Math.abs(f.counts.at[c * 3]! - (pts[at]![0] + pts[at + 1]![0]) / 2), `${key}: the count is off its longest piece across`).toBeLessThan(MID_SLACK);
      expect(Math.abs(f.counts.at[c * 3 + 1]! - (pts[at]![1] + pts[at + 1]![1]) / 2), `${key}: the count is off its longest piece down`).toBeLessThan(MID_SLACK);
    }
    expect(bent, 'premise: no routed line has a corner, so no longest piece was told apart').toBeGreaterThan(0);
  });

  it('a declared type\'s pencil is named "Edit the schema for" the type, an undeclared one\'s "Declare a schema for" it (check.mjs:648,650)', () => {
    installSceneGl();
    TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule({ translation: { en } })] });
    const fixture = TestBed.createComponent(Scene3dComponent);
    const model = yflowsErModel();
    fixture.componentRef.setInput('model', { ...model, entityTypes: model.entityTypes.map((t) => (t.type === UNDECLARED ? { ...t, declared: false } : t)) });
    fixture.componentRef.setInput('canEdit', true);
    fixture.detectChanges();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    // the pencil is drawn on the box's face: the scene names what it does in the hook, and the canvas's tooltip says it with the pointer on it
    const pens = cards(el).filter((c) => c.dataset['type'] && c.dataset['pen']);
    expect(pens.length, 'premise: an admin\'s type boxes carry no pencils').toBeGreaterThan(2);
    const rects = new Map((fixture.componentInstance as unknown as { snapshot(): { boxes: { id: string; x: number; y: number; w: number; h: number; visible: boolean }[] } })
      .snapshot().boxes.map((b) => [b.id, b] as const));
    const canvas = el.querySelector('canvas')!;
    let hovered = 0, covered = 0;
    for (const card of pens) {
      const type = card.dataset['type']!, want = `${type === UNDECLARED ? 'Declare a schema for' : 'Edit the schema for'} ${type}`;
      expect(card.dataset['pen'], `${type}: the pencil's action`).toBe(type === UNDECLARED ? 'declare' : 'edit');
      const r = rects.get(type);
      if (!r?.visible) continue;
      // along the head row, from the right edge in: the first title the canvas shows there is the pencil's
      const y = r.y + HEAD_H * HALF * (r.w / BOX_W);
      let title: string | null = null;
      for (let u = 0.99; u > 0.6 && !title?.includes('schema'); u -= 0.01) {
        hoverAt(el, r.x + r.w * u, y);
        fixture.detectChanges();
        title = canvas.getAttribute('title');
      }
      if (!title?.includes('schema')) {
        // a pencil drawn under a box nearer the viewer is that box's to answer: the pointer there is on the nearer box, and no pencil is reachable
        hoverAt(el, r.x + r.w * (BOX_W - PEN_RIGHT - PEN_SIZE * HALF) / BOX_W, y);
        const here = (fixture.componentInstance as unknown as { snapshot(): { boxes: { id: string; hover: boolean }[] } }).snapshot().boxes;
        if (!here.find((b) => b.id === type)?.hover) { covered++; continue; }
      }
      expect(title, `${type}: the pencil's tooltip`).toBe(want);
      hovered++;
    }
    expect(covered, `premise: every pencil was covered (${covered} of ${pens.length})`).toBeLessThan(pens.length);
    expect(hovered, 'premise: no pencil was in view to point at').toBeGreaterThan(2);
    expect(pens.some((c) => c.dataset['type'] === UNDECLARED), `premise: ${UNDECLARED} carries no pencil`).toBe(true);
  });
});
