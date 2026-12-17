/**
 * What the real-GPU drive of the WebGL2 scene found that the jsdom specs could not see (Q-1118 drive 1, V1 to V3): each case is red for its trigger.
 *
 * - V1: after a pick opens the details panel the scene is narrower; the canvas was left at the old size (the tab tells the scene its new width
 *   before the layout has it, so the measure that follows finds no change), the picture stretched and the pick disagreed with it;
 * - V2: where two lines cross the pick answers the line the painter draws last there, read from the lines the painter uploaded and drew;
 * - V3: the picked box of a 3-type model, a self-join among its joins, is drawn at the focus plane, never at nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { WritableSignal } from '@angular/core';
import type { Camera } from '../scene-geometry';
import type { ErModel } from '../../../../core/er-model.types';
import type { GlRecord } from '../../../../core/graph-cloud/fake-webgl2.fixture';
import { VIEW_H, VIEW_W, frameOf, stubSceneSize } from '../scene-test-harness';
import { LINE_ATTR } from './painter-shaders';
import { PICK, canvasOf, endScene, fakeClock, mountGl, pickType, pointerLeave, pointerTo, snap, tick, undo, type Gpu } from './scene-gl.harness.fixture';

const settle = async (fixture: Parameters<typeof tick>[0]): Promise<void> => { for (let i = 0; i < 3; i++) await tick(fixture, 50); };

describe('V1: the canvas is the size of the scene after a panel opens', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('the tab tells the scene its new width, the layout gives it, and the canvas is drawn at that width (and back at the old one)', async () => {
    fakeClock();
    const PANEL = 330, NARROW = VIEW_W - PANEL;
    const { fixture, el, gpu } = mountGl(true);
    await settle(fixture);
    const scene = fixture.componentInstance;
    expect(canvasOf(el)!.width, 'premise: the canvas is the scene\'s width').toBe(VIEW_W);
    undo.push(stubSceneSize(NARROW, VIEW_H));
    scene.expectWidthChange(-PANEL);
    scene.measure();
    await settle(fixture);
    expect(canvasOf(el)!.width, 'the canvas kept the width it had before the panel opened').toBe(NARROW);
    expect(gpu.records.get(canvasOf(el)!)!.viewports.at(-1), 'the viewport is not the new canvas').toEqual([0, 0, NARROW, VIEW_H]);
    undo.push(stubSceneSize(VIEW_W, VIEW_H));
    scene.expectWidthChange(PANEL);
    scene.measure();
    await settle(fixture);
    expect(canvasOf(el)!.width, 'the canvas kept the narrow width after the panel closed').toBe(VIEW_W);
  });
});

/** One drawn line piece as the painter uploaded it: its ends on the scene, CSS px, and its band (the width plus the casing's pad). */
interface Piece { ax: number; ay: number; bx: number; by: number; band: number; casing: boolean }
const F32_PER_LINE = 12;

/** The line pieces of the painter's last frame, in the order it drew them (the resting batch, then the lit one). */
function drawnPieces(gpu: Gpu, canvas: HTMLCanvasElement): Piece[] {
  const rec: GlRecord = gpu.records.get(canvas)!;
  const programs = rec.made.get('Program')!, lineProgram = programs[1], quadProgram = programs[0];
  const lastQuad = rec.draws.map((d) => d.program).lastIndexOf(quadProgram!);
  const out: Piece[] = [];
  for (const d of rec.draws.slice(lastQuad + 1)) {
    if (d.program !== lineProgram) continue;
    const data = rec.contents.get(rec.attributes.get(d.vao)!.get(LINE_ATTR.a)!)!;
    for (let i = 0; i < d.instances; i++) {
      const o = i * F32_PER_LINE, width = data[o + 10]!, pad = data[o + 11]!;
      out.push({ ax: data[o]!, ay: data[o + 1]!, bx: data[o + 3]!, by: data[o + 4]!, band: Math.max(width + pad, 1), casing: pad > 0 });
    }
  }
  return out;
}

/** The distance from (x, y) to the segment a-b. */
function distanceTo(p: Piece, x: number, y: number): number {
  const dx = p.bx - p.ax, dy = p.by - p.ay, len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - p.ax) * dx + (y - p.ay) * dy) / len2)) : 0;
  return Math.hypot(p.ax + t * dx - x, p.ay + t * dy - y);
}

describe('V2: where lines cross, the pick answers the line drawn on top', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('at every crossing of two resting lines clear of the boxes, the line the pointer hovers is the last one the painter drew there', async () => {
    fakeClock();
    const { fixture, el, gpu } = mountGl(true);
    const wrong: string[] = [];
    let judged = 0;
    // the opening view and two more, so the lines cross in different places and at different depths
    for (const cam of [null, { turn: 0, tilt: 0, zoom: 0.8, px: 0, py: 0, fly: 0, fx: 0, fy: 0 }, { turn: 35, tilt: -15, zoom: 0.8, px: 0, py: 0, fly: 0, fx: 0, fy: 0 }, { turn: -50, tilt: 20, zoom: 0.7, px: 0, py: 0, fly: 0, fx: 0, fy: 0 }]) {
      (fixture.componentInstance as unknown as { userCam: WritableSignal<Camera | null> }).userCam.set(cam);
      await settle(fixture);
      const f = frameOf(fixture), seg = f.segments, canvas = canvasOf(el)!;
      // the crossings of the frame's segments, each snapped to the centre of its pixel, and kept where no box face is
      const faces = f.boxes, rects = Array.from({ length: faces.count }, (_, b) => {
        const c = faces.front, o = b * 12, xs = [c[o]!, c[o + 3]!, c[o + 6]!, c[o + 9]!], ys = [c[o + 1]!, c[o + 4]!, c[o + 7]!, c[o + 10]!];
        return { x0: Math.min(...xs) - 12, x1: Math.max(...xs) + 12, y0: Math.min(...ys) - 12, y1: Math.max(...ys) + 12 };
      });
      const points: { x: number; y: number }[] = [];
      for (let i = 0; i < seg.count; i++) {
        for (let j = i + 1; j < seg.count; j++) {
          if (seg.owner[i] === seg.owner[j]) continue;
          const e = seg.ends, p = i * 6, q = j * 6;
          const rx = e[p + 3]! - e[p]!, ry = e[p + 4]! - e[p + 1]!, sx = e[q + 3]! - e[q]!, sy = e[q + 4]! - e[q + 1]!, den = rx * sy - ry * sx;
          if (Math.abs(den) < 1e-6) continue;
          const t = ((e[q]! - e[p]!) * sy - (e[q + 1]! - e[p + 1]!) * sx) / den, u = ((e[q]! - e[p]!) * ry - (e[q + 1]! - e[p + 1]!) * rx) / den;
          if (t < 0.05 || t > 0.95 || u < 0.05 || u > 0.95) continue;
          const x = Math.floor(e[p]! + t * rx) + 0.5, y = Math.floor(e[p + 1]! + t * ry) + 0.5;
          if (rects.some((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1)) continue;
          if (x < 1 || y < 1 || x > VIEW_W - 1 || y > VIEW_H - 1) continue;
          if (!points.some((o) => Math.hypot(o.x - x, o.y - y) < 6)) points.push({ x, y });
        }
      }
      // the painter's own order, read from what it drew: the last piece of a line whose band holds the point, by its ends in the frame
      const pieces = drawnPieces(gpu, canvas).filter((p) => !p.casing);
      const keyOf = (p: Piece): string | undefined => {
        for (let i = 0; i < seg.count; i++) {
          const e = seg.ends, o = i * 6;
          if (e[o] === p.ax && e[o + 1] === p.ay && e[o + 3] === p.bx && e[o + 4] === p.by) return f.lineKeys[seg.owner[i]!];
        }
        return undefined;
      };
      // a point on the faint edge of a line's band (where the pick reaches half a pixel further than the line has colour) is not judged
      const topAt = (x: number, y: number): string | undefined => {
        if (pieces.some((p) => { const d = distanceTo(p, x, y); return d >= p.band / 2 - 0.1 && d < p.band / 2 + 0.6; })) return undefined;
        for (let k = pieces.length - 1; k >= 0; k--) if (distanceTo(pieces[k]!, x, y) < pieces[k]!.band / 2) return keyOf(pieces[k]!);
        return undefined;
      };
      const wanted = points.map((p) => ({ ...p, key: topAt(p.x, p.y) })).filter((p) => p.key !== undefined);
      for (const p of wanted) {
        pointerTo(el, p.x, p.y);
        await settle(fixture);
        const hovered = snap(fixture)!.lines.filter((l) => l.hover).map((l) => l.key);
        if (hovered.length !== 1 || hovered[0] !== p.key) wrong.push(`${JSON.stringify(cam)} (${p.x}, ${p.y}) drawn on top: ${p.key}, hovered: ${hovered.join(' ') || 'none'}`);
        judged++;
        pointerLeave(el);
        await settle(fixture);
      }
    }
    expect(judged, 'premise: the painter drew a line at fewer than four crossings clear of the boxes').toBeGreaterThan(3);
    expect(wrong, 'the pick answered a line the painter draws under another').toEqual([]);
  });
});

/** A 3-type model: Gamma joined to itself and to the two others (Alpha to Beta as well). */
function threeTypes(): ErModel {
  const type = (name: string, count: number) => ({ type: name, count, declared: true, properties: [{ name: 'id', type: 'string' as const, required: true }], linkedFrom: { facts: 0, chrono: 0, files: 0 } });
  return {
    spaceId: 'three', entityTypes: [type('Alpha', 3), type('Beta', 2), type('Gamma', 1)],
    relationships: [{ from: 'Alpha', to: 'Beta', label: 'joins', count: 1 }, { from: 'Gamma', to: 'Alpha', label: 'joins', count: 1 }, { from: 'Gamma', to: 'Beta', label: 'joins', count: 1 }, { from: 'Gamma', to: 'Gamma', label: 'joins', count: 1 }],
    danglingEdges: 0, truncated: null, totals: { entities: 0, edges: 0 },
  };
}
/** What a drawn box must at least be: a box a reader sees, well over what the scene draws and picks from. */
const DRAWN_AT_LEAST = 0.05;

describe('V3: the picked box is drawn at the focus plane', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  for (const reduced of [true, false]) {
    it(`a 3-type model with a self-join: every box, the picked one first, is drawn and visible once the pick settles (${reduced ? 'reduced' : 'full'} motion)`, async () => {
      fakeClock();
      const { fixture } = mountGl(reduced, threeTypes());
      await settle(fixture);
      pickType(fixture, 'Gamma');
      await tick(fixture, 4000);
      const boxes = snap(fixture)!.boxes;
      const gamma = boxes.find((b) => b.id === 'Gamma')!;
      expect(gamma.sel, 'premise: Gamma is the picked box').toBe(true);
      expect(gamma.opacity, 'the picked box is drawn at nothing').toBeGreaterThanOrEqual(DRAWN_AT_LEAST);
      expect(gamma.visible, 'the picked box is not visible').toBe(true);
      expect(boxes.filter((b) => !(b.opacity >= DRAWN_AT_LEAST)).map((b) => `${b.id} ${b.opacity}`), 'a box is drawn at nothing').toEqual([]);
    });
  }

  it('on the y-flows model, the picked box and the boxes it joins are drawn above the floor', async () => {
    fakeClock();
    const { fixture } = mountGl(true);
    await settle(fixture);
    pickType(fixture, PICK);
    await tick(fixture, 4000);
    expect(snap(fixture)!.boxes.filter((b) => !(b.opacity >= DRAWN_AT_LEAST)).map((b) => `${b.id} ${b.opacity}`)).toEqual([]);
  });
});
