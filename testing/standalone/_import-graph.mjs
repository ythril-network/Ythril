/**
 * The import graph of a BUILT module of the schema package: every file it reaches through relative static imports, re-exports and literal
 * dynamic imports, and every bare specifier it names on the way. The browser entries (`./companions`, `./units`, `./closure`) are held to
 * what this finds (`the-companions-entry-imports-no-node-module.test.js`, `the-units-entry-imports-no-node-module.test.js`,
 * `the-closure-entry-stays-a-leaf.test.js`).
 *
 * ## What it prevents
 *
 * A browser entry that stays browser-safe today and imports one `node:` module, or one more file, tomorrow (a helper moved, a re-export
 * widened) breaks the client build or grows its chunk unseen. Read from `dist`, types already erased, so an `import type` that the build drops
 * is not counted. A pattern built per call (no shared global regex), comments stripped first.
 */
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { stripComments } from './_strip-comments.mjs';

const ROOT = process.cwd();

/**
 * Every module the built file at `entry` reaches: `{ files, bare }`, `bare` the non-relative specifiers with the file that names each.
 *
 * A dependency the walk cannot name is a bare specifier too, so the gates that hold `bare` to `[]` refuse it (Q-775 review S1): a dynamic
 * `import(...)` whose argument is not a plain string (`import(\`node:${x}\`)`, `import(name)`) is `import(<computed>)`, and any `require(...)`
 * (a built ES module has none: it is a package or a Node module reached by a door this walk does not read) is `require(<argument>)`. A template
 * literal with no substitution is a plain string, and is followed or named as one.
 */
export function importGraph(entry) {
  const files = new Set();
  const bare = [];
  const queue = [resolve(entry)];
  while (queue.length) {
    const file = queue.shift();
    if (files.has(file)) continue;
    files.add(file);
    const src = stripComments(readFileSync(file, 'utf8'));
    const where = relative(ROOT, file).replace(/\\/g, '/');
    const specifier = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"`])([^'"`\n$]+)\1/g;
    for (const m of src.matchAll(specifier)) {
      const spec = m[2];
      if (spec.startsWith('.')) queue.push(resolve(dirname(file), spec));
      else bare.push({ spec, file: where });
    }
    // A call the pattern above did not read to a name: a dynamic import that is not a plain string, and every require.
    const calls = /(?<![.\w$])(import|require)\s*\(\s*([^)]*)\)?/g;
    for (const m of src.matchAll(calls)) {
      const plain = /^\s*(['"`])[^'"`\n$]+\1\s*$/.test(m[2] ?? '');
      if (m[1] === 'import' && plain) continue;
      bare.push({ spec: m[1] === 'import' ? 'import(<computed>)' : `require(${(m[2] ?? '').trim()})`, file: where });
    }
  }
  return { files: [...files], bare };
}

/** Whether a bare specifier names a Node built-in. */
export const isNodeBuiltin = spec => spec.startsWith('node:') || builtinModules.includes(spec.split('/')[0]);
