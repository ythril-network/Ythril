/**
 * The Data model tab's chunk does not carry the GL painter (Q-1118, B1): the production build errors when the `data-model-tab-component` chunk passes
 * 150 kB (client/angular.json), and the painter, its shaders and the face atlas are a third of what the scene added. They are one lazy chunk,
 * loaded when the scene starts (`scene-gl-modules.ts`).
 *
 * What it prevents: a later static import of the painter, the shaders or the atlas from anything the tab imports, which no spec of the scene's
 * behaviour sees (the scene draws the same) and only the production build, run last, refuses.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = `${process.cwd()}/src/app/pages/brain`;
const LAZY = [
  'painter.ts', 'painter-shaders.ts', 'face-texture.ts',
  // what only a painted scene needs (L-A1 round: the tab chunk was 20 bytes under its budget): the numeric frame, the writer that fills it and the screen pick over it
  'scene-frame.ts', 'frame-writer.ts', 'pick.ts',
].map((p) => resolve(ROOT, 'data-model/scene-gl', p));

/** The files `file` imports as values (an import of types only is erased by the compiler and carries nothing), as absolute `.ts` paths; local ones only. */
function staticImports(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const out: string[] = [];
  for (const m of text.matchAll(/^(?:import|export)\s+(?!type\b)([^;]*?)\s+from\s+'(\.[^']+)';/gms)) {
    const names = m[1]!.trim();
    const named = /^\{([\s\S]*)\}$/.exec(names)?.[1];
    if (named !== undefined && named.split(',').map((s) => s.trim()).filter(Boolean).every((s) => s.startsWith('type '))) continue;
    out.push(resolve(dirname(file), `${m[2]}.ts`));
  }
  return out;
}

/** Everything `entry` reaches through static value imports, with the file each was first reached from. */
function closureOf(entry: string): Map<string, string> {
  const seen = new Map<string, string>([[entry, '']]);
  const todo = [entry];
  while (todo.length) {
    const file = todo.pop()!;
    let next: string[];
    try { next = staticImports(file); } catch { continue; }
    for (const f of next) if (!seen.has(f)) { seen.set(f, file); todo.push(f); }
  }
  return seen;
}

describe('the painter, its shaders and the face atlas are a lazy chunk (B1)', () => {
  it('nothing the Data model tab imports statically reaches them', () => {
    const reached = closureOf(resolve(ROOT, 'data-model-tab.component.ts'));
    const bad = LAZY.filter((f) => reached.has(f)).map((f) => `${f.slice(ROOT.length + 1)} (first reached from ${reached.get(f)!.slice(ROOT.length + 1)})`);
    expect(bad, 'the tab chunk carries what the scene loads lazily').toEqual([]);
  });

  it('the lazy chunk carries each of them: the modules the scene loads name the frame writer, the frame and the pick beside the painter and the atlas', () => {
    const text = readFileSync(resolve(ROOT, 'data-model/scene-gl/scene-gl-modules.ts'), 'utf8');
    for (const name of ['painter', 'face-texture', 'scene-frame', 'frame-writer', 'pick']) expect(text, `${name} is not imported by the lazy modules`).toMatch(new RegExp(`import\\('\\./${name}'\\)`));
  });
});
