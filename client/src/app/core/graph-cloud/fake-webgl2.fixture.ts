/**
 * A fake WebGL2 context for the client unit tests, which run in jsdom with no GPU: it records every call and keeps what each buffer holds and
 * which buffer each attribute of each vertex array reads, so a spec reads what the renderer would draw, not which calls it made. Shared by the
 * renderer's spec and the Graph tab's.
 */

export type GlKind = 'Buffer' | 'Program' | 'Shader' | 'VertexArray';
export const GL_KINDS: readonly GlKind[] = ['Buffer', 'Program', 'Shader', 'VertexArray'];
/** Where `bufferSubData` takes its data, and `drawArrays` its count. */
const THIRD_ARG = 2;

/** What a fake WebGL2 context has been asked to do and holds now. */
export class GlRecord {
  readonly made = new Map<GlKind, object[]>(GL_KINDS.map((k) => [k, []]));
  readonly deleted = new Map<GlKind, object[]>(GL_KINDS.map((k) => [k, []]));
  readonly contents = new Map<object, Float32Array>();
  readonly attributes = new Map<object | null, Map<number, object | null>>();
  readonly draws: Array<{ mode: number; count: number; vao: object | null }> = [];
  readonly viewports: number[][] = [];
  compiles = true;
  private buffer: object | null = null;
  private vao: object | null = null;

  call(name: string, args: unknown[]): unknown {
    const made = /^create(Buffer|Program|Shader|VertexArray)$/.exec(name);
    if (made) { const o = { kind: made[1], n: this.made.get(made[1] as GlKind)?.length }; this.made.get(made[1] as GlKind)?.push(o); return o; }
    const gone = /^delete(Buffer|Program|Shader|VertexArray)$/.exec(name);
    if (gone) { if (args[0]) this.deleted.get(gone[1] as GlKind)?.push(args[0] as object); return undefined; }
    switch (name) {
      case 'bindBuffer': this.buffer = args[1] as object | null; return undefined;
      case 'bindVertexArray': this.vao = args[0] as object | null; return undefined;
      case 'bufferData': if (this.buffer) this.contents.set(this.buffer, Float32Array.from(args[1] as ArrayLike<number>)); return undefined;
      case 'bufferSubData': if (this.buffer) this.contents.get(this.buffer)?.set(args[THIRD_ARG] as ArrayLike<number>, (args[1] as number) / Float32Array.BYTES_PER_ELEMENT); return undefined;
      case 'vertexAttribPointer': {
        const forVao = this.attributes.get(this.vao) ?? new Map<number, object | null>();
        forVao.set(args[0] as number, this.buffer);
        this.attributes.set(this.vao, forVao);
        return undefined;
      }
      case 'drawArrays': this.draws.push({ mode: args[0] as number, count: args[THIRD_ARG] as number, vao: this.vao }); return undefined;
      case 'viewport': this.viewports.push(args as number[]); return undefined;
      case 'getShaderParameter': case 'getProgramParameter': return this.compiles;
      case 'getShaderInfoLog': case 'getProgramInfoLog': return 'fake: does not compile';
      case 'getUniformLocation': return {};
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
        if (!enums.has(name)) enums.set(name, ENUM_BASE + enums.size);
        return enums.get(name);
      }
      return (...args: unknown[]) => rec.call(name, args);
    },
  }) as unknown as WebGL2RenderingContext;
}
