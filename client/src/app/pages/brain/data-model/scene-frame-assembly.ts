/**
 * The numbers the Data model scene hands its painter (Q-1118): at the end of each of the component's frames everything that is drawn, as the scene
 * stands now, is written into the painter's numeric frame (`scene-gl/frame-writer.ts`): the boxes far to near, with the face the atlas has for each
 * and its state bits, then each line's pieces (a crossfade's old path under its new one), its count and its electron. The pick reads the same frame.
 *
 * What it prevents: a box drawn at one opacity and picked at another. `opOf` is the one place a box's opacity is decided, for the frame, the pick
 * and the hook; and a face asked of the atlas for a box off the screen, which would take a cell from one on it. And a first picture that holds the
 * page while the faces of thousands of boxes are drawn: `readyFaces` draws them ahead of it, a slice a turn (Q-1121).
 */
import { computed } from '@angular/core';
import type { Vec3 } from './vec3';
import type { ThemeService } from '../../../core/theme.service';
import type { ActiveLanguage } from '../../../core/active-language';
import { KIND_TOKEN_NAME, kindIndexOfKey, readTokenColours, type Rgba } from '../../../core/graph-cloud/kind-palette';
import type { SceneModel, SceneNode } from './er-scene-model';
import { cloudOf, labelScaleAt, type Camera, type DrawnBox, type DrawnLine, type Viewport } from './scene-geometry';
import type { Focus } from './selection';
import { LOOK, OUTSIDE_BOX_SHARE, TYPE_MIN_OPACITY } from './look-defaults';
import { BOX_END, BOX_FOCUSED, BOX_HIT, BOX_HIT_CURRENT, BOX_HOVER, BOX_JOINED, BOX_KIND, BOX_SEL, BOX_UNDECLARED, LINE_HOVER, LINE_LIT, LINE_PULSE, LINE_SEL, pulseActive } from './scene-gl/scene-looks';
import type { SceneFrame } from './scene-gl/scene-frame';
import type { FaceAtlas, FaceContent, FaceEnv, FaceSlot } from './scene-gl/face-texture';
import type { PainterLifecycle } from './painter-lifecycle';
import { INVISIBLE_OPACITY, type BoxRow, type LineDraw } from './scene-types';
import type { PageTranslator } from '../../../core/page-translator';

/** The sheen on the front pane grows with the light, up to this strength. */
const SHEEN_BASE = 0.04, SHEEN_PER_LIGHT = 0.08, SHEEN_LIGHT_MAX = 1.5, SHEEN_STEPS = 100;
/** A line is never drawn thinner than this, px. */
const MIN_LINE_PX = 0.9;
/** Faces are rastered at the box's screen scale rounded up to this step, so text stays sharp when the camera is close. */
const RASTER_STEP = 0.5;
/** The kinds' tokens as the face atlas and the painter number the kinds: 1 facts, 2 chrono, 3 files (kind-palette.ts). */
const KIND_TOKENS = KIND_TOKEN_NAME.filter((n): n is string => n !== null);
/** A face is asked of the atlas for a box within this many box sizes of the view: its perspective plane may stand a little off its front rectangle. */
const FACE_VIEW_MARGIN = 0.6;
/**
 * How long one turn draws faces ahead of the first picture, ms. The browser may paint what a turn drew only after it, for up to twice as long again,
 * so a turn holds the page for about three times this.
 */
const FACE_SLICE_MS = 25;

/** What the frame is made from, which the scene owns. */
export interface FrameHost {
  readonly cam: () => Camera;
  readonly size: () => Viewport;
  readonly shown: () => SceneModel;
  readonly drawn: () => { readonly boxes: readonly DrawnBox[]; readonly lines: readonly DrawnLine[] };
  readonly lineDraws: () => readonly LineDraw[];
  readonly linesFarToNear: () => readonly LineDraw[];
  readonly focus: () => Focus | null;
  readonly hoverBox: () => string | null;
  readonly hoverPair: () => string | null;
  readonly marked: () => ReadonlySet<string>;
  readonly current: () => string | null;
  readonly focused: () => string | null;
  readonly canEdit: () => boolean;
  readonly noMotion: boolean;
  readonly media: { readonly forcedColours: boolean };
  readonly theme: Pick<ThemeService, 'themeEpoch'>;
  readonly language: Pick<ActiveLanguage, 'language'>;
  readonly say: PageTranslator;
  readonly pulseSince: number;
  readonly pulseStoppedAt: number;
  readonly hoverSince: number;
  labelOf(node: Pick<SceneNode, 'id' | 'kindKey'>): string;
  isFocusedLine(l: DrawnLine): boolean;
}

export class FrameAssembler {
  /** Each drawn box's index in the frame last built, by id. */
  readonly boxIndex = new Map<string, number>();
  readonly lineWidth = Math.max(LOOK.lineWidth, MIN_LINE_PX);
  private readonly sheen = Math.round((SHEEN_BASE + SHEEN_PER_LIGHT * Math.min(SHEEN_LIGHT_MAX, LOOK.lightStrength)) * SHEEN_STEPS) / SHEEN_STEPS;
  /** Each box's face content in the page's language, by node: built again when the words or the pencil right change. */
  readonly faceContents = computed(() => {
    this.host.language.language();
    const canEdit = this.host.canEdit(), kinds = this.kindColours(), out = new Map<SceneNode, FaceContent>();
    for (const n of cloudOf(this.host.shown())) out.set(n, this.contentOf(n, canEdit, kinds));
    return out;
  });
  /** The self-relationships of each type that has any: one map a scene, where a search of every pair for every box took 1.6 s on 2,000 types (Q-1121). */
  private readonly selfJoins = computed(() => new Map(this.host.shown().pairs.filter((p) => p.self).map((p) => [p.a, p.count] as const)));
  /** The kinds' colours in the theme, read again when the theme changes. */
  private readonly kindColours = computed(() => {
    this.host.theme.themeEpoch();
    const read = readTokenColours(KIND_TOKENS);
    return new Map(KIND_TOKENS.map((t, i) => [i + 1, read.get(t) ?? null] as const));
  });

  /** The boxes whose faces are drawn ahead of the first picture, and the atlas they go into: a new painter brings a new atlas, which has none of them. */
  private ahead: { readonly atlas: FaceAtlas; readonly rows: readonly BoxRow[]; next: number } | null = null;

  constructor(private readonly host: FrameHost, private readonly painting: PainterLifecycle) {}

  /**
   * Draw faces of the first picture ahead of it, for a slice of time a call; true once a call finds none left to draw. All calls are one frame to the
   * atlas, so no face drawn here pushes out another, and they go in `build`'s order, so the same boxes get a face.
   */
  readyFaces(): boolean {
    const atlas = this.painting.atlas;
    if (!atlas) return true;
    const until = performance.now() + FACE_SLICE_MS;
    if (this.ahead?.atlas !== atlas) {
      atlas.frame();
      this.ahead = { atlas, rows: this.farToNear(), next: 0 };
    }
    const ahead = this.ahead;
    if (ahead.next >= ahead.rows.length) return true;
    const faceOf = this.facesFrom(atlas);
    do faceOf(ahead.rows[ahead.next++]!); while (ahead.next < ahead.rows.length && performance.now() < until);
    return false;
  }

  /** What answers a box's face from `atlas` in one frame: null for a box not drawn or out of the view, which takes no cell from one on the screen. */
  private facesFrom(atlas: FaceAtlas): (r: BoxRow) => FaceSlot | null {
    // one env for the frame, its raster step set per box: the atlas reads it inside the call and keeps nothing of it
    const env = this.faceEnv(), contents = this.faceContents(), size = this.host.size();
    return (r) => {
      const content = contents.get(r.b.node);
      if (!content || r.op < INVISIBLE_OPACITY || !this.inView(r.b, size)) return null;
      env.rasterStep = this.rasterStep(r.b);
      return atlas.face(content, env);
    };
  }

  private farToNear(): BoxRow[] { return this.boxRows().sort((p, q) => p.b.z - q.b.z); }

  isCore(id: string): boolean { return this.host.focus()?.core.has(id) ?? false; }

  /** A box's look opacity: its depth fade, less outside a selection's neighbourhood (a box at nothing is faded out of sight). */
  private fadeOf(b: DrawnBox): number {
    const f = this.host.focus();
    return f && !f.near.has(b.node.id) ? b.op * OUTSIDE_BOX_SHARE : b.op;
  }

  /** The opacity a box is drawn and picked at: its look opacity, but a type box is never drawn under TYPE_MIN_OPACITY, so none of the space is missing (B4). */
  opOf(b: DrawnBox): number {
    const o = this.fadeOf(b);
    return b.node.kind === 'kind' ? o : Math.max(o, TYPE_MIN_OPACITY);
  }

  /** Each drawn box with its state bits and its rest opacity, far to near. */
  boxRows(): BoxRow[] {
    const hoverBox = this.host.hoverBox(), pair = this.host.hoverPair(), marked = this.host.marked(), current = this.host.current(), focused = this.host.focused();
    const ends = new Set<string>(), joined = new Set<string>();
    // a box is joined to the hovered one by a line drawn now: two boxes that touch draw no line between them
    for (const v of this.host.lineDraws()) {
      if (v.hidden || !v.pts) continue;
      const l = v.line;
      if (pair !== null && l.key === pair) { ends.add(l.a); ends.add(l.b); }
      if (hoverBox !== null && (l.a === hoverBox || l.b === hoverBox)) { joined.add(l.a); joined.add(l.b); }
    }
    joined.delete(hoverBox ?? '');
    return this.host.drawn().boxes.map((b) => {
      const n = b.node, id = n.id;
      let state = 0;
      if (this.isCore(id)) state |= BOX_SEL;
      if (ends.has(id)) state |= BOX_END;
      if (marked.has(id)) state |= BOX_HIT;
      if (current === id) state |= BOX_HIT_CURRENT;
      if (focused === id) state |= BOX_FOCUSED;
      if (hoverBox === id) state |= BOX_HOVER;
      else if (joined.has(id)) state |= BOX_JOINED;
      if ((n.kind === 'type' && !n.declared) || n.kind === 'endpoint') state |= BOX_UNDECLARED;
      if (n.kind === 'kind') state |= BOX_KIND;
      return { b, state, op: this.opOf(b) };
    });
  }

  /** A line's state bits now. */
  lineState(l: DrawnLine, now: number): number {
    const hoverBox = this.host.hoverBox();
    let state = 0;
    if (this.host.isFocusedLine(l)) state |= LINE_SEL;
    if (this.host.hoverPair() === l.key) state |= LINE_HOVER;
    else if (hoverBox !== null && (l.a === hoverBox || l.b === hoverBox)) state |= LINE_LIT;
    const f = this.host.focus();
    if (f && pulseActive(now, this.host.pulseSince, this.host.pulseStoppedAt, this.host.noMotion) && (f.core.has(l.a) || f.core.has(l.b))) state |= LINE_PULSE;
    return state;
  }

  /**
   * Write the frame as everything stands at `now`: the boxes far to near (with their faces from the atlas when `faces`), then each line's pieces
   * (a crossfade's old path under its new one), counts and electrons.
   */
  build(now: number, faces: boolean): void {
    const host = this.host, f = this.painting.frame, w = this.painting.writer, cam = host.cam(), size = host.size();
    w.begin(f, cam, size);
    f.now = now;
    f.reduced = host.noMotion;
    f.forcedColours = host.media.forcedColours;
    f.pulseSince = host.noMotion ? Number.NaN : host.pulseSince;
    f.pulseStoppedAt = host.pulseStoppedAt;
    f.hoverSince = host.hoverSince;
    f.sheen = this.sheen;
    f.themeEpoch = host.theme.themeEpoch();
    const atlas = faces ? this.painting.atlas : null;
    atlas?.frame();
    const faceOf = atlas ? this.facesFrom(atlas) : null;
    this.boxIndex.clear();
    for (const r of this.farToNear()) {
      const n = r.b.node;
      this.boxIndex.set(n.id, w.box(f, r.b, n.id, r.state, kindIndexOfKey(n.kindKey), r.op, faceOf?.(r) ?? null));
    }
    for (const v of host.linesFarToNear()) {
      if (v.hidden || !v.pts) continue;
      const i = f.line(v.line.key, this.lineState(v.line, now), kindIndexOfKey(v.line.link));
      if (v.from && v.k < 1) this.writePath(f, i, v.from, v.op * (1 - v.k));
      this.writePath(f, i, v.pts, v.op * v.k);
      if (v.count) w.count(f, i, v.count.p, v.line.count, labelScaleAt(cam.zoom, v.count.z), v.op * v.k, v.count.to);
      if (v.electron) w.electron(f, v.electron);
    }
    f.pages = atlas?.pages() ?? f.pages;
    w.end(f);
  }

  private writePath(f: SceneFrame, line: number, pts: readonly Vec3[], opacity: number): void {
    for (let j = 0; j + 1 < pts.length; j++) this.painting.writer.segment(f, line, pts[j]!, pts[j + 1]!, this.lineWidth, opacity);
  }

  /** What a face is shown under, but its raster step (each box's own). */
  private faceEnv(): { -readonly [K in keyof FaceEnv]: FaceEnv[K] } {
    const host = this.host;
    return { language: host.language.language(), ratio: this.painting.ratio(), rasterStep: 1, themeEpoch: host.theme.themeEpoch(), forcedColours: host.media.forcedColours, canEdit: host.canEdit() };
  }

  /** Whether box `b` is within the view, with room for the front face standing nearer the viewer than the box's middle plane. */
  private inView(b: DrawnBox, size: Viewport): boolean {
    const hw = b.w * FACE_VIEW_MARGIN, hh = b.h * FACE_VIEW_MARGIN;
    return b.sx + hw >= 0 && b.sx - hw <= size.width && b.sy + hh >= 0 && b.sy - hh <= size.height;
  }

  /** The raster step of a box's face: its scale on the screen, rounded up to RASTER_STEP, never under 1. */
  private rasterStep(b: DrawnBox): number {
    const scale = b.comp * b.s * this.host.cam().zoom;
    return Math.max(1, Math.ceil(scale / RASTER_STEP) * RASTER_STEP);
  }

  /** A box's face content in the page's language: its name, count, self-join count, rows, more line, pencil and note. */
  private contentOf(n: SceneNode, canEdit: boolean, kinds: ReadonlyMap<number, Rgba | null>): FaceContent {
    const host = this.host, selfJoin = this.selfJoins().get(n.id) ?? 0;
    const note = n.kind === 'kind' ? { text: host.say('brain.dataModel.linkedRecords'), warn: false }
      : !n.props.length ? { text: host.say(n.declared ? 'brain.dataModel.noProps' : 'brain.dataModel.notDeclared'), warn: !n.declared } : null;
    return {
      id: n.id, name: host.labelOf(n), count: n.count, selfJoin,
      rows: n.props.map((r) => ({ name: r.name, type: r.type ?? null, required: r.required, enumMark: r.enumValues ? host.say('brain.dataModel.enumMark') : null })),
      more: n.more ? host.say('brain.dataModel.more', { count: n.more }) : null,
      pencil: canEdit && n.kind === 'type', declared: n.declared, note,
      kindColour: n.kindKey ? kinds.get(kindIndexOfKey(n.kindKey)) ?? null : null, height: n.height,
    };
  }
}
