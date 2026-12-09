/**
 * The Graph tab's pointer, wheel and keyboard input on the cloud's canvas (bundle-441: moved out of `GraphCloudComponent`, which the
 * code-size ratchet holds at its limit, along the seam between reading the input and acting on it).
 *
 * It turns raw events into the tab's acts: a hover, a camera moved by hand, a click with how far it travelled, a fit, Enter on the hovered dot
 * and "/" to search. It keeps the state only input needs (the pointers held down, the pinch's gap); the camera, the picture and the pick stay
 * the tab's, reached through {@link CloudInputHost}.
 *
 * ## What it prevents
 *
 * - A drag read as a click: the farthest a press went from its start is kept, so a drag that comes back near its start is still a drag, and a
 *   press that moved past `CLICK_SLOP_PX` asks for no dot.
 * - A pinch, or a press of any button but the primary one, read as a click: neither picks nor clears a pick, a chorded press (right down, left
 *   down, both up) neither.
 * - A press left behind: a pointer cancelled, or whose capture the browser took away (the tab hidden under a finger), is lifted, so the next
 *   finger is not read as a pinch.
 * - A "/" typed into a text field taken as the jump to search (`isSearchKey`, G5).
 * - A listener that outlives the tab: `attach` answers the one function that removes every listener it added.
 */
import { orbit, pan, zoom, type OrbitCamera } from '../../core/graph-cloud/camera';
import { CLICK_SLOP_PX, NO_PICK } from '../../core/graph-cloud/selection';
import { isSearchKey } from '../../core/text-field';

/** Radians of orbit per CSS pixel dragged, the zoom per wheel delta unit, and the keyboard's steps (mockup C). */
const ORBIT_PER_PX = 0.006;
const ZOOM_PER_WHEEL = 0.0012;
const KEY_ORBIT = 0.06;
const KEY_ZOOM = 0.85;
/** The pointer button that pans (the secondary one), as Shift with the primary does. */
const PAN_BUTTON = 2;
/** Only the primary button picks and clears a pick; the secondary one pans, and two pointers down are a pinch. */
const PRIMARY_BUTTON = 0;
const PINCH_POINTERS = 2;

/** What the input acts on: the tab that owns the camera, the picture and the pick. */
export interface CloudInputHost {
  canvas(): HTMLCanvasElement;
  /** The record drawn under the canvas point, or `NO_PICK`; `NO_PICK` with no picture. */
  pickAt(x: number, y: number): number;
  /** Whether a picture is drawn: a press released without one is no click. */
  hasPicture(): boolean;
  /** The pointer is over dot `index` (or `NO_PICK`) at `x`, `y`; NaN for both when it left the canvas. */
  hover(index: number, x: number, y: number): void;
  /** The reader moved the camera by hand: a flight under way ends, and a streamed layout step no longer fits it back. */
  moveByHand(to: (camera: OrbitCamera) => OrbitCamera): void;
  /** A press lifted: the dot under it (or `NO_PICK`), how far it travelled, and where it was lifted (for the line under it). */
  click(hit: number, travel: number, x: number, y: number): void;
  /** The stage's height in CSS pixels, which a pan is scaled by. */
  height(): number;
  /** "0": frame the pick, the matches or the whole. */
  fit(): void;
  /** Enter: pick the hovered dot, if any. */
  enter(): void;
  /** "/": the focus to the search field. */
  toSearch(): void;
  /** The tab's element: an Escape is the tab's when it went to something inside it. */
  tab(): HTMLElement;
  /** Escape that is the tab's: clear the pick; answers whether it did, which makes the key handled. */
  escape(target: Element | null): boolean;
}

interface Press { x: number; y: number; lastX: number; lastY: number; pans: boolean; primary: boolean; far: number; }

/** The canvas's input for one tab: `attach` it once the canvas exists, `reset` it when the cloud goes. */
export class CloudInput {
  private readonly presses = new Map<number, Press>();
  /** The gap between the two pointers last seen, while a pinch is under way. */
  private pinch = 0;
  /** Set from the second pointer down until every pointer is lifted. */
  private pinched = false;

  constructor(private readonly host: CloudInputHost) {}

  /** Adds the canvas's listeners; answers the function that removes them all. */
  attach(): () => void {
    const canvas = this.host.canvas(), offs: Array<() => void> = [];
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions): void => {
      canvas.addEventListener(type, fn as EventListener, options);
      offs.push(() => canvas.removeEventListener(type, fn as EventListener, options));
    };
    on('contextmenu', (e) => e.preventDefault());
    on('pointerdown', (e) => this.onDown(e));
    on('pointermove', (e) => this.onMove(e));
    on('pointerup', (e) => this.onUp(e));
    on('pointercancel', (e) => this.lift(e));
    on('lostpointercapture', (e) => this.lift(e));
    on('pointerleave', () => this.host.hover(NO_PICK, Number.NaN, Number.NaN));
    on('wheel', (e) => { e.preventDefault(); this.host.moveByHand((c) => zoom(c, Math.exp(e.deltaY * ZOOM_PER_WHEEL))); }, { passive: false });
    on('keydown', (e) => this.onKey(e));
    // Escape is heard on the document, so it clears the pick with the focus in the record panel, on the canvas, or fallen to the page body
    const escape = (e: KeyboardEvent): void => this.onEscape(e);
    document.addEventListener('keydown', escape);
    offs.push(() => document.removeEventListener('keydown', escape));
    return () => { for (const off of offs) off(); };
  }

  /** Escape anywhere in the tab but a text field or an open editor or dialog is the tab's. */
  private onEscape(e: KeyboardEvent): void {
    // a control inside the tab that took Escape for itself (a dialog's close) has said so; its Escape is not the pick's
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    // the key is the tab's when it went to something inside it, or to the page body (where the focus falls after a click on plain text) while the tab is shown
    const target = e.target instanceof Element ? e.target : null, tab = this.host.tab();
    const shown = tab.isConnected && !tab.closest('[hidden]');
    if (!shown || !(target === document.body || (target && tab.contains(target)))) return;
    // an open editor (the entity popup) or any modal dialog owns Escape, whichever element holds the focus: with the focus fallen to the body
    // (a click on plain text in the popup) the key reaches this listener, and clearing the pick would destroy the panel and the popup's unsaved edit
    if (tab.querySelector('app-entry-popup') || document.querySelector('[aria-modal="true"]')) return;
    if (this.host.escape(target)) e.preventDefault();
  }

  /** The cloud went: no pointer is held, no pinch is under way. */
  reset(): void {
    this.presses.clear();
    this.pinch = 0;
    this.pinched = false;
  }

  private local(e: MouseEvent): [number, number] {
    const box = this.host.canvas().getBoundingClientRect();
    return [e.clientX - box.left, e.clientY - box.top];
  }

  /** The pointer's id; an event without one (a mouse in a test) is pointer 0. */
  private pointerOf(e: PointerEvent): number {
    return (e as { pointerId?: number }).pointerId ?? 0;
  }

  /** The gap between the two pointers held down. */
  private spread(): number {
    const [a, b] = [...this.presses.values()];
    return Math.hypot(a.lastX - b.lastX, a.lastY - b.lastY);
  }

  /** A pointer is up or cancelled; the last one lifted ends a pinch. */
  private lift(e: PointerEvent): void {
    this.presses.delete(this.pointerOf(e));
    this.pinch = 0;
    if (this.presses.size === 0) this.pinched = false;
  }

  private onDown(e: PointerEvent): void {
    const [x, y] = this.local(e);
    const id = this.pointerOf(e);
    this.presses.set(id, { x, y, lastX: x, lastY: y, pans: e.button === PAN_BUTTON || e.shiftKey, primary: e.button === PRIMARY_BUTTON, far: 0 });
    if (this.presses.size === PINCH_POINTERS) { this.pinched = true; this.pinch = this.spread(); }
    this.host.canvas().setPointerCapture?.(id);
  }

  private onMove(e: PointerEvent): void {
    const [x, y] = this.local(e);
    const p = this.presses.get(this.pointerOf(e));
    if (!p) { this.host.hover(this.host.pickAt(x, y), x, y); return; }
    const dx = x - p.lastX, dy = y - p.lastY;
    p.lastX = x; p.lastY = y;
    if (this.presses.size === PINCH_POINTERS) {
      const gap = this.spread(), was = this.pinch;
      this.host.moveByHand((c) => (was > 0 && gap > 0 ? zoom(c, was / gap) : c));
      this.pinch = gap;
      return;
    }
    // how far the pointer went from the press, at the farthest: a drag that comes back near its start is still a drag
    p.far = Math.max(p.far, Math.hypot(x - p.x, y - p.y));
    if (p.far < CLICK_SLOP_PX) return;
    this.host.moveByHand((c) => (p.pans ? pan(c, dx, dy, this.host.height()) : orbit(c, -dx * ORBIT_PER_PX, -dy * ORBIT_PER_PX)));
  }

  private onUp(e: PointerEvent): void {
    const p = this.presses.get(this.pointerOf(e));
    const pinching = this.pinched;
    this.lift(e);
    // the lifting of a pinch, and a press of any button but the primary one, is no click: it neither picks nor clears a pick; a chorded press
    // (right down, left down, both up) ends with a primary pointerup on a press that began with the right button, and is no click either
    if (!p || pinching || !p.primary || e.button !== PRIMARY_BUTTON || !this.host.hasPicture()) return;
    const [x, y] = this.local(e);
    const travel = Math.max(p.far, Math.hypot(x - p.x, y - p.y));
    // the reducer tells a click from a drag and a pick from a clear; a drag does not ask which dot it ended on
    this.host.click(travel < CLICK_SLOP_PX ? this.host.pickAt(x, y) : NO_PICK, travel, x, y);
  }

  private onKey(e: KeyboardEvent): void {
    // "/" goes to search, as on GitHub; isSearchKey leaves a "/" typed into a text field to the field (G5)
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (isSearchKey({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, target })) {
      e.preventDefault();
      this.host.toSearch();
      return;
    }
    // a key that moves the camera marks it moved, so a streamed layout step does not fit it back (as a drag or the wheel do)
    const move = (to: (c: OrbitCamera) => OrbitCamera) => (): void => this.host.moveByHand(to);
    const keys: Record<string, () => void> = {
      ArrowLeft: move((c) => orbit(c, -KEY_ORBIT, 0)),
      ArrowRight: move((c) => orbit(c, KEY_ORBIT, 0)),
      ArrowUp: move((c) => orbit(c, 0, -KEY_ORBIT)),
      ArrowDown: move((c) => orbit(c, 0, KEY_ORBIT)),
      '+': move((c) => zoom(c, KEY_ZOOM)),
      '=': move((c) => zoom(c, KEY_ZOOM)),
      '-': move((c) => zoom(c, 1 / KEY_ZOOM)),
      // 0 flies to the fit and replaces the flight under way by its own
      '0': () => this.host.fit(),
      Enter: () => this.host.enter(),
    };
    const act = keys[e.key];
    if (!act) return;
    e.preventDefault();
    act();
  }
}
