/**
 * The category switches filter the scene model (bundle-431, Q-1056; design 0, 8.2).
 *
 * Each case is one rule over the whole model:
 * - every node is of one kind of record: a type and an endpoint are `entity`, a kind box its own kind;
 * - hiding a kind drops its boxes, every pair that touches one and its shelf entries, and keeps every other node and pair as the same object;
 * - the scene model given and the homes placed from it are untouched, so no remaining box moves;
 * - the design's experiment (section 0): Chrono linked to Phase and Gate, then hidden: the Chrono box is not drawn, not framed and not a
 *   neighbour of a selected Phase, and every other box is drawn where it was.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CLIENT_ROOT, trackedAppSources } from '../../../testing/tracked-sources';
import { RECORD_KINDS, kindWordKey, type RecordKind } from '../../../core/graph-cloud/record-kinds';
import { boxLabelOf, recordKindOf, recordKindOfBox, shownScene } from './categories';
import { LONELY_TYPE, yflowsErModel } from './er-model.fixture';
import { kindId, sceneModelOf, type SceneModel } from './er-scene-model';
import { cloudOf, drawScene, openingView, placeScene } from './scene-geometry';
import { focusOf } from './selection';
import { VIEW } from './scene-test-harness';

/** The type that is no entity type of the model: a relationship's end (D-80), drawn as an endpoint box. */
const ENDPOINT = 'Elsewhere';
/** How many records of Chrono link to each type in the experiment's model (the fixture's Chrono links to none). */
const CHRONO_LINKS: Readonly<Record<string, number>> = { Phase: 2, Gate: 1 };

/** The y-flows model with an endpoint and with Chrono linked, so every kind has a drawn box and the entity kind an endpoint. */
function fullScene(): SceneModel {
  const model = yflowsErModel([{ from: 'Phase', to: ENDPOINT, label: 'points', count: 1 }]);
  for (const t of model.entityTypes) t.linkedFrom.chrono = CHRONO_LINKS[t.type] ?? 0;
  return sceneModelOf(model);
}

const KIND_OF_BOX: Readonly<Record<string, RecordKind>> = { facts: 'fact', chrono: 'chrono', files: 'file' };

describe('recordKindOf', () => {
  it('names a type and an endpoint entity, and a kind box its own kind, for every node of the model', () => {
    const scene = fullScene();
    expect(scene.nodes.some((n) => n.kind === 'endpoint'), 'the model holds an endpoint').toBe(true);
    for (const n of scene.nodes) {
      const want = n.kind === 'kind' ? KIND_OF_BOX[n.kindKey!] : 'entity';
      expect(recordKindOf(n), n.id).toBe(want);
    }
  });
});

describe('boxLabelOf', () => {
  it('names a type by its name as stored and never asks the translator, and a kind box by its word, for every node of the model', () => {
    const scene = fullScene(), asked: string[] = [];
    const say = (key: string): string => { asked.push(key); return `<${key}>`; };
    expect(scene.nodes.some((n) => n.kind === 'kind'), 'the model holds a kind box').toBe(true);
    for (const n of scene.nodes) {
      asked.length = 0;
      if (n.kindKey) {
        const key = kindWordKey(recordKindOfBox(n.kindKey));
        expect(boxLabelOf(n, say), n.id).toBe(`<${key}>`);
        expect(asked, n.id).toEqual([key]);
      } else {
        expect(boxLabelOf(n, say), n.id).toBe(n.id);
        expect(asked, `${n.id}: a type's name was sent to the translator`).toEqual([]);
      }
    }
  });

  it('is the one place that names a box: no other client source returns a type\'s id when a node has no kind key and a kind word otherwise', () => {
    const own = 'src/app/pages/brain/data-model/categories.ts';
    // the shape of the three copies it replaced: `if (!node.kindKey) return node.id;`, `if (!kind) return id;`
    const copy = /if\s*\(\s*!\s*(?:\w+\.)?kind(?:Key)?\s*\)\s*return\s+(?:\w+\.)?id\b/;
    const copies = trackedAppSources().filter((p) => p !== own && copy.test(readFileSync(resolve(CLIENT_ROOT, p), 'utf8')));
    expect(copies, 'a box is named by boxLabelOf; a copy of its lines drifts from the others').toEqual([]);
  });
});

describe('shownScene', () => {
  it('drops every node of a hidden kind, every pair touching one and their shelf entries, for each kind and for every pair of kinds', () => {
    const scene = fullScene();
    const sets: RecordKind[][] = [...RECORD_KINDS.map((k) => [k]), ...RECORD_KINDS.flatMap((a, i) => RECORD_KINDS.slice(i + 1).map((b) => [a, b]))];
    for (const set of sets) {
      const hidden = new Set<RecordKind>(set), shown = shownScene(scene, hidden), name = set.join('+');
      const gone = new Set(scene.nodes.filter((n) => hidden.has(recordKindOf(n))).map((n) => n.id));
      expect(gone.size, `${name}: the model holds a node of the hidden kinds`).toBeGreaterThan(0);
      expect(shown.nodes.map((n) => n.id), `${name}: nodes`).toEqual(scene.nodes.filter((n) => !gone.has(n.id)).map((n) => n.id));
      expect(shown.pairs.map((p) => p.key), `${name}: pairs`).toEqual(scene.pairs.filter((p) => !gone.has(p.a) && !gone.has(p.b)).map((p) => p.key));
      expect(shown.shelf, `${name}: shelf`).toEqual(scene.shelf.filter((id) => !gone.has(id)));
    }
  });

  it('an endpoint goes with the types: hiding entity leaves only kind boxes and no pair', () => {
    const shown = shownScene(fullScene(), new Set<RecordKind>(['entity']));
    expect(shown.nodes.map((n) => n.id).sort()).toEqual(['facts', 'chrono', 'files'].map((k) => kindId(k as 'facts')).sort());
    expect(shown.pairs).toEqual([]);
    expect(shown.shelf, 'the lonely type leaves the shelf with its kind').not.toContain(LONELY_TYPE);
  });

  it('keeps every remaining node and pair as the same object, and leaves the model given as it was', () => {
    const scene = fullScene(), before = JSON.stringify(scene);
    for (const kind of RECORD_KINDS) {
      const shown = shownScene(scene, new Set<RecordKind>([kind]));
      for (const n of shown.nodes) expect(n, `${kind}: node ${n.id}`).toBe(scene.nodes.find((m) => m.id === n.id));
      for (const p of shown.pairs) expect(p, `${kind}: pair ${p.key}`).toBe(scene.pairs.find((q) => q.key === p.key));
    }
    expect(JSON.stringify(scene), 'the model given was changed').toBe(before);
  });

  it('with nothing hidden shows the whole model', () => {
    const scene = fullScene(), shown = shownScene(scene, new Set());
    expect(shown.nodes).toEqual(scene.nodes);
    expect(shown.pairs).toEqual(scene.pairs);
    expect(shown.shelf).toEqual(scene.shelf);
  });
});

describe('the experiment of design section 0: Chrono switched off', () => {
  const CHRONO = kindId('chrono'), PICK = 'Phase';

  it('the Chrono box is not drawn, not framed and not a neighbour of a selected type it links to, and every other box is drawn where it was', () => {
    const scene = fullScene(), home = placeScene(scene), cam = openingView(scene, home, VIEW);
    // the premise: with Chrono on, its box is drawn and is a neighbour of the type it links to
    expect(cloudOf(scene).map((n) => n.id)).toContain(CHRONO);
    expect(focusOf(scene, home, { kind: 'type', id: PICK }, VIEW).near.has(CHRONO), 'premise: Chrono is a neighbour of Phase').toBe(true);

    const shown = shownScene(scene, new Set<RecordKind>(['chrono']));
    expect(cloudOf(shown).map((n) => n.id), 'Zoom to fit frames the Chrono box').not.toContain(CHRONO);
    expect(focusOf(shown, home, { kind: 'type', id: PICK }, VIEW).near.has(CHRONO), 'Chrono is still a neighbour of Phase').toBe(false);

    const all = drawScene(scene, home, cam, VIEW), part = drawScene(shown, home, cam, VIEW);
    expect(part.boxes.map((b) => b.node.id), 'the Chrono box is drawn').not.toContain(CHRONO);
    expect(part.lines.filter((l) => l.a === CHRONO || l.b === CHRONO), 'a Chrono line is drawn').toEqual([]);
    const was = new Map(all.boxes.map((b) => [b.node.id, b]));
    expect(part.boxes.length).toBe(all.boxes.length - 1);
    for (const b of part.boxes) {
      const w = was.get(b.node.id)!;
      expect([b.sx, b.sy, b.z], `${b.node.id} moved`).toEqual([w.sx, w.sy, w.z]);
      expect(b.node, `${b.node.id} is another object`).toBe(w.node);
    }
  });
});
