/**
 * A fake WebGL2 context for the client unit tests, which run in jsdom with no GPU: it records every call and keeps what each buffer holds and
 * which buffer each attribute of each vertex array reads, so a spec reads what the renderer would draw, not which calls it made. Shared by the
 * renderer's spec, the Graph tab's and the Data model scene's (Q-1118).
 *
 * Besides the Graph tab's calls it keeps what the scene painter uses: instanced draws and each attribute's divisor, textures and what was
 * uploaded into them, the last value set on each uniform (by the name its location was asked for), and extensions, which answer null unless a
 * spec puts one in `extensions` (a browser may answer null for any of them). `log` holds every call's name in order, and a name in `throwOn`
 * throws when it is called, as a driver's failure inside a draw does.
 */

export type GlKind = 'Buffer' | 'Program' | 'Shader' | 'VertexArray' | 'Texture';
export const GL_KINDS: readonly GlKind[] = ['Buffer', 'Program', 'Shader', 'VertexArray', 'Texture'];
/** Where `bufferSubData` takes its data, and `drawArrays` its count. */
const THIRD_ARG = 2;
/** Where `drawArraysInstanced` and `drawElementsInstanced` take their instance count. */
const FOURTH_ARG = 3;
/** Where `drawElementsInstanced` takes its instance count (mode, count, type, offset, instance count). */
const INSTANCE_COUNT_ARG = 4;
/** Where `texImage2D` takes its source in the six-argument form (target, level, internal format, format, type, source). */
const TEX_SOURCE_ARG = 5;

/** The calls kept with their arguments in `stateCalls`: the depth, colour-write and blend state, the clear, the uniforms a pass is told, and the draws. */
const STATE_CALLS: ReadonlySet<string> = new Set(['enable', 'disable', 'depthMask', 'depthFunc', 'colorMask', 'clear', 'uniform1f', 'drawArraysInstanced']);

/** One draw: its mode, vertex count, vertex array, and instance count (1 for a draw that is not instanced). */
export interface GlDraw { mode: number; count: number; vao: object | null; instances: number; program: object | null }

/** What a fake WebGL2 context has been asked to do and holds now. */
export class GlRecord {
  readonly made = new Map<GlKind, object[]>(GL_KINDS.map((k) => [k, []]));
  readonly deleted = new Map<GlKind, object[]>(GL_KINDS.map((k) => [k, []]));
  readonly contents = new Map<object, Float32Array>();
  readonly attributes = new Map<object | null, Map<number, object | null>>();
  /** Each vertex array's attribute divisors (`vertexAttribDivisor`): 1 reads one value per instance. */
  readonly divisors = new Map<object | null, Map<number, number>>();
  readonly draws: GlDraw[] = [];
  readonly viewports: number[][] = [];
  /** The last value set on each uniform, by the name its location was asked for. */
  readonly uniforms = new Map<string, unknown[]>();
  /** What each texture was last given by `texImage2D` (its source, or its width and height) and how many `texSubImage2D` it took. */
  readonly textures = new Map<object, { source: unknown; subUploads: number }>();
  /** The extensions the context answers; every other name answers null. */
  readonly extensions = new Map<string, unknown>();
  /** The names asked of `getExtension`, in order. */
  readonly extensionAsks: string[] = [];
  /** Every call, by name, in order. */
  readonly log: string[] = [];
  /** The calls that set the pipeline's state or draw, with their arguments, in order: what a spec reads to see that a pass runs its states in order. */
  readonly stateCalls: { name: string; args: unknown[] }[] = [];
  /** Method names that throw when called. */
  readonly throwOn = new Set<string>();
  /** Method names that answer null (a `create*` of a context that was lost, or is out of memory). */
  readonly nullOn = new Set<string>();
  /** What `getError` answers, one per call, then 0 (NO_ERROR) once they are read. */
  readonly errors: number[] = [];
  /** What `isContextLost` answers. */
  lost = false;
  /** What `getParameter` answers, by the enum's name (`MAX_TEXTURE_SIZE` 4096 unless a spec sets it). */
  readonly parameters = new Map<string, unknown>([['MAX_TEXTURE_SIZE', 4096]]);
  compiles = true;
  private buffer: object | null = null;
  private vao: object | null = null;
  private program: object | null = null;
  private texture: object | null = null;
  /** The enum names by value, filled by `fakeGl`. */
  readonly enumNames = new Map<number, string>();

  call(name: string, args: unknown[]): unknown {
    this.log.push(name);
    if (STATE_CALLS.has(name)) this.stateCalls.push({ name, args });
    if (this.throwOn.has(name)) throw new Error(`fake: ${name} failed`);
    if (this.nullOn.has(name)) return null;
    const made = /^create(Buffer|Program|Shader|VertexArray|Texture)$/.exec(name);
    if (made) { const o = { kind: made[1], n: this.made.get(made[1] as GlKind)?.length }; this.made.get(made[1] as GlKind)?.push(o); return o; }
    const gone = /^delete(Buffer|Program|Shader|VertexArray|Texture)$/.exec(name);
    if (gone) { if (args[0]) this.deleted.get(gone[1] as GlKind)?.push(args[0] as object); return undefined; }
    const uniform = /^uniform(\d)([fi])v?$|^uniformMatrix\dfv$/.exec(name);
    if (uniform) { const loc = args[0] as { name?: string } | null; if (loc?.name) this.uniforms.set(loc.name, args.slice(1)); return undefined; }
    switch (name) {
      case 'bindBuffer': this.buffer = args[1] as object | null; return undefined;
      case 'bindVertexArray': this.vao = args[0] as object | null; return undefined;
      case 'useProgram': this.program = args[0] as object | null; return undefined;
      case 'bindTexture': this.texture = args[1] as object | null; return undefined;
      case 'bufferData': if (this.buffer) this.contents.set(this.buffer, typeof args[1] === 'number' ? new Float32Array((args[1] as number) / Float32Array.BYTES_PER_ELEMENT) : Float32Array.from(args[1] as ArrayLike<number>)); return undefined;
      case 'bufferSubData': if (this.buffer) this.contents.get(this.buffer)?.set(args[THIRD_ARG] as ArrayLike<number>, (args[1] as number) / Float32Array.BYTES_PER_ELEMENT); return undefined;
      case 'vertexAttribPointer': {
        const forVao = this.attributes.get(this.vao) ?? new Map<number, object | null>();
        forVao.set(args[0] as number, this.buffer);
        this.attributes.set(this.vao, forVao);
        return undefined;
      }
      case 'vertexAttribDivisor': {
        const forVao = this.divisors.get(this.vao) ?? new Map<number, number>();
        forVao.set(args[0] as number, args[1] as number);
        this.divisors.set(this.vao, forVao);
        return undefined;
      }
      case 'texImage2D': if (this.texture) this.textures.set(this.texture, { source: args.length === TEX_SOURCE_ARG + 1 ? args[TEX_SOURCE_ARG] : args.slice(THIRD_ARG + 1), subUploads: 0 }); return undefined;
      case 'texSubImage2D': { const t = this.texture ? this.textures.get(this.texture) : undefined; if (t) t.subUploads++; return undefined; }
      case 'drawArrays': this.draws.push({ mode: args[0] as number, count: args[THIRD_ARG] as number, vao: this.vao, instances: 1, program: this.program }); return undefined;
      case 'drawArraysInstanced': this.draws.push({ mode: args[0] as number, count: args[THIRD_ARG] as number, vao: this.vao, instances: args[FOURTH_ARG] as number, program: this.program }); return undefined;
      case 'drawElementsInstanced': this.draws.push({ mode: args[0] as number, count: args[1] as number, vao: this.vao, instances: args[INSTANCE_COUNT_ARG] as number, program: this.program }); return undefined;
      case 'viewport': this.viewports.push(args as number[]); return undefined;
      case 'getShaderParameter': case 'getProgramParameter': return this.compiles;
      case 'getShaderInfoLog': case 'getProgramInfoLog': return 'fake: does not compile';
      case 'getUniformLocation': return { name: args[1] as string };
      case 'getAttribLocation': return 0;
      case 'getExtension': this.extensionAsks.push(args[0] as string); return this.extensions.has(args[0] as string) ? this.extensions.get(args[0] as string) : null;
      case 'getParameter': return this.parameters.get(this.enumNames.get(args[0] as number) ?? '') ?? null;
      case 'isContextLost': return this.lost;
      case 'getError': return this.errors.shift() ?? 0;
      default: return undefined;
    }
  }

  /** What attribute `location` of the vertex array last drawn with `mode` reads. */
  attribute(mode: number, location: number): Float32Array {
    const draw = this.draws.find((d) => d.mode === mode);
    const buffer = draw ? this.attributes.get(draw.vao)?.get(location) : undefined;
    const data = buffer ? this.contents.get(buffer) : undefined;
    if (!data) throw new Error(`nothing drawn with mode ${mode} reads attribute ${location}`);
    return data;
  }
}

/** A WebGL2 context that records into `rec`: every upper-case name is a distinct enum, every other name a method. */
export function fakeGl(rec: GlRecord): WebGL2RenderingContext {
  const enums = new Map<string, number>();
  const ENUM_BASE = 0x1000;
  return new Proxy({}, {
    get(_t, name) {
      if (typeof name !== 'string') return undefined;
      if (/^[A-Z][A-Z\d_]*$/.test(name)) {
        if (!enums.has(name)) { enums.set(name, ENUM_BASE + enums.size); rec.enumNames.set(enums.get(name)!, name); }
        return enums.get(name);
      }
      if (name === 'drawingBufferWidth' || name === 'drawingBufferHeight') return rec.parameters.get(name) ?? 0;
      if (name === 'canvas') return rec.parameters.get('canvas') ?? null;
      return (...args: unknown[]) => rec.call(name, args);
    },
  }) as unknown as WebGL2RenderingContext;
}
