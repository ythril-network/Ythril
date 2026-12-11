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
import { KIND_TOKEN } from '../../../core/graph-cloud/kind-palette';
import { RECORD_KINDS, kindWordKey, type RecordKind } from '../../../core/graph-cloud/record-kinds';
import { tokenNameOf } from '../../../shared/view-bar/view-bar.styles';
import type { KindKey, SceneModel, SceneNode } from './er-scene-model';

/** The kind of record each kind box stands for. */
const KIND_OF_BOX: Readonly<Record<KindKey, RecordKind>> = { facts: 'fact', chrono: 'chrono', files: 'file' };

/** The kind of record a kind box stands for. */
export const recordKindOfBox = (key: KindKey): RecordKind => KIND_OF_BOX[key];

/**
 * A box's name as a reader sees it: a type by its name as stored (never translated: a type may be named like a key), a kind box by its word in
 * the reader's language. `say` is the page's translator (`pageTranslator()`), which reads the language's revision itself, so a name drawn from
 * a `computed()` or a template follows a language switch whichever surface asks. The one naming the 3D scene, the phone view and the tab's
 * search share, so the three never name one box differently.
 */
export function boxLabelOf(node: Pick<SceneNode, 'id' | 'kindKey'>, say: (key: string) => string): string {
  return node.kindKey ? say(kindWordKey(recordKindOfBox(node.kindKey))) : node.id;
}

/** The i18n key of a kind's switch: the entity kind is worded "Types" here (design 8.2), every other kind by its own word. */
export function switchWordKey(kind: RecordKind): string {
  return kind === 'entity' ? 'brain.dataModel.category.types' : kindWordKey(kind);
}

/**
 * The name of the colour token a kind's switch is drawn in (design 8.2): a kind's own token of the palette (`kind-facts`), and the accent for
 * the entity kind, which the palette gives no token.
 */
export function switchColourOf(kind: RecordKind): string {
  return tokenNameOf(KIND_TOKEN[RECORD_KINDS.indexOf(kind)] ?? null) ?? 'accent';
}

/** The kind of record a scene node stands for. */
export function recordKindOf(node: SceneNode): RecordKind {
  return node.kind === 'kind' && node.kindKey ? KIND_OF_BOX[node.kindKey] : 'entity';
}

/** The scene model without the nodes of the hidden kinds, the pairs touching them and their shelf entries. */
export function shownScene(scene: SceneModel, hidden: ReadonlySet<RecordKind>): SceneModel {
  if (!hidden.size) return scene;
  const gone = new Set(scene.nodes.filter((n) => hidden.has(recordKindOf(n))).map((n) => n.id));
  return {
    nodes: scene.nodes.filter((n) => !gone.has(n.id)),
    pairs: scene.pairs.filter((p) => !gone.has(p.a) && !gone.has(p.b)),
    shelf: scene.shelf.filter((id) => !gone.has(id)),
  };
}
