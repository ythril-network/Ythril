/**
 * The Data model scene's categories (bundle-431, Q-1056; design 0, 8.2): every box belongs to one kind of record, and a switched-off kind is
 * filtered out of the scene model before anything reads it.
 *
 * ## What it answers
 *
 * `recordKindOf(node)`: the kind of record a box stands for. A type, and an endpoint that is no type of the model, is an `entity`; a kind box is
 * its own kind (`facts`, `chrono`, `files` to `fact`, `chrono`, `file`).
 *
 * `shownScene(scene, hidden)`: the scene model with every node of a hidden kind dropped, with every pair that touches one and its shelf entry.
 * Every node and pair that stays is the same object as in `scene`, and `scene` itself is left as it was, so the boxes' homes (placed once from the
 * whole model) do not move when a kind is switched off.
 *
 * ## What it prevents
 *
 * An item of a switched-off category drawn, framed by Zoom to fit, found by the search, listed, or brought forward as a selection's neighbour:
 * every reader of the scene reads the model this returns, so none of them can forget the switches.
 */
import type { RecordKind } from '../../../core/graph-cloud/record-kinds';
import type { SceneModel, SceneNode } from './er-scene-model';

/** The kind of record a scene node stands for. */
export function recordKindOf(node: SceneNode): RecordKind {
  void node;
  throw new Error('not built: recordKindOf');
}

/** The scene model without the nodes of the hidden kinds, the pairs touching them and their shelf entries. */
export function shownScene(scene: SceneModel, hidden: ReadonlySet<RecordKind>): SceneModel {
  void scene;
  void hidden;
  throw new Error('not built: shownScene');
}
