/**
 * Which dots of the cloud carry a name label, and where (Q-1075): mockup C's rule, pure, so the tab writes the labels it is given and a spec
 * reads the choice without a browser.
 *
 * A label is due for the dot under the pointer and for the picked one (always, in full), and then, the most connected first, for the picked
 * neighbourhood's members when there is a pick, else for the search matches when there are any, else for every dot drawn at
 * {@link LABEL_MIN_PX} or more across. Those last ones are placed only where they collide with no label already placed (a grid of cells and a
 * box test), and the whole picture carries at most {@link LABEL_CAP}.
 *
 * What it prevents:
 * - A cloud buried under its own names: the whole space opens with the names of the few biggest hubs at most (the dots drawn that wide at the
 *   first fit), and the rest come as the reader zooms, hovers, searches or picks.
 * - A label for something the reader cannot see: a dot behind the camera gets none, even under the pointer, and a faded dot (alpha under
 *   `PICK_ALPHA_MIN`) gets none by its size.
 */
import { PICK_ALPHA_MIN, PROJECTED, PROJECTED_RADIUS, PROJECTED_SX, PROJECTED_SY } from '../../core/graph-cloud/pick';

/** A dot drawn this many CSS pixels across or more is named. */
export const LABEL_MIN_PX = 14;
/** The most labels one picture carries. */
export const LABEL_CAP = 45;
/** A name past this many characters is cut short on a dot that is not hovered or picked. */
export const SHORT_NAME = 30;
/** Search matches considered for a label, the most connected first. */
const MATCH_POOL = 200;
/** The label's offset from its dot's edge, and above its centre; a character's width and the label's padding and height, estimated. */
const GAP_PX = 3;
const RISE_PX = 8;
const CHAR_PX = 6.2;
const PAD_PX = 10;
const LINE_PX = 16;
/** The collision grid: one placed label per cell. */
const CELL_W = 100;
const CELL_H = 18;
/** How far past the view's edges a label may start and still be placed. */
const EDGE_SLACK_X = 20;
const ELLIPSIS = '…';
const SX = PROJECTED_SX, SY = PROJECTED_SY, RADIUS = PROJECTED_RADIUS;
/** A dot is drawn across twice its radius. */
const DIAMETER_PER_RADIUS = 2;

export type LabelKind = 'hover' | 'pick' | 'match' | 'member' | 'near';

export interface LabelScene {
  /** `PROJECTED` numbers per record (`projectDots`): screen x, y, depth, drawn radius; NaN screen position behind the camera. */
  readonly projected: Float32Array;
  /** One per record: the alpha it is drawn at. */
  readonly alpha: Float32Array;
  readonly names: readonly string[];
  readonly degree: Int32Array;
  readonly width: number;
  readonly height: number;
  /** The record under the pointer, or -1. */
  readonly hover: number;
  /** The picked record, or -1. */
  readonly picked: number;
  readonly matches: readonly number[];
  /** The picked neighbourhood's members, or null with no pick. */
  readonly members: ArrayLike<number> | null;
}

export interface PlacedLabel {
  readonly index: number;
  /** Where the label's top left goes, CSS pixels from the view's top left. */
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly kind: LabelKind;
}

const shortName = (name: string): string => (name.length > SHORT_NAME ? `${name.slice(0, SHORT_NAME - 1)}${ELLIPSIS}` : name);

/** The labels of one picture (see the module's docblock). */
export function chooseLabels(scene: LabelScene): PlacedLabel[] {
  const { projected: p, names, degree, width, height } = scene;
  const n = names.length;
  const onScreen = (i: number): boolean => i >= 0 && i < n && Number.isFinite(p[i * PROJECTED + SX]) && Number.isFinite(p[i * PROJECTED + SY]);
  const want: Array<{ index: number; kind: LabelKind }> = [];
  if (onScreen(scene.hover)) want.push({ index: scene.hover, kind: 'hover' });
  if (onScreen(scene.picked) && scene.picked !== scene.hover) want.push({ index: scene.picked, kind: 'pick' });

  let pool: number[];
  let kind: LabelKind;
  if (scene.members) { pool = Array.from(scene.members); kind = 'member'; }
  else if (scene.matches.length > 0) { pool = scene.matches.slice(0, MATCH_POOL); kind = 'match'; }
  else {
    pool = [];
    kind = 'near';
    for (let i = 0; i < n; i++) {
      if (scene.alpha[i] >= PICK_ALPHA_MIN && p[i * PROJECTED + RADIUS] * DIAMETER_PER_RADIUS >= LABEL_MIN_PX) pool.push(i);
    }
  }
  pool.sort((a, b) => degree[b] - degree[a]);
  for (const i of pool) if (i !== scene.hover && i !== scene.picked && onScreen(i)) want.push({ index: i, kind });

  const placed: Array<[number, number, number]> = [];
  const cells = new Set<string>();
  const out: PlacedLabel[] = [];
  for (const w of want) {
    if (out.length >= LABEL_CAP) break;
    const o = w.index * PROJECTED;
    const x = p[o + SX] + p[o + RADIUS] + GAP_PX, y = p[o + SY] - RISE_PX;
    if (x > width || y < -LINE_PX || y > height || x + EDGE_SLACK_X < 0) continue;
    const forced = w.kind === 'hover' || w.kind === 'pick';
    const text = forced ? names[w.index] : shortName(names[w.index]);
    const boxW = text.length * CHAR_PX + PAD_PX;
    if (!forced) {
      const cell = `${Math.floor(x / CELL_W)},${Math.floor(y / CELL_H)}`;
      if (cells.has(cell)) continue;
      if (placed.some(([px, py, pw]) => x < px + pw && x + boxW > px && y < py + LINE_PX && y + LINE_PX > py)) continue;
      cells.add(cell);
    }
    placed.push([x, y, boxW]);
    out.push({ index: w.index, x, y, text, kind: w.kind });
  }
  return out;
}
