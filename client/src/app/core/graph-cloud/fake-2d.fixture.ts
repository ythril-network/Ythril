/**
 * A recording canvas 2D context for the client unit tests (Q-1118): jsdom has no 2D context (its `getContext('2d')` answers null), and the Data
 * model scene draws each box's face with one into a texture page. This one keeps every call with the state it ran under (font, fill style,
 * the canvas it draws on), so a spec reads which words were drawn, in what font and colour, and when they were drawn again, not which calls ran.
 *
 * `measureText` answers a fixed advance per character (`ADVANCE_PX` times the font's px size over 10), so a fitted name is truncated the same way
 * on every runner.
 */

/** The width a character takes at a 10 px font. */
export const ADVANCE_PX = 6;
const DEFAULT_FONT_PX = 10;
/** What a measured text reports of its font size above and below the baseline, and the bytes of one pixel of an image the fake hands out (r, g, b, a). */
const ASCENT_SHARE = 0.8, DESCENT_SHARE = 0.2, PIXEL_BYTES = 4;

/** One call on a 2D context: its name, its arguments, and the state it ran under. */
export interface Ctx2dCall { name: string; args: unknown[]; font: string; fillStyle: unknown; strokeStyle: unknown; canvas: unknown }

/** What every recording 2D context made by one `install2d` has been asked to do. */
export class Ctx2dRecord {
  readonly calls: Ctx2dCall[] = [];
  /** The canvases a 2D context was asked of, in order (a null answer included). */
  readonly canvases: unknown[] = [];
  /** Answer null for every 2D context asked from now on, as a browser out of canvas memory does. */
  refuse = false;

  /** The texts drawn with `fillText`, in order. */
  texts(): string[] { return this.calls.filter((c) => c.name === 'fillText').map((c) => String(c.args[0])); }
  /** How many times `text` was drawn. */
  drawsOf(text: string): number { return this.texts().filter((t) => t === text).length; }
  /** The calls of one name. */
  named(name: string): Ctx2dCall[] { return this.calls.filter((c) => c.name === name); }
}

const fontPx = (font: string): number => {
  const m = /(\d+(?:\.\d+)?)px/.exec(font);
  return m ? Number(m[1]) : DEFAULT_FONT_PX;
};

/** A 2D context recording into `rec`, drawing on `canvas`. */
export function fake2d(rec: Ctx2dRecord, canvas: unknown): CanvasRenderingContext2D {
  const state: Record<string, unknown> = { font: `${DEFAULT_FONT_PX}px sans-serif`, fillStyle: '#000000', strokeStyle: '#000000', globalAlpha: 1, lineWidth: 1, textAlign: 'start', textBaseline: 'alphabetic' };
  const stack: Record<string, unknown>[] = [];
  return new Proxy({}, {
    get(_t, name) {
      if (typeof name !== 'string') return undefined;
      if (name === 'canvas') return canvas;
      if (name in state) return state[name];
      return (...args: unknown[]) => {
        rec.calls.push({ name, args, font: String(state['font']), fillStyle: state['fillStyle'], strokeStyle: state['strokeStyle'], canvas });
        if (name === 'measureText') {
          const w = String(args[0]).length * ADVANCE_PX * fontPx(String(state['font'])) / DEFAULT_FONT_PX;
          return { width: w, actualBoundingBoxAscent: fontPx(String(state['font'])) * ASCENT_SHARE, actualBoundingBoxDescent: fontPx(String(state['font'])) * DESCENT_SHARE };
        }
        if (name === 'save') stack.push({ ...state });
        if (name === 'restore') Object.assign(state, stack.pop() ?? {});
        if (name === 'getImageData' || name === 'createImageData') return { data: new Uint8ClampedArray(PIXEL_BYTES), width: 1, height: 1 };
        return undefined;
      };
    },
    set(_t, name, value) {
      if (typeof name === 'string') state[name] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

/**
 * Make every canvas answer `getContext('2d')` with a recording context (one per canvas, kept), and `getContext('webgl2')` with `webgl2(canvas)`
 * when given (null otherwise); returns the record and the undo.
 */
export function install2d(webgl2?: (canvas: HTMLCanvasElement) => WebGL2RenderingContext | null): { rec: Ctx2dRecord; undo: () => void } {
  const rec = new Ctx2dRecord();
  const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
  const before = Object.getOwnPropertyDescriptor(proto, 'getContext');
  const own = new WeakMap<object, CanvasRenderingContext2D>();
  Object.defineProperty(proto, 'getContext', {
    configurable: true, writable: true,
    value(this: HTMLCanvasElement, id: string) {
      if (id === '2d') {
        rec.canvases.push(this);
        if (rec.refuse) return null;
        let c = own.get(this);
        if (!c) { c = fake2d(rec, this); own.set(this, c); }
        return c;
      }
      if (id === 'webgl2') return webgl2 ? webgl2(this) : null;
      return null;
    },
  });
  return { rec, undo: () => { if (before) Object.defineProperty(proto, 'getContext', before); else delete proto['getContext']; } };
}
