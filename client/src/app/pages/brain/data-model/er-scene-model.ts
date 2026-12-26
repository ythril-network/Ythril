/**
 * What the Data model tab's 3D scene draws, from a space's ErModel (D-96): a box per entity type, a dashed box per kind of record that links to
 * a type (Memories, Chrono, Files), one pair per two joined boxes with its count, and the shelf of what has nothing to draw.
 *
 * ## What it answers
 *
 * `sceneModelOf(model)`: the nodes (types, kinds, and placeholder endpoints), the pairs (each unordered pair of types once, counting its
 * relationships; each kind with each type its records link to, counting those links; a type joined to itself is one self pair), and the shelf
 * (a type with no records and no join, and a kind no record of which links anywhere).
 *
 * ## What it prevents
 *
 * A relationship silently lost from the picture. An endpoint that is no entity type of the model (D-80: an edge label may admit another
 * relationship as its from end) is kept as a node of kind `endpoint`, joined like any type; how it looks is the owner's call with D-80, so it is
 * drawn as a plain placeholder box.
 */
import type { ErModel, ErProperty } from '../../../core/er-model.types';
import { MAX_ROWS, boxHeightOf as heightOf } from './look-defaults';

export type KindKey = 'facts' | 'chrono' | 'files';
export type SceneNodeKind = 'type' | 'kind' | 'endpoint';

/** The kinds of record that link to entity types, in the order their boxes are placed. */
export const KIND_KEYS: readonly KindKey[] = ['facts', 'chrono', 'files'];
/**
 * A kind box's id: led by a NUL, which a type name cannot hold (a type name is a key of the space's schema maps, and the store takes no NUL in a
 * key), so no type or endpoint of the model can be named like a kind box and share its id with it, as a type named `kind:facts` once did.
 */
export const kindId = (k: KindKey): string => `\u0000kind:${k}`;
/** The kind a box id stands for, or null for the box of a type or an endpoint. */
export const kindOfId = (id: string): KindKey | null => KIND_KEYS.find((k) => kindId(k) === id) ?? null;

export interface SceneNode {
  readonly id: string;
  readonly kind: SceneNodeKind;
  readonly kindKey?: KindKey;
  /** Records of the type, or for a kind the records that link to a type. */
  readonly count: number;
  readonly declared: boolean;
  /** The properties drawn as rows (at most `MAX_ROWS`), and how many more there are. */
  readonly props: readonly ErProperty[];
  readonly more: number;
  /** The card's height, px: its head, one row per drawn property or note, its padding. */
  readonly height: number;
}

export interface ScenePair {
  /** The two ids in name order, joined by `|`: one key per unordered pair. */
  readonly key: string;
  readonly a: string;
  readonly b: string;
  /** Relationships between two types, or records of a kind that link to the type. */
  readonly count: number;
  readonly self: boolean;
  readonly link?: KindKey;
}

export interface SceneModel {
  readonly nodes: readonly SceneNode[];
  readonly pairs: readonly ScenePair[];
  /** Ids of the nodes not drawn in the cloud. */
  readonly shelf: readonly string[];
}

export const pairKeyOf = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** The scene of each model already read, for as long as the model is held. */
const made = new WeakMap<ErModel, SceneModel>();

/**
 * The scene of `model`, made once per model object, so the tab, its panels and the scene share one.
 *
 * What it prevents (Q-1121): a large model's scene made anew by each of its readers, 150 ms and more on 2,000 types; and places found for one of them
 * that cannot be told to be the other's.
 */
export function sceneModelOf(model: ErModel): SceneModel {
  let scene = made.get(model);
  if (!scene) made.set(model, (scene = makeSceneModel(model)));
  return scene;
}

function makeSceneModel(model: ErModel): SceneModel {
  const nodes: SceneNode[] = model.entityTypes.map((t) => {
    const shown = t.declared ? t.properties.slice(0, MAX_ROWS) : [];
    const more = t.declared ? Math.max(0, t.properties.length - MAX_ROWS) : 0;
    return { id: t.type, kind: 'type', count: t.count, declared: t.declared, props: shown, more, height: heightOf(shown.length + (more ? 1 : 0)) };
  });
  const known = new Set(nodes.map((n) => n.id));
  const pairs = new Map<string, { a: string; b: string; count: number; link?: KindKey }>();
  for (const r of model.relationships) {
    for (const end of [r.from, r.to]) {
      if (known.has(end)) continue;
      known.add(end);
      nodes.push({ id: end, kind: 'endpoint', count: 0, declared: false, props: [], more: 0, height: heightOf(1) });
    }
    const key = pairKeyOf(r.from, r.to), [a, b] = r.from < r.to ? [r.from, r.to] : [r.to, r.from];
    const p = pairs.get(key);
    if (p) p.count++; else pairs.set(key, { a, b, count: 1 });
  }
  const joined = new Set([...pairs.values()].flatMap((p) => [p.a, p.b]));
  const shelf = model.entityTypes.filter((t) => t.count === 0 && !joined.has(t.type)).map((t) => t.type);
  for (const k of KIND_KEYS) {
    const id = kindId(k), linked = model.entityTypes.filter((t) => t.linkedFrom[k] > 0);
    nodes.push({ id, kind: 'kind', kindKey: k, count: linked.reduce((s, t) => s + t.linkedFrom[k], 0), declared: true, props: [], more: 0, height: heightOf(1) });
    if (!linked.length) shelf.push(id);
    for (const t of linked) pairs.set(pairKeyOf(id, t.type), { a: id < t.type ? id : t.type, b: id < t.type ? t.type : id, count: t.linkedFrom[k], link: k });
  }
  return {
    nodes,
    pairs: [...pairs.entries()].map(([key, p]) => ({ key, a: p.a, b: p.b, count: p.count, self: p.a === p.b, link: p.link })),
    shelf,
  };
}
