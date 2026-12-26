/**
 * What the placement's worker answers (Q-1121): a request of a scene's drawn boxes and joins gives progress, then one `done` with the points and
 * the opening view that `placeScene` and `openingView` give on the page, or one `failed` with the reason.
 *
 * What it prevents: a large space that stands otherwise when a worker places it. Every request here goes through a real `structuredClone`, as
 * `postMessage` does. The points and the camera of a space of 160 types with kind boxes are pinned by hashes taken before the placement was cut
 * into steps, since the page's own functions run the same steps now.
 */
import { describe, expect, it } from 'vitest';
import type { ErModel } from '../../../core/er-model.types';
import { manyTypes } from './er-model-many.fixture';
import { sceneModelOf, type SceneModel } from './er-scene-model';
import { requestOf, runPlacementRequest, type PlacementMessage } from './placement-request';
import { cloudOf, openingView, placeScene } from './scene-geometry';

const VIEW = { width: 1280, height: 720 };

/** `count` types, a fixed share of them linked from facts, from chrono and from files, so the three kind boxes are placed too. */
function withKinds(count: number): ErModel {
  const m = manyTypes(count);
  return { ...m, entityTypes: m.entityTypes.map((t, i) => ({ ...t, linkedFrom: { facts: i % 4 === 0 ? 2 : 0, chrono: i % 7 === 0 ? 1 : 0, files: i % 5 === 0 ? 3 : 0 } })) };
}

function answersOf(scene: SceneModel): PlacementMessage[] {
  const out: PlacementMessage[] = [];
  runPlacementRequest(structuredClone(requestOf(scene, VIEW)), (m) => out.push(structuredClone(m)));
  return out;
}
/** The points by box id, as the host hands them on: x, y and z of each box, in the order of the request's boxes. */
function placedOf(scene: SceneModel, m: PlacementMessage): [string, number[]][] {
  if (m.kind !== 'done') throw new Error(`the last answer is ${JSON.stringify(m)}`);
  return cloudOf(scene).map((n, i) => [n.id, [0, 1, 2].map((axis) => m.points[3 * i + axis]!)]);
}
/** FNV-1a over the JSON: every digit counts. */
function hashOf(value: unknown): string {
  const text = JSON.stringify(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
}

describe('the placement a worker runs', () => {
  it('answers the points and the opening view of the page, to the bit, for 160 types with their kind boxes', () => {
    const scene = sceneModelOf(withKinds(160)), answers = answersOf(scene), last = answers.at(-1)!;
    const placed = placedOf(scene, last);
    expect(hashOf(placed), 'the points moved').toBe('7003f711');
    expect(last.kind === 'done' && hashOf(last.open), 'the opening view moved').toBe('efbd1816');
    expect(placed).toEqual([...placeScene(scene)]);
  });

  it('answers once, last, and says before it a share that never falls and stays between 0 and 1', () => {
    const answers = answersOf(sceneModelOf(withKinds(160)));
    expect(answers.filter((m) => m.kind === 'done' || m.kind === 'failed')).toHaveLength(1);
    expect(answers.at(-1)!.kind).toBe('done');
    const shares = answers.flatMap((m) => (m.kind === 'progress' ? [m.share] : []));
    expect(shares.filter((s, i) => !(s >= 0 && s <= 1) || (i > 0 && s < shares[i - 1]!))).toEqual([]);
  });

  it('leaves the boxes of the shelf out, so they do not move the others', () => {
    // two types that nothing joins or links stand on the shelf, not in the cloud
    const base = manyTypes(20), lone = [1, 2].map((i) => ({ ...base.entityTypes[0]!, type: `Lone-${i}`, count: 0 }));
    const scene = sceneModelOf({ ...base, entityTypes: [...base.entityTypes, ...lone] });
    expect(scene.shelf.length, 'premise: the shelf holds a box').toBeGreaterThan(0);
    const home = placeScene(scene), open = openingView(scene, home, VIEW), last = answersOf(scene).at(-1)!;
    expect(placedOf(scene, last)).toEqual([...home]);
    expect(last.kind === 'done' && last.open).toEqual(open);
  });

  it('keeps a type joined to itself out of the joins', () => {
    const base = manyTypes(20), scene = sceneModelOf({ ...base, relationships: [...base.relationships, { from: 'Type-3', to: 'Type-3', label: 'knows', count: 4 }] });
    expect(scene.pairs.some((p) => p.self), 'premise: a self-join is in the model').toBe(true);
    expect(placedOf(scene, answersOf(scene).at(-1)!)).toEqual([...placeScene(scene)]);
  });

  it('answers one failed with the reason for a request it cannot place', () => {
    const scene = sceneModelOf(manyTypes(20)), bad: SceneModel = { ...scene, nodes: scene.nodes.map((n, i) => (i === 4 ? { ...n, height: Number.NaN } : n)) };
    const answers = answersOf(bad).filter((m) => m.kind !== 'progress');
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ kind: 'failed', message: expect.stringContaining('height') });
  });
});
