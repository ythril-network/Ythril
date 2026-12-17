/**
 * The Data model scene's painter, from the lazy chunk to the unavailable state (Q-1118): the canvas the painter is made on, the face atlas, the
 * frame with its writer and its pick (all made from the chunk once it is loaded, `scene-gl/scene-gl-modules.ts`), the wait for that chunk, the
 * state that says why nothing is drawn (with Retry, which draws on a new canvas) and the read of a GL out-of-memory error.
 *
 * What it prevents: a blank or frozen canvas. A chunk that does not load or never arrives, no WebGL2, a lost context, a throw in a draw, a null 2D
 * context and a GL out-of-memory error each end in the unavailable state with Retry; and a painter or atlas that will not release is told to the
 * console once, never left to hide the next failure.
 */
import { signal, type ElementRef } from '@angular/core';
import { WebGl2UnavailableError, clampedPixelRatio } from '../../../core/webgl2/gl-kit';
import type { Webgl2Unavailable } from '../../../core/webgl2/unavailable-state.component';
import { WAIT_GIVE_UP_MS } from '../../../core/wait-give-up';
import type { Viewport } from './scene-geometry';
import type { SceneFrame } from './scene-gl/scene-frame';
import type { ScenePainter } from './scene-gl/painter';
import type { FaceAtlas } from './scene-gl/face-texture';
import type { ScenePick } from './scene-gl/pick';
import type { FrameWriter } from './scene-gl/frame-writer';
import { loadSceneGl, sceneGlNow, type SceneGlModules } from './scene-gl/scene-gl-modules';
import { UNMEASURED } from './scene-types';

/** The GL out-of-memory error is read only once the scene is still (a read is a round trip to the GPU process). */
const GL_OUT_OF_MEMORY = 0x0505;
/** A GL context keeps one error flag for each kind of error; reading this many clears them all. */
const GL_ERROR_FLAGS = 6, GL_NO_ERROR = 0;
/** What an error says, for the console. */
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** What the painter's lifecycle asks of the scene that owns it. */
export interface PainterHost {
  /** Set when the scene is destroyed: nothing is started after it. */
  readonly destroyed: boolean;
  readonly size: () => Viewport;
  readonly sceneEl: () => ElementRef<HTMLElement>;
  kick(): void;
  /** The frame, its writer and its pick are made: the test hook is written again. */
  adopted(): void;
  /** The scene cannot draw: what is held and the crossfade go. */
  letGoOfHeld(): void;
  clearHover(): void;
}

export class PainterLifecycle {
  /** The canvas generations: Retry draws on a new element. */
  readonly canvasGen = signal<readonly number[]>([0]);
  /** Why the scene cannot draw, or null while it draws. */
  readonly unavailable = signal<Webgl2Unavailable | null>(null);
  /** The painter has begun (a scene started once the modules were loaded has, at its first turn): until then the scene says it is loading. */
  readonly drawing = signal(sceneGlNow() !== null);
  painter: ScenePainter | null = null;
  atlas: FaceAtlas | null = null;
  paintedOn: HTMLCanvasElement | null = null;
  /** The frame, its writer and the pick: made from the lazy chunk (scene-gl-modules.ts) as soon as it is loaded; null until then, when nothing is drawn or picked. */
  gl: { readonly frame: SceneFrame; readonly writer: FrameWriter; readonly pick: ScenePick } | null = null;
  /** The device pixel ratio and the size the painter's canvas was last sized for. */
  private paintedRatio = 0;
  paintedSize: Viewport = UNMEASURED;
  /** The timer that gives up on the lazy chunk, while a load is waited for. */
  private giveUp: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: PainterHost) {}

  get frame(): SceneFrame { return this.glNow().frame; }
  get writer(): FrameWriter { return this.glNow().writer; }
  get pick(): ScenePick { return this.glNow().pick; }
  private glNow(): NonNullable<typeof this.gl> {
    if (!this.gl) throw new Error('the scene frame is read before the scene modules are loaded');
    return this.gl;
  }
  adopt(m: SceneGlModules): void {
    this.gl ??= { frame: m.createSceneFrame(), writer: new m.FrameWriter(), pick: new m.ScenePick() };
    this.host.adopted();
  }

  /** The device pixel ratio the canvas is drawn at (capped, as the painter caps it). */
  ratio(): number { return clampedPixelRatio(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1); }

  /** The painter's canvas is sized for the scene's size and the ratio now: at the start, at a resize and when the ratio changed at one size (a window moved to another screen). */
  size(): void {
    const ratio = this.ratio();
    this.painter?.resize(this.host.size(), ratio);
    this.paintedRatio = ratio;
    this.paintedSize = this.host.size();
  }

  /** The canvas is sized for the ratio of this frame: a window moved to a screen of another ratio keeps its size, so no resize says so. */
  sizeForRatio(): void { if (this.ratio() !== this.paintedRatio) this.size(); }

  /** Make the painter and the face atlas on `canvas`; a browser that cannot draw shows the unavailable state. */
  start(canvas: HTMLCanvasElement): void {
    this.stop();
    this.paintedOn = canvas;
    const modules = sceneGlNow();
    if (modules) { this.begin(canvas, modules); return; }
    // the painter and the face atlas are a lazy chunk (scene-gl-modules.ts): the canvas waits for it, unless it was left, Retried or the scene went;
    // a load that never settles is given up on after the wait every other read gives up after, and a rejected one at once
    // (a load that settles after the give-up, which left the canvas in `paintedOn`, starts nothing and tells nothing: the unavailable state stands)
    const waiting = (): boolean => !this.host.destroyed && this.paintedOn === canvas && !this.painter && this.unavailable() === null;
    const timer = setTimeout(() => {
      if (this.giveUp === timer) this.giveUp = null;
      if (waiting()) this.showUnavailable('loadFailed', new Error('the scene\'s graphics code did not arrive in time'));
    }, WAIT_GIVE_UP_MS);
    this.giveUp = timer;
    const settled = (): void => { clearTimeout(timer); if (this.giveUp === timer) this.giveUp = null; };
    loadSceneGl().then(
      (m) => { settled(); if (waiting()) this.begin(canvas, m); },
      (e: unknown) => { settled(); if (waiting()) this.showUnavailable('loadFailed', e); },
    );
  }

  private begin(canvas: HTMLCanvasElement, modules: SceneGlModules): void {
    try {
      this.adopt(modules);
      this.painter = modules.createScenePainter(canvas, () => this.showUnavailable('lost'));
      this.size();
      this.atlas = modules.createFaceAtlas(() => this.host.kick());
    } catch (e) {
      this.showUnavailable(this.why(e), e);
      return;
    }
    this.drawing.set(true);
    this.host.kick();
  }

  stop(): void {
    const p = this.painter, a = this.atlas;
    this.painter = null;
    this.atlas = null;
    this.drawing.set(false);
    if (this.giveUp !== null) { clearTimeout(this.giveUp); this.giveUp = null; }
    // the painter is dropped whatever it says, and what it says is told once
    try { p?.dispose(); } catch (e) { console.warn(`The Data model scene's painter did not release cleanly: ${messageOf(e)}`); }
    try { a?.dispose(); } catch (e) { console.warn(`The Data model scene's face atlas did not release cleanly: ${messageOf(e)}`); }
  }

  /**
   * Which state a failure inside the painter, the atlas or a draw shows: "no WebGL2" only where the canvas gave no context or the GPU would not
   * build the shaders; a lost context is "lost" (an object it would not make, as a lost context answers); everything else (a null 2D context, a
   * throw in a draw) is "failed".
   */
  why(e: unknown): Webgl2Unavailable {
    if (e instanceof WebGl2UnavailableError && (e.reason === 'no-context' || e.reason === 'shader')) return 'noContext';
    const gl = this.paintedOn?.getContext('webgl2') as WebGL2RenderingContext | null | undefined;
    return typeof gl?.isContextLost === 'function' && gl.isContextLost() ? 'lost' : 'failed';
  }

  /**
   * The scene cannot draw: what is held and the crossfade go, the painter is let go, and the state says why with Retry. An error that caused it
   * (the browser's refusal, a throw in a draw, a chunk that did not load) is told to the console once; a lost context says so itself.
   */
  showUnavailable(why: Webgl2Unavailable, error?: unknown): void {
    this.host.letGoOfHeld();
    this.stop();
    this.host.clearHover();
    this.unavailable.set(why);
    if (error !== undefined) console.warn(`The Data model scene cannot draw: ${messageOf(error)}`);
  }

  /** Retry: a new canvas element (a lost one answers with its dead context), the state goes, and focus goes to the scene host. */
  retry(): void {
    this.unavailable.set(null);
    this.paintedOn = null;
    const gen = this.canvasGen();
    this.canvasGen.set([(gen[0] ?? 0) + 1]);
    this.host.sceneEl().nativeElement.focus({ preventScroll: true });
  }

  /** A GL out-of-memory error leaves the picture incomplete: shown as the failed state (the Graph tab's frame pattern). Every error flag is read, an earlier one hides none. */
  checkMemory(): void {
    const gl = this.paintedOn?.getContext('webgl2') as WebGL2RenderingContext | null | undefined;
    if (typeof gl?.getError !== 'function') return;
    for (let i = 0; i < GL_ERROR_FLAGS; i++) {
      const err = gl.getError();
      if (err === GL_NO_ERROR) return;
      if (err === GL_OUT_OF_MEMORY) { this.showUnavailable('failed', new Error('the graphics memory ran out')); return; }
    }
  }
}
