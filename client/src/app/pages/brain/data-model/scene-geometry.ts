/**
 * Where the Data model tab's 3D scene draws each box and each line before any camera move or selection (D-96, row C2): the placement, the
 * opening view and the projection of the green-lit mockup.
 *
 * ## What it answers
 *
 * `placeScene`: a point in the volume for every node drawn in the cloud, in three steps: the shipped layout engine's `placeTypes3d` (kind boxes and
 * placeholder endpoints placed with the types, times the look's spread), then the kind boxes around the types, then `unstackInView` (Q-1120), which moves
 * apart the boxes that cover each other in the opening's view at the zoom a reader zooms to. `openingView`: of the candidate turns and tilts, the one whose framing makes the
 * boxes cover each other least, framed to fit the viewport with the fit margin. `drawScene`: for that camera, each box's screen centre, depth,
 * perspective scale, text-floor scale, drawn size, opacity and face colours, and each line cut where it leaves its two drawn boxes, with its
 * count at its middle.
 *
 * `placeSceneSteps` and `openingViewSteps` (Q-1121) are the same work in short steps, for a worker that says how far it is and for a page that takes
 * turns between them; `placeScene` and `openingView` run those steps to their end.
 *
 * ## What it prevents
 *
 * A picture the tests cannot see: the browser does the 3D drawing from the transforms the component writes, and this module computes the same
 * projection in numbers (a point at view depth z is drawn at scale `DIST / (DIST - z)`, times the zoom), so a box's size, its fade and a line's
 * ends are asserted without a browser.
 */
import { DIM, MIN_APART_CARDS, MIN_APART_SLACK, drained, placeTypes3dSteps, rotateToScene, rotateToView } from '../../../core/diagram-layout';
import type { Colour4 } from '../../../core/graph-cloud/kind-palette';
import { BLUE, DEPTH_AT, GREEN, RED } from '../../../core/webgl2/frame-sizes';
import { HALF, clamp, cross, distance, dot, lerp3, midpoint, scaled, sub, unit, type Vec3 } from './vec3';
import {
  AWAY_ALPHA, AWAY_DARKER, BOX_W, FIT_MARGIN, FIT_PASSES, FRONT_ALPHA_BASE, FRONT_ALPHA_GLASS, GLASS_TO_ALPHA, KIND_MIN_OPACITY, LABEL_MIN_SHARE,
  LOOK, MIN_FONT, OPEN_MIN_TURN, OPEN_TILT_FROM, OPEN_TILT_STEP, OPEN_TILT_TO, OPEN_TURN_FROM, OPEN_TURN_STEP, OPEN_TURN_TO, OPEN_ZOOM_MAX,
  OPEN_ZOOM_MIN, PERSPECTIVE_BASE, TEXT_FLOOR_AIM, TEXT_FLOOR_MAX, TINT_LIGHTNESS, TINT_SATURATION, ZOOM_MAX,
} from './look-defaults';
import { KIND_KEYS, type SceneModel, type SceneNode, type ScenePair } from './er-scene-model';
import { NAME_FONT_PX } from './scene-gl/face-geometry';

/**
 * The camera: turn about the vertical axis and tilt, degrees; zoom; pan of the view centre, px; and the flight along the view's centre line (row
 * C3): the scene shifted `fly` px along the view axis and `fx`, `fy` px sideways in view space.
 */
export interface Camera {
  readonly turn: number; readonly tilt: number; readonly zoom: number; readonly px: number; readonly py: number;
  readonly fly: number; readonly fx: number; readonly fy: number;
}
/** A camera that has not flown. */
export const NOT_FLOWN = { fly: 0, fx: 0, fy: 0 } as const;
export interface Viewport { readonly width: number; readonly height: number }

/**
 * The scene's size once a panel beside it has taken `dx` px of its width (negative: the panel opens), or `size` itself where that is no size a
 * scene measures (`minSide` and up) or `size` was never measured (`unmeasured`).
 *
 * What it prevents (Q-1115, perf round 4, S1): a pick that opens the details panel builds its plane for the width before the panel, and the measure
 * after the panel opened (3.9 s later on 120 types) builds it again for the narrower scene and routes the pick a second time.
 */
export function widthAfterPanel(size: Viewport, dx: number, unmeasured: Viewport, minSide: number): Viewport {
  const width = size.width + dx;
  return size === unmeasured || dx === 0 || width < minSide ? size : { width, height: size.height };
}

/** The camera distance, px: a point at view depth z is drawn at scale `DIST / (DIST - z)`. */
export const DIST = PERSPECTIVE_BASE / LOOK.perspective;
/** A depth nearer the camera than this share of its distance is drawn as if it were there (the scale stays finite). */
const NEAR_LIMIT = 0.92;
/** A face is lit at most this much over full light. */
const LIGHT_MAX = 1.7;
/** A count label is drawn at the line's scale, between the text floor (over this font size) and this most. */
const LABEL_FONT = 11, LABEL_SCALE_MAX = 1.6;
const RAD = Math.PI / 180;
const X = 0, Y = 1, Z = 2;
/** A colour channel's top value. */
const FULL_CHANNEL = 255;

export const perspectiveScale = (z: number): number => DIST / (DIST - Math.min(z, NEAR_LIMIT * DIST));
/** How much a card is scaled up about its centre so its smallest text is not drawn under the text floor. */
const textFloorScale = (zoom: number, s: number): number => clamp((LOOK.textFloor * TEXT_FLOOR_AIM / MIN_FONT) / (zoom * s), 1, TEXT_FLOOR_MAX);

/** All that placing a scene and choosing its opening view read of it: a `SceneModel` is one, and so is what a worker makes of its request. */
export interface PlacedInput {
  readonly nodes: readonly Pick<SceneNode, 'id' | 'kind' | 'height'>[];
  readonly pairs: readonly Pick<ScenePair, 'a' | 'b' | 'self' | 'link'>[];
  readonly shelf: readonly string[];
}

/** The nodes drawn in the cloud: everything not on the shelf, which a schema of thousands of types without records fills with thousands (Q-1121). */
export const cloudOf = <N extends { readonly id: string }>(scene: { readonly nodes: readonly N[]; readonly shelf: readonly string[] }): N[] => {
  const shelf = new Set(scene.shelf);
  return scene.nodes.filter((n) => !shelf.has(n.id));
};

/** The nodes on the shelf, in its order. */
export const shelfOf = <N extends { readonly id: string }>(scene: { readonly nodes: readonly N[]; readonly shelf: readonly string[] }): N[] => {
  const byId = new Map(scene.nodes.map((n) => [n.id, n] as const));
  return scene.shelf.flatMap((id) => byId.get(id) ?? []);
};

/** The order of the hidden list and of the busiest types: by count, most first, then by name (`nameOf` reads it from an item). */
export const byCountThenName = <T extends { count: number }>(nameOf: (item: T) => string) => (a: T, b: T): number => {
  const an = nameOf(a), bn = nameOf(b);
  return b.count - a.count || (an < bn ? -1 : an > bn ? 1 : 0);
};

/**
 * The drawn boxes in reading order (bundle-431, design 9.2, 9.10): every box that is not a kind's, by its count, most first, then by its name;
 * then the drawn kind boxes in their placing order. The one order the hidden list draws and the scene's arrow keys walk, so the two never
 * disagree about which box comes next.
 */
export function listOrderOf(shown: SceneModel): SceneNode[] {
  const drawn = cloudOf(shown);
  const types = drawn.filter((n) => n.kind !== 'kind').sort(byCountThenName((n) => n.id));
  const kinds = KIND_KEYS.map((k) => drawn.find((n) => n.kind === 'kind' && n.kindKey === k)).filter((n): n is SceneNode => !!n);
  return [...types, ...kinds];
}

/** A kind box starts this share of the minimum distance out from the mean of the types it links to, away from the cloud's centre. */
const KIND_OUTWARD = 0.9;
/** A direction shorter than this is no direction, px; the kind box then leaves at a fixed angle per kind (`KIND_ANGLE_STEP * i + KIND_ANGLE_START`, a little upward). */
const KIND_MIN_DIRECTION = 40, KIND_ANGLE_STEP = 2.1, KIND_ANGLE_START = 0.6, KIND_UPWARD = -0.3;
/** Pushes apart stop after this many rounds; each push overshoots the gap a little so the next round has less to do. */
const KIND_PUSH_ROUNDS = 800, KIND_PUSH_OVERSHOOT = 1.05, KIND_PUSH_NUDGE = 0.01;
/** A kind box no type links to stands at the emptiest point of the cloud's extent, searched on a grid of this step, px. */
const KIND_GRID_STEP = 40;
const NEARLY_ZERO = 1e-6;

/**
 * Where each kind box stands, after the types, as the mockup places them: out from the mean of the types its records link to, then pushed until
 * it stands clear of every box placed before it (types, then the kinds before it), at least the engine's own minimum between two centres with the
 * slack its last push leaves (`MIN_APART_CARDS` and `MIN_APART_SLACK`). The types never move for a kind box.
 */
function placeKinds(types: ReadonlyMap<string, Vec3>, kinds: readonly { id: string; linked: readonly string[] }[]): Map<string, Vec3> {
  const apart = MIN_APART_CARDS * BOX_W * MIN_APART_SLACK, out = new Map<string, Vec3>();
  const items: Vec3[] = [...types.values()], n = Math.max(items.length, 1);
  const centre = [X, Y, Z].map((k) => items.reduce((s, p) => s + p[k]!, 0) / n) as Vec3;
  kinds.forEach((kind, i) => {
    const linked = kind.linked.map((id) => types.get(id)).filter((p): p is Vec3 => !!p);
    const mean = linked.length ? [X, Y, Z].map((k) => linked.reduce((s, p) => s + p[k]!, 0) / linked.length) as Vec3 : centre;
    let dir = [X, Y, Z].map((k) => mean[k]! - centre[k]!) as Vec3;
    if (Math.hypot(...dir) < KIND_MIN_DIRECTION) { const a = i * KIND_ANGLE_STEP + KIND_ANGLE_START; dir = [Math.cos(a), KIND_UPWARD, Math.sin(a)]; }
    const len = Math.hypot(...dir);
    dir = dir.map((v) => v / len) as Vec3;
    let q = mean.map((m, k) => m + dir[k]! * apart * KIND_OUTWARD) as Vec3;
    if (!linked.length && items.length) {
      const lo = [X, Y, Z].map((k) => Math.min(...items.map((p) => p[k]!))), hi = [X, Y, Z].map((k) => Math.max(...items.map((p) => p[k]!)));
      let best = -1;
      for (let x = lo[X]!; x <= hi[X]!; x += KIND_GRID_STEP) for (let y = lo[Y]!; y <= hi[Y]!; y += KIND_GRID_STEP) for (let z = lo[Z]!; z <= hi[Z]!; z += KIND_GRID_STEP) {
        const c: Vec3 = [x, y, z], s = Math.min(...items.map((p) => distance(c, p)));
        if (s > best + NEARLY_ZERO) { best = s; q = c; }
      }
    }
    for (let round = 0; round < KIND_PUSH_ROUNDS; round++) {
      let moved = false;
      for (const p of items) {
        const d = distance(q, p);
        if (d >= apart) continue;
        moved = true;
        const u = d > NEARLY_ZERO ? [X, Y, Z].map((k) => (q[k]! - p[k]!) / d) : dir;
        q = [X, Y, Z].map((k) => q[k]! + u[k]! * (apart - d) * KIND_PUSH_OVERSHOOT + KIND_PUSH_NUDGE * dir[k]!) as Vec3;
      }
      if (!moved) break;
    }
    out.set(kind.id, q);
    items.push(q);
  });
  return out;
}

/**
 * A point for every node of the cloud, times the spread: the types (and placeholder endpoints) by the layout engine alone, then the kind boxes
 * around them, then every box that covers another in the opening's view moved clear of it across that view (`unstackInView`). Deterministic: the
 * same model gives the same points. `placeSceneCounted` also answers what the unstack did and left (`UnstackWork`), and takes the budget of pair visits
 * the whole unstack may make (its angle search, its passes and its counting sweeps), and the types' centres where they are known already, in the order
 * the scene draws them: they are then not placed again.
 */
export const placeScene = (scene: PlacedInput): Map<string, Vec3> => placeSceneCounted(scene).points;

export const placeSceneCounted = (scene: PlacedInput, budget: number = UNSTACK_VISIT_BUDGET, types?: readonly Vec3[]): PlacedPoints => drained(placeSceneSteps(scene, budget, types));

/** Where every box of the cloud stands, and what the unstack did to it. */
export interface PlacedPoints { readonly points: Map<string, Vec3>; readonly work: UnstackWork }

/** The share of a whole placement done when the types stand, from its measured time at 2,000 types: the unstack takes the rest. */
const DONE_TYPES = 0.83;

/** {@link placeSceneCounted} in steps, each with the share of the work done (0 to 1, never falling). */
export function* placeSceneSteps(scene: PlacedInput, budget: number = UNSTACK_VISIT_BUDGET, given?: readonly Vec3[]): Generator<number, PlacedPoints> {
  const cloud = cloudOf(scene), types = cloud.filter((n) => n.kind !== 'kind'), ids = new Set(types.map((n) => n.id));
  const pairs = scene.pairs.filter((p) => !p.self && ids.has(p.a) && ids.has(p.b)).map((p) => [p.a, p.b] as const);
  const points = given ?? (yield* sharesWithin(0, DONE_TYPES, placeTypes3dSteps({ names: types.map((n) => n.id), pairs, heights: types.map((n) => n.height) }, { cardWidth: BOX_W })));
  const placed = new Map(types.map((n, i) => [n.id, points[i]!] as const));
  const kinds = cloud.filter((n) => n.kind === 'kind').map((n) => ({
    id: n.id, linked: scene.pairs.filter((p) => p.link && (p.a === n.id || p.b === n.id)).map((p) => (p.a === n.id ? p.b : p.a)),
  }));
  for (const [id, p] of placeKinds(placed, kinds)) placed.set(id, p);
  yield DONE_TYPES;
  return yield* sharesWithin(DONE_TYPES, 1, unstackInView(scene, new Map(cloud.map((n) => [n.id, placed.get(n.id)!.map((v) => v * LOOK.spread) as Vec3])), budget));
}

/** Steps that are one part of a longer work: their shares, 0 to 1, laid between `from` and `to` of the whole. */
export function* sharesWithin<T>(from: number, to: number, steps: Generator<number, T>): Generator<number, T> {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    yield from + (to - from) * r.value;
  }
}

/** The smallest name a reader zooms to, px: the design's 7 px rule, which the reading-view spec (`NAME_PX`) and the bench (`NAME_MIN_PX`) hold the page to. */
export const READ_NAME_PX = 7;
/**
 * The reference viewport the angle is searched for: the bench's first viewport (the reading-view spec's `VIEWPORTS[0]`, which the spec holds equal to this),
 * 958 x 440. The selected-view fixture's canvas is 958 x 441, the size the drive measured for that canvas, not a second reference: the angle is searched on
 * this one viewport only, and the reading-view spec holds it equal across six.
 */
export const UNSTACK_VIEW: Viewport = { width: 958, height: 440 };
/** A pair that overlaps is moved apart this much more than clears it, px, each box by its half of it; a box with an unmovable neighbour by all of it. */
const UNSTACK_NUDGE = 2, UNSTACK_NUDGE_ALONE = 2 * UNSTACK_NUDGE;
const UNSTACK_ROUNDS = 300, UNSTACK_STALL = 20, UNSTACK_STALL_PROGRESS = 0.99;
const APART_STRENGTH = 1.05, APART_ROUNDS = 80, APART_RAMP = 0.1;
/**
 * The most pair visits the unstack's sweeps make (the sorted sweeps count one for each pair they look at, the rounds, the finishing sweeps and the counting sweeps
 * alike): the work a first paint may spend on them, whatever the machine and the model. It is shared out by fixed shares, so the sum of the shares' caps is the
 * budget and no phase can spend another's: the two counting sweeps at the end `UNSTACK_COUNT_SHARE`, the kind pass (only where kind boxes are drawn)
 * `UNSTACK_KINDS_SHARE`, and the type pass what is left. Within a pass, its finishing minimum-distance sweeps have `UNSTACK_FINISH_SHARE` of it. The angle search
 * is outside the budget: it is counted (`UnstackWork.angle`), and its reads are bounded by the views it tries and the pairs of boxes, not by a visit count that would
 * cut its search short on a model of a few hundred types and move the camera.
 */
export const UNSTACK_VISIT_BUDGET = 8_000_000;
const UNSTACK_COUNT_SHARE = 1 / 16, UNSTACK_KINDS_SHARE = 3 / 8, UNSTACK_FINISH_SHARE = 1 / 4;
/** A step of the unstack ends after about this many pair visits: some 10 ms of work. The angle search is about this share of its time at 2,000 types. */
const VISITS_PER_STEP = 20_000, UNSTACK_ANGLE_DONE = 0.4;

/** How far behind the front glass a box's name plane stands: a share of the depth, at most `PLANE_INSET_MAX` px. */
export const PLANE_INSET_MAX = 10, PLANE_INSET_SHARE = 0.3;
/** The depth a box's name plane stands at, in view space, for the box's centre depth `z` and its text-floor scale `comp`. */
export const planeDepth = (z: number, comp: number): number => z + (LOOK.depth * HALF - Math.min(PLANE_INSET_MAX, LOOK.depth * PLANE_INSET_SHARE)) * comp;

/**
 * The height, CSS px, a box's name is drawn at: `NAME_FONT_PX` across the width of the plane the face is painted on (`planeDepth`), which the painter draws
 * smaller than the front glass in front of it, for a box at view depth `z` with text-floor scale `comp` seen at `zoom`.
 *
 * What it prevents: a name read off the front glass, one plane too near, so a name drawn 6.9 px high reads 7 and a zoom stops a step early.
 */
export const nameHeightPx = (z: number, comp: number, zoom: number): number => NAME_FONT_PX * comp * perspectiveScale(planeDepth(z, comp)) * zoom;

/**
 * The zoom a reader zooms to: where the smallest name, `smallestNamePx` high at zoom 1 (`nameHeightPx`), reaches `READ_NAME_PX`, and at most `ZOOM_MAX`, the
 * zoom `+` can reach. 0 where no name is read (`Infinity`).
 *
 * What it prevents: a model whose smallest box needs more zoom than the reader has asking for a zoom nobody can reach, so the boxes are moved apart for a
 * view that cannot be taken.
 */
export const readingZoom = (smallestNamePx: number): number => Math.min(ZOOM_MAX, READ_NAME_PX / smallestNamePx);

/** Why the unstack stopped: nothing left to move, the rounds made no more progress, the rounds ran out, or the work budget was spent. */
export type UnstackStop = 'clear' | 'stall' | 'rounds' | 'budget';

/**
 * What the unstack did and left: `visits`, the pairs its sweeps looked at (the work, counted and never timed), `angle`, the pairs the angle search's covers read
 * (each a compare of two rectangles, far cheaper than a sweep's visit, and not part of the budget: see `UNSTACK_VISIT_BUDGET`), `overlapping`, the pairs of box fronts still covering at the zoom
 * a reader zooms to, and `near`, the pairs of centres still under the placement's minimum, both measured on the placement it answers (null: the visits ran out
 * before the sweep that counts them did). `stop` is why it stopped, the budget if any pass stopped on it, and `stops` each pass's own reason (the kind pass is
 * null where no kind box is drawn); `first` is what the type pass's first round found to move, on the placement it was given (0 and 0 where the budget cut it).
 */
export interface UnstackWork {
  readonly visits: number; readonly angle: number; readonly overlapping: number | null; readonly near: number | null; readonly stop: UnstackStop;
  readonly stops: { readonly types: UnstackStop; readonly kinds: UnstackStop | null };
  readonly first: { readonly overlapping: number; readonly near: number };
}
/** A tally of pair visits: the count so far. */
export interface Tally { visits: number }

/**
 * The placement with the boxes that stand behind one another in depth moved apart in the opening's view, each along that view's screen plane (so no box
 * changes its depth), until no two front faces overlap at the zoom a reader zooms to, and no two centres stand nearer than the placement's minimum
 * (`MIN_APART_CARDS` card widths with `MIN_APART_SLACK`, times the look's spread: a push can bring a third box under it).
 *
 * Q-1120: the zoom a reader zooms to is the one where the smallest name drawn reaches `READ_NAME_PX` (a name is `NAME_FONT_PX` px at the card's width, read
 * on the plane it is painted on: `nameHeightPx`, `readingZoom`); the angle is the one the opening picks for the types alone, searched for the reference viewport
 * `UNSTACK_VIEW`. Boxes whose fronts overlap there are pushed apart across the view's plane, `UNSTACK_NUDGE` px more than clears them, in at most
 * `UNSTACK_ROUNDS` rounds. Rounds stop when `UNSTACK_STALL` of them in a row do not bring the count of pairs still to move down by 1 %
 * (`UNSTACK_STALL_PROGRESS`), as the placement's finishing rounds stop, or when the sweeps have looked at `UNSTACK_VISIT_BUDGET` pairs (the state of the
 * best round is kept). Two centres nearer than the placement's minimum are pushed apart in the same plane, each `APART_STRENGTH` of the shortfall, and
 * after the rounds that is run on its own, at most `APART_ROUNDS` times, each push `APART_RAMP` of the shortfall stronger than the one before (a crowd of
 * boxes that push one another back and forth gives way to a stronger push), until no pair is left under the minimum.
 *
 * Why every overlap goes, not only one over the 25 % the bench allows: the bench counts a box by the part of it on screen, and a box whose front is mostly
 * off screen shows an edge that any neighbour touching it covers whole.
 *
 * The types move first, by each other alone and at an angle searched for the types alone, so a kind box never moves a type (D-96, row C2); the kind
 * boxes then move clear of every box, never the box they clear. A pass ends with the minimum-distance sweep run on its own until it finds nothing to
 * push (at most `APART_ROUNDS` times, within the pass's visits), so the last round's pushes are checked; what is left is counted in the answer.
 *
 * What it prevents: the placement keeps the cover at or under 12 % only in its own preliminary view (turn 22, tilt 18, at card size); the opening picks
 * another angle, and there boxes in a line of sight, which the placement judged far apart, cover each other (62 % and 28 % at a 7 px name on the bench's
 * 120-type and y-flows spaces). Deterministic: every loop runs in the order of the data, the sweeps in the order of a sort whose ties go to the data's order,
 * and nothing is random. The sorted sweep keeps a round to the pairs that touch in x. The rounds run in a computed on the main thread, so their work is
 * bounded by `budget` pair visits for the whole of it (never by time): each phase has its own share of them (`UNSTACK_VISIT_BUDGET`), so one that runs long
 * cannot leave another with none (a type pass that spends its share leaves the kind boxes theirs), and where a share is spent the state of the best round is kept.
 */
function* unstackInView(scene: PlacedInput, placed: ReadonlyMap<string, Vec3>, budget: number): Generator<number, PlacedPoints> {
  const nodes = cloudOf(scene), n = nodes.length, P = nodes.map((node) => [...placed.get(node.id)!] as Vec3);
  const points = (): Map<string, Vec3> => new Map(nodes.map((node, i) => [node.id, P[i]!]));
  if (n <= 1) return { points: points(), work: { visits: 0, angle: 0, overlapping: 0, near: 0, stop: 'clear', stops: { types: 'clear', kinds: null }, first: { overlapping: 0, near: 0 } } };
  const all = nodes.map((_, i) => i), types = all.filter((i) => nodes[i]!.kind !== 'kind'), kinds = all.filter((i) => nodes[i]!.kind === 'kind');
  const kindIds = new Set(kinds.map((i) => nodes[i]!.id)), isKind = new Uint8Array(n);
  for (const i of kinds) isKind[i] = 1;
  // the budget's shares: the kind pass where there are kind boxes, the counting sweeps, and the type pass what is left (their caps add up to the budget)
  const counting = Math.floor(budget * UNSTACK_COUNT_SHARE), ofKinds = kinds.length ? Math.floor(budget * UNSTACK_KINDS_SHARE) : 0;
  const searched: Tally = { visits: 0 }, tally: Tally = { visits: 0 };
  const { turn, tilt } = yield* sharesWithin(0, UNSTACK_ANGLE_DONE, openingViewSteps(kinds.length ? { ...scene, shelf: [...scene.shelf, ...kindIds] } : scene, placed, UNSTACK_VIEW, searched));
  let stopped = 0;
  const c: Unstacking = {
    P, turn, tilt, tally, heights: nodes.map((node) => node.height), rects: new Float64Array(n * RECT),
    due: () => { if (tally.visits - stopped < VISITS_PER_STEP) return false; stopped = tally.visits; return true; },
    share: () => UNSTACK_ANGLE_DONE + (1 - UNSTACK_ANGLE_DONE) * Math.min(1, tally.visits / budget),
  };
  const first = yield* pass(c, types, null, budget - counting - ofKinds);
  const second = kinds.length ? yield* pass(c, all, isKind, ofKinds) : null;
  const counted = (found: number): number | null => (found === NO_ROOM ? null : found), room = Math.floor(counting * HALF);
  const overlapping = counted(yield* coverSweep(c, all, null, false, tally.visits + room)), near = counted(yield* keepApart(c, all, null, false, tally.visits + room));
  const stops = { types: first.stop, kinds: second?.stop ?? null };
  const stop = stops.types === 'budget' || stops.kinds === 'budget' ? 'budget' : stops.types !== 'clear' ? stops.types : stops.kinds ?? 'clear';
  return { points: points(), work: { visits: tally.visits, angle: searched.visits, overlapping, near, stop, stops, first: first.first } };
}

/** What `unstackInView` keeps between its sweeps: the centres it moves, the angle, the visits counted, and the boxes' screen rectangles of the sweep in hand. */
interface Unstacking {
  readonly P: Vec3[]; readonly turn: number; readonly tilt: number; readonly tally: Tally; readonly heights: readonly number[]; readonly rects: Float64Array;
  /** Whether a step ends here, by the visits since the last one; and the share of the unstack done, by the visits of its budget. */
  readonly due: () => boolean; readonly share: () => number;
}

/** A sweep that ran out of visits answers this, not a count. */
const NO_ROOM = -1;

/**
 * One pass over the boxes `act` (`movable` as for `settle`) within `cap` pair visits: the rounds, then the finishing sweeps with what the rounds left of the
 * pass's visits (`UNSTACK_FINISH_SHARE` of them at least). Answers why the rounds stopped, the budget too where the finishing sweeps ran out, and what the first
 * round found.
 */
function* pass(c: Unstacking, act: readonly number[], movable: Uint8Array | null, cap: number): Generator<number, { stop: UnstackStop; first: UnstackWork['first'] }> {
  const end = c.tally.visits + cap, rounds = yield* settle(c, act, movable, end - Math.floor(cap * UNSTACK_FINISH_SHARE));
  return { stop: (yield* finish(c, act, movable, end)) ? 'budget' : rounds.stop, first: rounds.first };
}

/**
 * Rounds of cover and minimum-distance pushes for the boxes `act`, only the `movable` ones moving (null: all of them; a pair with none is not looked at), until
 * nothing is left to move, progress stalls, the rounds run out, or the tally of visits passes `limit`: then the state of the best round (fewest overlapping pairs,
 * counted on the state the round started from, which is the state kept) is put back. Answers why it stopped, and what the first round found.
 */
function* settle(c: Unstacking, act: readonly number[], movable: Uint8Array | null, limit: number): Generator<number, { stop: UnstackStop; first: UnstackWork['first'] }> {
  const { P } = c, kept = new Float64Array(act.length * DIM), start = new Float64Array(act.length * DIM);
  const save = (into: Float64Array): void => act.forEach((i, a) => into.set(P[i]!, a * DIM));
  save(kept);
  let stop: UnstackStop = 'rounds', first: UnstackWork['first'] = { overlapping: 0, near: 0 };
  for (let round = 0, best = Infinity, fewest = Infinity, since = 0; round < UNSTACK_ROUNDS; round++) {
    save(start);
    const over = yield* coverSweep(c, act, movable, true, limit), near = over === NO_ROOM ? NO_ROOM : yield* keepApart(c, act, movable, true, limit);
    if (near === NO_ROOM) {
      act.forEach((i, a) => { for (let d = 0; d < DIM; d++) P[i]![d] = kept[a * DIM + d]!; });
      return { stop: 'budget', first };
    }
    if (!round) first = { overlapping: over, near };
    const pending = over + near;
    if (over < fewest) { fewest = over; kept.set(start); }
    if (!pending) { stop = 'clear'; break; }
    if (pending < UNSTACK_STALL_PROGRESS * best) { best = pending; since = 0; } else if (++since >= UNSTACK_STALL) { stop = 'stall'; break; }
  }
  return { stop, first };
}

/** The minimum-distance sweep alone, run on `act` until it finds no pair to push (at most `APART_ROUNDS` times) or the tally passes `limit`. Answers whether the visits ran out. */
function* finish(c: Unstacking, act: readonly number[], movable: Uint8Array | null, limit: number): Generator<number, boolean> {
  for (let round = 0; round < APART_ROUNDS; round++) {
    const left = yield* keepApart(c, act, movable, true, limit, APART_STRENGTH + round * APART_RAMP);
    if (left <= 0) return left === NO_ROOM;
  }
  return false;
}

/**
 * One sweep over the boxes `act` at the zoom a reader zooms to: counts the pairs whose front faces overlap and, with `push`, moves each such pair apart (its
 * movable boxes only; `movable` null: all). Answers the count, or `NO_ROOM` when the visits passed `limit` first (what was pushed till then stays).
 *
 * Why counting and pushing are one function: a push is decided on the very pair the sweep has just found overlapping, with the sizes and the offsets of that
 * pair in hand, so a counting copy would read every pair twice for the push to find the pair again; `push` off is the same reading without the move, which
 * is what the final count needs. The rectangles are `rectsOf`'s (the front plane), and the overlap `reach` and `sidesOf`, as `coverage` reads them.
 */
function* coverSweep(c: Unstacking, act: readonly number[], movable: Uint8Array | null, push: boolean, limit: number): Generator<number, number> {
  const { P, turn, tilt, tally, rects } = c, turned = turnBoxes(P.map((p, i) => ({ p, h: c.heights[i]! })), turn, tilt);
  let smallest = Infinity;
  for (const i of act) smallest = Math.min(smallest, nameHeightPx(turned.z[i]!, TEXT_FLOOR_MAX, 1));
  // the zoom at which the farthest name, read on its painted plane (the smallest name, text floor at its most), reaches READ_NAME_PX, as far as `+` goes
  const zoom = readingZoom(smallest);
  rectsOf(turned, zoom, 'front', rects);
  const { x0, x1, y0, y1 } = sidesOf(rects, turned.n), order = [...act].sort((a, b) => x0[a]! - x0[b]! || a - b);
  let over = 0;
  for (let a = 0; a < order.length; a++) {
    if (c.due()) yield c.share();
    const i = order[a]!;
    for (let b = a + 1; b < order.length; b++) {
      const k = order[b]!;
      // sorted by left side: from here on no box reaches into box i
      if (x0[k]! >= x1[i]!) break;
      if (++tally.visits > limit) return NO_ROOM;
      const moves = !movable || movable[i] === 1 || movable[k] === 1;
      const oy = reach(y0[i]!, y1[i]!, y0[k]!, y1[k]!);
      if (oy <= 0 || !moves) continue;
      over++;
      if (!push) continue;
      // the pair moves apart along x, or along y, whichever is the shorter way by the pair's size
      const ox = reach(x0[i]!, x1[i]!, x0[k]!, x1[k]!), hwSum = (x1[i]! - x0[i]! + x1[k]! - x0[k]!) * HALF, hhSum = (y1[i]! - y0[i]! + y1[k]! - y0[k]!) * HALF;
      const both = !movable || (movable[i] === 1 && movable[k] === 1), acrossX = ox / hwSum < oy / hhSum, gap = acrossX ? ox : oy;
      const m = both ? gap * HALF + UNSTACK_NUDGE : gap + UNSTACK_NUDGE_ALONE;
      const sign = Math.sign((acrossX ? rects[i * RECT + RX]! - rects[k * RECT + RX]! : rects[i * RECT + RY]! - rects[k * RECT + RY]!) || 1);
      // screen px to the units of each box's own depth scale, then back into the scene
      for (const [at, dir] of [[i, 1], [k, -1]] as const) {
        if (movable && movable[at] !== 1) continue;
        const d = rotateToScene(acrossX ? [sign * m / (turned.s[at]! * zoom), 0, 0] : [0, sign * m / (turned.s[at]! * zoom), 0], turn, tilt);
        for (let e = 0; e < DIM; e++) P[at]![e] = P[at]![e]! + dir * d[e]!;
      }
    }
  }
  return over;
}

/**
 * Counts every two of the centres `act` nearer than the placement's minimum and, with `push`, pushes them apart across the view's plane, as far as the minimum
 * needs given their distance in depth (which stays); only the `movable` ones move (null: all; a pair with none is not looked at). Every pair is read from the
 * centres of the sweep's start and the pushes are added up, so the answer does not depend on the order the pairs are read in; the sweep is along the view's x,
 * in the order of a sort whose ties go to the data's order. Answers the count, or `NO_ROOM` when the visits passed `limit` first (nothing is pushed then).
 *
 * Why counting and pushing are one function: a pair's push is added up from the distances the count has just read, so splitting them would read every pair
 * twice; `push` off is the same reading without the move, for the final count.
 */
function* keepApart(c: Unstacking, act: readonly number[], movable: Uint8Array | null, push: boolean, limit: number, strength = APART_STRENGTH): Generator<number, number> {
  const { P, turn, tilt } = c, n = P.length, min = MIN_APART_CARDS * BOX_W * MIN_APART_SLACK * LOOK.spread, V = P.map((p) => rotateToView(p, turn, tilt)), pushX = new Float64Array(n), pushY = new Float64Array(n);
  const order = [...act].sort((a, b) => V[a]![X] - V[b]![X] || a - b);
  let near = 0;
  for (let a = 0; a < order.length; a++) {
    if (c.due()) yield c.share();
    const i = order[a]!;
    for (let b = a + 1; b < order.length; b++) {
      const k = order[b]!, dx = V[k]![X] - V[i]![X], dy = V[k]![Y] - V[i]![Y], dz = V[k]![Z] - V[i]![Z];
      if (dx >= min) break;
      if (++c.tally.visits > limit) return NO_ROOM;
      const across = Math.hypot(dx, dy), moves = !movable || movable[i] === 1 || movable[k] === 1;
      if (Math.hypot(across, dz) >= min || !moves) continue;
      near++;
      if (!push) continue;
      const both = !movable || (movable[i] === 1 && movable[k] === 1), ux = across > NEARLY_ZERO ? dx / across : 1, uy = across > NEARLY_ZERO ? dy / across : 0;
      const m = (Math.sqrt(min * min - dz * dz) - across) * strength * (both ? HALF : 1);
      if (!movable || movable[i] === 1) { pushX[i] = pushX[i]! - ux * m; pushY[i] = pushY[i]! - uy * m; }
      if (!movable || movable[k] === 1) { pushX[k] = pushX[k]! + ux * m; pushY[k] = pushY[k]! + uy * m; }
    }
  }
  for (let i = 0; i < n; i++) {
    if (!pushX[i] && !pushY[i]) continue;
    const d = rotateToScene([pushX[i]!, pushY[i]!, 0], turn, tilt);
    for (let e = 0; e < DIM; e++) P[i]![e] = P[i]![e]! + d[e]!;
  }
  return near;
}

/**
 * The boxes of a view turned once: each box's place in view space for one turn and tilt, and the perspective scale at its depth. Neither depends on the
 * zoom, so every fitting pass of `framing` takes them from here instead of turning every box again.
 *
 * What it prevents (Q-1118, D5-1): the opening view's search turned every box about a dozen times per candidate view (once per extent of each fitting
 * pass): most of a pick's pointer-up handler on a 120-type model.
 */
interface Turned { readonly n: number; readonly x: Float64Array; readonly y: Float64Array; readonly z: Float64Array; readonly s: Float64Array; readonly h: Float64Array }

function turnBoxes(boxes: readonly { p: Vec3; h: number }[], turn: number, tilt: number): Turned {
  const n = boxes.length, out = { n, x: new Float64Array(n), y: new Float64Array(n), z: new Float64Array(n), s: new Float64Array(n), h: new Float64Array(n) };
  for (let i = 0; i < n; i++) {
    const v = rotateToView(boxes[i]!.p, turn, tilt);
    out.x[i] = v[X]; out.y[i] = v[Y]; out.z[i] = v[Z]; out.s[i] = perspectiveScale(v[Z]); out.h[i] = boxes[i]!.h;
  }
  return out;
}

/** The numbers a screen rectangle is kept as: its centre x and y, its width and its height. */
const RECT = 4, RX = 0, RY = 1, RW = 2, RH = 3;

/** A whole size is this many of its halves (the front rectangle keeps its half sizes as the sweep read them, so its sides come out bit for bit as before). */
const WHOLE_OF_HALF = 2;

/** Which part of a box a rectangle bounds: all its corners, its middle plane only, or its front face (the plane the unstack's overlap is judged on). */
type RectPlane = 'outline' | 'middle' | 'front';

/**
 * The screen rectangle, relative to the view centre without pan, of every box seen at a zoom, written into `out` (`RECT` numbers a box): the bounds of the
 * corners of the part `plane` names. Every box is scaled up about its centre by its text-floor scale, and drawn at the perspective of the plane it is on.
 */
function rectsOf(t: Turned, zoom: number, plane: RectPlane, out: Float64Array): void {
  const mid = plane === 'middle', layers = mid ? 1 : 2;
  for (let i = 0; i < t.n; i++) {
    const vx = t.x[i]!, vy = t.y[i]!, vz = t.z[i]!, comp = textFloorScale(zoom, t.s[i]!);
    const hw = BOX_W * HALF * comp, hh = t.h[i]! * HALF * comp, hd = LOOK.depth * HALF * comp;
    if (plane === 'front') {
      const sf = perspectiveScale(vz + hd) * zoom, w = hw * sf, h = hh * sf;
      out[i * RECT + RX] = vx * sf; out[i * RECT + RY] = vy * sf; out[i * RECT + RW] = w * WHOLE_OF_HALF; out[i * RECT + RH] = h * WHOLE_OF_HALF;
      continue;
    }
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let layer = 0; layer < layers; layer++) {
      const s = perspectiveScale(vz + (mid ? 0 : layer * 2 - 1) * hd);
      // the corners of a layer reach the same two x and the same two y: the bounds need no pairing of them
      const xa = (vx - hw) * s * zoom, xb = (vx + hw) * s * zoom, ya = (vy - hh) * s * zoom, yb = (vy + hh) * s * zoom;
      const xl = xa < xb ? xa : xb, xh = xa < xb ? xb : xa, yl = ya < yb ? ya : yb, yh = ya < yb ? yb : ya;
      if (xl < x0) x0 = xl;
      if (xh > x1) x1 = xh;
      if (yl < y0) y0 = yl;
      if (yh > y1) y1 = yh;
    }
    out[i * RECT + RX] = (x0 + x1) * HALF; out[i * RECT + RY] = (y0 + y1) * HALF; out[i * RECT + RW] = x1 - x0; out[i * RECT + RH] = y1 - y0;
  }
}

/** The extent of rectangles: lowest x, highest x, lowest y, highest y. */
function extentOf(R: Float64Array, n: number): [number, number, number, number] {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = R[i * RECT + RX]!, y = R[i * RECT + RY]!, w = R[i * RECT + RW]! * HALF, h = R[i * RECT + RH]! * HALF;
    if (x - w < x0) x0 = x - w;
    if (x + w > x1) x1 = x + w;
    if (y - h < y0) y0 = y - h;
    if (y + h > y1) y1 = y + h;
  }
  return [x0, x1, y0, y1];
}

/** The sides of each box's rectangle and its area, read once so a pair reads a few numbers and compares them. */
interface Sides { readonly x0: Float64Array; readonly x1: Float64Array; readonly y0: Float64Array; readonly y1: Float64Array; readonly area: Float64Array }

function sidesOf(R: Float64Array, n: number): Sides {
  const x0 = new Float64Array(n), x1 = new Float64Array(n), y0 = new Float64Array(n), y1 = new Float64Array(n), area = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x = R[i * RECT + RX]!, y = R[i * RECT + RY]!, w = R[i * RECT + RW]!, h = R[i * RECT + RH]!;
    x0[i] = x - w * HALF; x1[i] = x + w * HALF; y0[i] = y - h * HALF; y1[i] = y + h * HALF; area[i] = w * h;
  }
  return { x0, x1, y0, y1, area };
}

/**
 * How far two intervals overlap along one axis (the length they share; not over 0: they do not meet). The one overlap test of the overlap sweep and of `coverage`, so
 * the pairs the opening view counts as covering are the pairs the unstack moves apart.
 */
const reach = (a0: number, a1: number, b0: number, b1: number): number => (a1 < b1 ? a1 : b1) - (a0 > b0 ? a0 : b0);

/** How much boxes cover each other: the worst overlap of a pair, and the sum over the pairs. */
export interface Cover { readonly worst: number; readonly sum: number }
/** The order two covers are ranked in: the worst overlap in whole percent, then the sum; the first is the lesser. */
export type CoverKey = readonly [percent: number, sum: number];
const PERCENT = 100;
const keyOf = (c: Cover): CoverKey => [Math.round(c.worst * PERCENT), c.sum];
/** Whether a cover with this worst overlap and sum ranks `key` or higher. */
const ranksAtOrAbove = (worst: number, sum: number, key: CoverKey): boolean => { const p = Math.round(worst * PERCENT); return p > key[0] || (p === key[0] && sum >= key[1]); };

/**
 * How much boxes cover each other: of every pair, the overlap's area over the smaller box's area. The worst pair, and the sum over the pairs in order
 * (first box, then the boxes after it): a pair that does not overlap in x is passed before its y is read. With `below`, the reading stops at the first
 * row after which the worst and the sum so far (neither ever falls) rank `below` or higher, and answers null.
 */
function coverage(R: Float64Array, n: number): Cover;
function coverage(R: Float64Array, n: number, below: CoverKey, tally?: Tally): Cover | null;
function coverage(R: Float64Array, n: number, below?: CoverKey, tally?: Tally): Cover | null {
  const { x0, x1, y0, y1, area } = sidesOf(R, n);
  let worst = 0, sum = 0;
  for (let i = 0; i < n; i++) {
    if (below && ranksAtOrAbove(worst, sum, below)) return null;
    if (tally) tally.visits += n - i - 1;
    const ax0 = x0[i]!, ax1 = x1[i]!, ay0 = y0[i]!, ay1 = y1[i]!, aa = area[i]!;
    for (let k = i + 1; k < n; k++) {
      const ox = reach(ax0, ax1, x0[k]!, x1[k]!);
      if (!(ox > 0)) continue;
      const by0 = y0[k]!, by1 = y1[k]!, oy = reach(ay0, ay1, by0, by1);
      if (!(oy > 0)) continue;
      const ba = area[k]!, f = ox * oy / (aa < ba ? aa : ba);
      if (f > worst) worst = f;
      sum += f;
    }
  }
  return below && ranksAtOrAbove(worst, sum, below) ? null : { worst, sum };
}

/** The framing of a view: the camera that fits every box, and the cover of the boxes at that zoom, read only when it is asked for. */
export interface Framing {
  readonly cam: Camera;
  /** How much the boxes cover each other. */
  cover(): Cover;
  /**
   * The cover, unless it can no longer rank below `key`: the pairs are read row by row and the reading stops, answering null, at the first row after
   * which the worst overlap or the sum so far (neither ever falls) already ranks `key` or higher. A cover answered ranks as the full reading's.
   */
  coverBelow(key: CoverKey, tally?: Tally): Cover | null;
}

/**
 * The framing of a view: the zoom that fits every box with the margin (within the zoom bounds: the opening view's, or the camera's for Zoom to
 * fit) and the pan that centres them. With no box the camera is the default one (zoom 1, no pan) at that turn and tilt.
 *
 * What it prevents (Q-1118, D5-1): Zoom to fit paying for the overlap of every pair of boxes it never reads, and a pass at a zoom already measured
 * (the zoom held at its bound) measuring every box again.
 */
export function framing(boxes: readonly { p: Vec3; h: number }[], turn: number, tilt: number, view: Viewport, zoomMin = OPEN_ZOOM_MIN, zoomMax = OPEN_ZOOM_MAX): Framing {
  // nothing drawn (every type on the shelf): no extent to fit, so the default camera, not the NaN a min over no box gives
  if (!boxes.length) return { cam: { turn, tilt, zoom: clamp(1, zoomMin, zoomMax), px: 0, py: 0, ...NOT_FLOWN }, cover: () => ({ worst: 0, sum: 0 }), coverBelow: (key) => (ranksAtOrAbove(0, 0, key) ? null : { worst: 0, sum: 0 }) };
  const turned = turnBoxes(boxes, turn, tilt), R = new Float64Array(turned.n * RECT);
  // the extent at a zoom is a function of the zoom alone: a pass at the zoom of the pass before takes its answer
  let last: { zoom: number; extent: [number, number, number, number] } | null = null;
  const extent = (zoom: number): [number, number, number, number] => {
    if (last?.zoom === zoom) return last.extent;
    rectsOf(turned, zoom, 'outline', R);
    return (last = { zoom, extent: extentOf(R, turned.n) }).extent;
  };
  const room = { w: Math.max(1, view.width - 2 * FIT_MARGIN), h: Math.max(1, view.height - 2 * FIT_MARGIN) };
  let zoom = 1;
  for (let i = 0; i < FIT_PASSES; i++) {
    const [x0, x1, y0, y1] = extent(zoom);
    zoom = clamp(zoom * Math.min(room.w / Math.max(x1 - x0, 1), room.h / Math.max(y1 - y0, 1)), zoomMin, zoomMax);
  }
  // the last pass can still overflow by the text floor's scale, which changes with the zoom: shrink until every box is inside
  let [x0, x1, y0, y1] = extent(zoom);
  for (let i = 0; i < FIT_PASSES && (x1 - x0 > room.w || y1 - y0 > room.h); i++) {
    zoom *= Math.min(room.w / (x1 - x0), room.h / (y1 - y0));
    [x0, x1, y0, y1] = extent(zoom);
  }
  const middle = (): Float64Array => { rectsOf(turned, zoom, 'middle', R); return R; };
  return {
    cam: { turn, tilt, zoom, px: -(x0 + x1) * HALF, py: -(y0 + y1) * HALF, ...NOT_FLOWN },
    cover: () => coverage(middle(), turned.n),
    coverBelow: (key, tally) => coverage(middle(), turned.n, key, tally),
  };
}

/** A key no cover ranks at or above: the first candidate view is read whole. */
const NO_KEY: CoverKey = [Infinity, Infinity];

/**
 * The opening view: of the candidate turns and tilts, the one whose boxes cover each other least (worst overlap in whole percent, then the sum), framed to fit.
 * With a `tally` the pairs the covers read are counted in it (each is a compare of two rectangles, far cheaper than a sweep's visit: the search reads at most
 * every pair of every candidate view, `views * boxes * (boxes - 1) / 2`, and stops reading a view's pairs as soon as it cannot rank below the best).
 */
export const openingView = (scene: PlacedInput, home: ReadonlyMap<string, Vec3>, view: Viewport, tally?: Tally): Camera => drained(openingViewSteps(scene, home, view, tally));

const boxesAt = (scene: PlacedInput, home: ReadonlyMap<string, Vec3>): { p: Vec3; h: number }[] => cloudOf(scene).map((n) => ({ p: home.get(n.id)!, h: n.height }));

/** {@link openingView} in steps, one for each candidate view, with the share of the turns tried (0 to 1, never falling). */
export function* openingViewSteps(scene: PlacedInput, home: ReadonlyMap<string, Vec3>, view: Viewport, tally?: Tally): Generator<number, Camera> {
  const boxes = boxesAt(scene, home);
  let best: { cam: Camera; key: CoverKey } | null = null;
  for (let turn = OPEN_TURN_FROM; turn <= OPEN_TURN_TO; turn += OPEN_TURN_STEP) {
    if (Math.abs(turn) < OPEN_MIN_TURN) continue;
    for (let tilt = OPEN_TILT_FROM; tilt <= OPEN_TILT_TO; tilt += OPEN_TILT_STEP) {
      yield (turn - OPEN_TURN_FROM) / (OPEN_TURN_TO - OPEN_TURN_FROM);
      const f = framing(boxes, turn, tilt, view), cover = f.coverBelow(best?.key ?? NO_KEY, tally);
      // a framing whose cover cannot rank below the best so far is no candidate: the reading stopped before the end of its pairs
      if (!cover) continue;
      const key = keyOf(cover);
      if (!best || key[0] < best.key[0] || (key[0] === best.key[0] && key[1] < best.key[1])) best = { cam: f.cam, key };
    }
  }
  return best?.cam ?? { turn: OPEN_TURN_FROM, tilt: OPEN_TILT_FROM, zoom: 1, px: 0, py: 0, ...NOT_FLOWN };
}

/**
 * The opening view found for one size, framed for another: its turn and tilt stay and only the zoom and the pan are fitted. At the size it was found
 * for it is the same camera.
 *
 * What it prevents: the search over every turn and tilt, seconds long for thousands of boxes, run on the page at every size a panel or a window leaves.
 */
export const openingViewAt = (scene: PlacedInput, home: ReadonlyMap<string, Vec3>, open: Camera, view: Viewport): Camera => framing(boxesAt(scene, home), open.turn, open.tilt, view).cam;

/**
 * The opening view, kept per scene width (bundle-431, Q-1057, design 10.3): at most four widths per scene object, the oldest
 * dropped first, and nothing kept once the scene object changes.
 *
 * What it prevents: the turn-and-tilt search of `openingView` run again on every measure while a panel opens and closes, so the scene's size
 * moves between a few widths. `compute` is `openingView`; a spec passes a counting copy of it.
 */
export function openingViewCache(compute: typeof openingView = openingView): (scene: SceneModel, home: ReadonlyMap<string, Vec3>, view: Viewport) => Camera {
  let of: { scene: SceneModel; home: ReadonlyMap<string, Vec3> } | null = null;
  // Keyed by the whole viewport, not the width alone: the framing fits the height too, and a camera kept for another height would not fit.
  const kept = new Map<string, Camera>();
  return (scene, home, view) => {
    if (!of || of.scene !== scene || of.home !== home) { of = { scene, home }; kept.clear(); }
    const key = `${view.width}x${view.height}`;
    const hit = kept.get(key);
    if (hit) return hit;
    const cam = compute(scene, home, view);
    if (kept.size >= OPENING_VIEWS_KEPT) kept.delete(kept.keys().next().value!);
    kept.set(key, cam);
    return cam;
  };
}

/** How many viewport sizes `openingViewCache` keeps per scene object. */
const OPENING_VIEWS_KEPT = 4;

export type FaceName = 'front' | 'fill' | 'back' | 'left' | 'right' | 'top' | 'bottom';
/** Each face of a box and its outward normal; `fill` is the slab's body behind the text, facing the viewer like the front. */
export const FACES: readonly (readonly [FaceName, Vec3])[] = [
  ['front', [0, 0, 1]], ['fill', [0, 0, 1]], ['back', [0, 0, -1]], ['left', [-1, 0, 0]], ['right', [1, 0, 0]], ['top', [0, -1, 0]], ['bottom', [0, 1, 0]],
];

export interface DrawnBox {
  readonly node: SceneNode;
  /** The point in the volume, the screen centre, the view depth, the perspective scale and the text-floor scale. */
  readonly p: Vec3; readonly sx: number; readonly sy: number; readonly z: number; readonly s: number; readonly comp: number;
  /** The drawn size on screen (the box's middle plane), px, and its opacity. */
  readonly w: number; readonly h: number; readonly op: number;
  /** The colour of each face, as red, green, blue and alpha from 0 to 1 (the painter's numbers); null for a face that looks away from the eye and is not drawn. */
  readonly faces: Readonly<Record<FaceName, Colour4 | null>>;
  /** Relationships of the type with itself, 0 when none. */
  readonly selfCount: number;
  /** The front face as the painter draws it (a half depth nearer the viewer than the middle plane): its centre and half sizes on the screen, px. */
  readonly face: { readonly x: number; readonly y: number; readonly hw: number; readonly hh: number };
}
export interface DrawnLine {
  readonly key: string; readonly a: string; readonly b: string; readonly count: number; readonly link?: string;
  readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly mx: number; readonly my: number;
  readonly op: number; readonly labelOp: number; readonly labelScale: number;
  /** The two drawn boxes touch, so no line is drawn between them. */
  readonly hidden: boolean;
  /** The drawn ends in the volume (scene coordinates) and their view depths: the line is drawn there, in depth order with the boxes. */
  readonly e1: Vec3; readonly e2: Vec3; readonly z1: number; readonly z2: number;
}

/** A scene point in view space for a camera: turned and tilted, then shifted by the flight. */
export function viewOf(p: Vec3, cam: Camera): Vec3 {
  const v = rotateToView(p, cam.turn, cam.tilt);
  return [v[X] + cam.fx, v[Y] + cam.fy, v[Z] + cam.fly];
}

/** The screen point the view's centre and the camera's pan make the origin of every projected point. */
export const screenCentre = (cam: Camera, view: Viewport): { cx: number; cy: number } => ({ cx: view.width * HALF + cam.px, cy: view.height * HALF + cam.py });

/**
 * The one projection of the scene: view-space point (x, y, z) about the screen point (cx, cy) at `zoom` is drawn at screen x and y, `z` being its
 * view depth. Writes screen x, screen y and the distance from the viewer (`DIST / s`) into `out` at `o`; answers the perspective scale `s`. The
 * Data model's boxes and lines (`FrameWriter`) and every screen position the scene reads (`screenOf`) go through it, so a picture and a
 * measure cannot project differently.
 */
export function projectView(x: number, y: number, z: number, cx: number, cy: number, zoom: number, out: { [i: number]: number }, o: number): number {
  const s = perspectiveScale(z);
  out[o] = cx + x * s * zoom;
  out[o + 1] = cy + y * s * zoom;
  out[o + DEPTH_AT] = DIST / s;
  return s;
}

const SCRATCH = new Float64Array(3);
/** Where a scene point is drawn on the screen, its view depth and its perspective scale. */
export function screenOf(p: Vec3, cam: Camera, view: Viewport): { x: number; y: number; z: number; s: number } {
  const v = viewOf(p, cam), { cx, cy } = screenCentre(cam, view), s = projectView(v[X], v[Y], v[Z], cx, cy, cam.zoom, SCRATCH, 0);
  return { x: SCRATCH[0]!, y: SCRATCH[1]!, z: v[Z], s };
}

/**
 * The share of a 3D segment from `a` to `b` (view depths `za`, `zb`) at the share `ts` of its drawn length: the projection is not linear along the
 * segment, a nearer end's share of the screen is larger.
 */
export function shareInDepth(ts: number, za: number, zb: number): number {
  const wa = DIST - Math.min(za, NEAR_LIMIT * DIST), wb = DIST - Math.min(zb, NEAR_LIMIT * DIST);
  const d = ts * wa + (1 - ts) * wb;
  return d > 0 ? (ts * wa) / d : ts;
}

/** A segment shorter than this has no direction of its own; a side nearer than this to the segment's own line is no side (it is seen end on). */
const NO_LENGTH = 1e-6, END_ON = 1e-3;

/**
 * A flat ribbon of a line in the world, from `a` to `b`, turned about its own axis toward the viewer: its width is the segment's length, `ex` runs
 * along it, `ez` is the side facing the viewer, `ey` is across (right-handed: `ex` cross `ey` is `ez`), and `at` is its middle. A segment of no length
 * lies along x; one seen end on takes the side that faces up.
 */
export interface RibbonFrame { readonly width: number; readonly ex: Vec3; readonly ey: Vec3; readonly ez: Vec3; readonly at: Vec3 }

export function ribbonFrame(a: Vec3, b: Vec3, cam: Pick<Camera, 'turn' | 'tilt'>): RibbonFrame {
  const d = sub(b, a), len = Math.hypot(...d);
  const ex: Vec3 = len > NO_LENGTH ? [d[X] / len, d[Y] / len, d[Z] / len] : [1, 0, 0];
  const toViewer = rotateToScene([0, 0, 1], cam.turn, cam.tilt), across = sub(toViewer, scaled(ex, dot(toViewer, ex)));
  // seen end on the side is the one facing up; for a segment that is itself upright (looking straight down it), the one facing right
  const up = cross(ex, [0, 1, 0]), end = Math.hypot(...up) < END_ON ? cross(ex, [1, 0, 0]) : up;
  const ez = unit(Math.hypot(...across) < END_ON ? end : across);
  return { width: len, ex, ey: cross(ez, ex), ez, at: midpoint(a, b) };
}

/** The tint as RGB, 0 to 255, from a hue, saturation and lightness. */
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const HUE_SECTOR = 30, WHEEL = 12, G_OFFSET = 8, B_OFFSET = 4, KNEE = 3, TOP = 9, FULL = 255;
  const a = s * Math.min(l, 1 - l), f = (n: number): number => { const k = (n + h / HUE_SECTOR) % WHEEL; return (l - a * Math.max(-1, Math.min(k - KNEE, TOP - k, 1))) * FULL; };
  return [f(0), f(G_OFFSET), f(B_OFFSET)];
}
const TINT = hslToRgb(LOOK.tint, TINT_SATURATION, TINT_LIGHTNESS);
const LIGHT: Vec3 = [Math.sin(LOOK.lightAround * RAD) * Math.cos(LOOK.lightUp * RAD), -Math.sin(LOOK.lightUp * RAD), Math.cos(LOOK.lightAround * RAD) * Math.cos(LOOK.lightUp * RAD)];

/** The colour of each face of a box at view position v: lit by the one light, darker and clearer where the face looks away from the eye; a kind box is unfilled. */
function faceColours(v: Vec3, height: number, comp: number, kind: boolean): Record<FaceName, Colour4 | null> {
  const eye: Vec3 = [-v[X], -v[Y], DIST - v[Z]], base = 1 - LOOK.glass * GLASS_TO_ALPHA;
  const half: Record<FaceName, number> = { front: LOOK.depth * HALF, fill: LOOK.depth * HALF, back: LOOK.depth * HALF, left: BOX_W * HALF, right: BOX_W * HALF, top: height * HALF, bottom: height * HALF };
  const out = {} as Record<FaceName, Colour4 | null>;
  const ALPHA_STEPS = 50;
  for (const [name, n] of FACES) {
    const facing = dot(n, eye) > half[name] * comp, lit = name === 'fill' ? 0 : Math.max(0, dot(n, LIGHT));
    const b = clamp(LOOK.ambient + LOOK.lightStrength * lit, 0, LIGHT_MAX) * (facing ? 1 : AWAY_DARKER);
    const a = kind ? 0 : Math.round((name === 'front' ? FRONT_ALPHA_BASE + FRONT_ALPHA_GLASS * (1 - LOOK.glass) : base) * (facing ? 1 : AWAY_ALPHA) * ALPHA_STEPS) / ALPHA_STEPS;
    // As the mockup draws them: a side or back face that looks away from the eye is not drawn (through near-opaque glass it would show as a pale
    // slab beside the box); the front and the body behind the text always are.
    if (!facing && name !== 'front' && name !== 'fill') { out[name] = null; continue; }
    const channel = (c: number): number => Math.round(Math.min(c * b, FULL_CHANNEL)) / FULL_CHANNEL;
    out[name] = [channel(TINT[RED]), channel(TINT[GREEN]), channel(TINT[BLUE]), a];
  }
  return out;
}

/** A count label is drawn at its line's scale, between the text floor and its most. */
export const labelScaleAt = (zoom: number, z: number): number => clamp(zoom * perspectiveScale(z), LOOK.textFloor * TEXT_FLOOR_AIM / LABEL_FONT, LABEL_SCALE_MAX);

/** Every box and line of the cloud as the camera sees it in a viewport. */
export function drawScene(scene: SceneModel, home: ReadonlyMap<string, Vec3>, cam: Camera, view: Viewport): { boxes: DrawnBox[]; lines: DrawnLine[] } {
  const { cx, cy } = screenCentre(cam, view);
  const self = new Map(scene.pairs.filter((p) => p.self).map((p) => [p.a, p.count]));
  const placed = cloudOf(scene).map((node) => {
    const p = home.get(node.id)!, v = viewOf(p, cam), s = perspectiveScale(v[Z]), comp = textFloorScale(cam.zoom, s);
    // the front glass stands a half depth nearer than the middle plane: larger, and shifted outward from the screen's centre (FrameWriter.box)
    const sf = perspectiveScale(v[Z] + LOOK.depth * HALF * comp) * cam.zoom;
    const face = { x: cx + v[X] * sf, y: cy + v[Y] * sf, hw: BOX_W * HALF * comp * sf, hh: node.height * HALF * comp * sf };
    return { node, p, v, s, comp, face, sx: cx + v[X] * s * cam.zoom, sy: cy + v[Y] * s * cam.zoom, z: v[Z], w: BOX_W * comp * s * cam.zoom, h: node.height * comp * s * cam.zoom };
  });
  const typeDepths = placed.filter((b) => b.node.kind !== 'kind').map((b) => b.z);
  const zmax = typeDepths.length ? Math.max(...typeDepths) : 1, span = Math.max(zmax - (typeDepths.length ? Math.min(...typeDepths) : 0), 1);
  // counted from the nearest, so types that all stand at one depth, or the only one, count as near
  const depthShare = (z: number): number => 1 - clamp((zmax - z) / span, 0, 1);
  const boxes: DrawnBox[] = placed.map((b) => {
    const fade = LOOK.farOpacity + (LOOK.nearOpacity - LOOK.farOpacity) * depthShare(b.z);
    return {
      node: b.node, p: b.p, sx: b.sx, sy: b.sy, z: b.z, s: b.s, comp: b.comp, w: b.w, h: b.h, face: b.face,
      op: b.node.kind === 'kind' ? Math.max(fade, KIND_MIN_OPACITY) : fade,
      faces: faceColours(b.v, b.node.height, b.comp, b.node.kind === 'kind'), selfCount: self.get(b.node.id) ?? 0,
    };
  });
  const byId = new Map(boxes.map((b) => [b.node.id, b]));
  const lines: DrawnLine[] = [];
  for (const pair of scene.pairs) {
    const A = byId.get(pair.a), B = byId.get(pair.b);
    if (pair.self || !A || !B) continue;
    const dx = B.sx - A.sx, dy = B.sy - A.sy;
    // where the line, from the box's middle toward the other, leaves the front face as it is drawn (D2-4: cut at the middle plane's edge it ended
    // inside the drawn face by up to 3 px, away from the screen's centre); `ux`, `uy` point away from the box, as shares of the line's length
    const cut = (box: DrawnBox, ux: number, uy: number): number => {
      const f = box.face, tx = ux > 0 ? (f.x + f.hw - box.sx) / ux : ux < 0 ? (f.x - f.hw - box.sx) / ux : Infinity, ty = uy > 0 ? (f.y + f.hh - box.sy) / uy : uy < 0 ? (f.y - f.hh - box.sy) / uy : Infinity;
      return Math.max(0, Math.min(tx, ty));
    };
    const ta = cut(A, dx, dy), tb = cut(B, -dx, -dy), hidden = ta + tb >= 1;
    const x1 = A.sx + dx * ta, y1 = A.sy + dy * ta, x2 = B.sx - dx * tb, y2 = B.sy - dy * tb;
    const zMid = (A.z + B.z) * HALF, o = 1 - LOOK.lineFade + LOOK.lineFade * depthShare(zMid);
    const e1 = lerp3(A.p, B.p, shareInDepth(ta, A.z, B.z)), e2 = lerp3(A.p, B.p, shareInDepth(1 - tb, A.z, B.z));
    lines.push({
      // one shape for every line, with no copy of a smaller object: a space has thousands of them, made again at each step of the camera (Q-1121)
      key: pair.key, a: pair.a, b: pair.b, count: pair.count, link: pair.link,
      x1, y1, x2, y2, mx: (x1 + x2) * HALF, my: (y1 + y2) * HALF, op: o, labelOp: Math.max(o, LABEL_MIN_SHARE),
      labelScale: labelScaleAt(cam.zoom, zMid), hidden, e1, e2, z1: viewOf(e1, cam)[Z], z2: viewOf(e2, cam)[Z],
    });
  }
  return { boxes, lines };
}
