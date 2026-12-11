/**
 * The one-sided plane of the Data model tab's phone view (Q-1060): the selected box in the left column, its neighbours in one column to its right,
 * top to bottom in the order given, the column centred on the selected box. The lines on it are routed by the desktop's router
 * (`routeFocusPlane`), which reads only the plane's selected box and its boxes.
 *
 * ## What it answers
 *
 * `columnPlane`: each box's centre and size, relative to the selected box's centre (x right, y down), in the shape `routeFocusPlane` takes.
 * `drawingBounds`: the rectangle that holds every box and every point of every route, with a margin, which the phone draws as its viewBox.
 *
 * ## What it prevents
 *
 * A phone drawing too wide to read. The mirrored focus plane (`focusPlane`), drawn flat at a phone's width, put card text at 4.5 px (probe
 * b432/phone-plane.ts); one column of neighbours keeps the widest y-flows drawing at 376 px, about 11 px text on a 374 px phone
 * (column-plane.spec.ts). And a drawing that cuts a line: the bounds are taken from the routes as well as the boxes.
 */
import type { PlaneBox } from './focus-plane';
import type { RoutePoint } from './orthogonal-router';

/**
 * The phone's card and spacing, px (vet fold B1): a card shows the name and the record count only, so every card is one height, and the boxes the
 * router routes around are the boxes drawn.
 */
export const COLUMN_LOOK = { cardWidth: 144, cardHeight: 44, gap: 64, rowGap: 16 } as const;

export interface ColumnPlaneInput {
  /** The box the plane is about: a type, a kind box, or a selected line's `a` end. */
  readonly selected: string;
  /** Its neighbours, in the order they stand from the top. */
  readonly neighbours: readonly string[];
  /** Each box's height, px. */
  readonly heights: ReadonlyMap<string, number>;
  readonly cardWidth: number;
  /** The gap between the selected box and the column, px. */
  readonly gap: number;
  /** The gap between two boxes of the column, px. */
  readonly rowGap: number;
}

/** The plane as `routeFocusPlane` reads it. */
export interface ColumnPlane { readonly plane: { readonly selected: PlaneBox; readonly boxes: readonly PlaneBox[] } }

const HALF = 0.5;

/** The one-sided plane. Pure: the same input gives the same plane. Throws when a box has no height. */
export function columnPlane(input: ColumnPlaneInput): ColumnPlane {
  const heightOf = (n: string): number => {
    const h = input.heights.get(n);
    if (h === undefined) throw new Error(`columnPlane: no card height for ${n}`);
    return h;
  };
  const w = input.cardWidth, x = w + input.gap;
  const hs = input.neighbours.map(heightOf);
  const total = hs.reduce((s, h) => s + h, 0) + input.rowGap * Math.max(0, hs.length - 1);
  let top = -total * HALF;
  const boxes = input.neighbours.map((name, i) => {
    const h = hs[i]!, box: PlaneBox = { name, x, y: top + h * HALF, w, h };
    top += h + input.rowGap;
    return box;
  });
  return { plane: { selected: { name: input.selected, x: 0, y: 0, w, h: heightOf(input.selected) }, boxes } };
}

/** A rectangle in plane coordinates: its top left corner and its size. */
export interface DrawingRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** The rectangle holding every box of the plane and every point of `paths`, `pad` px wider on each side. */
export function drawingBounds(plane: ColumnPlane, paths: Iterable<readonly RoutePoint[]>, pad: number): DrawingRect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of [plane.plane.selected, ...plane.plane.boxes]) {
    x0 = Math.min(x0, b.x - b.w * HALF); x1 = Math.max(x1, b.x + b.w * HALF);
    y0 = Math.min(y0, b.y - b.h * HALF); y1 = Math.max(y1, b.y + b.h * HALF);
  }
  for (const P of paths) for (const p of P) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  return { x: x0 - pad, y: y0 - pad, width: x1 - x0 + 2 * pad, height: y1 - y0 + 2 * pad };
}
