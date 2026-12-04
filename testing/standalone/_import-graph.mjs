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
 * A quoted module specifier, three groups (one per quote). Each quote's class stops at that quote only, so `'a"b'` and `"./a$b.js"` are plain
 * strings; a `$` is held out of the backtick form alone, where it can open a substitution (`node:${x}` is computed, not a name).
 */
const QUOTED_SPECIFIER = '(?:\'([^\'\\n]+)\'|"([^"\\n]+)"|`([^`\\n$]+)`)';

/**
 * `src` with the TEXT of every string and template literal blanked (quotes kept, length kept), so a pattern run on it finds code and not words
 * in a message. A template's `${...}` is code and stays. Regex literals are not read (as `blankComments`): a quote inside one opens a string
 * that ends at the line's end (a template at the next backtick).
 */
function maskStringText(src) {
  let out = '';
  let i = 0;
  const blank = ch => (ch === '\n' ? '\n' : ' ');
  const quoted = (q) => {
    out += src[i++];
    while (i < src.length && src[i] !== '\n') {
      if (src[i] === q) { out += src[i++]; return; }
      if (src[i] === '\\') out += blank(src[i++]);
      if (i < src.length && src[i] !== '\n') out += blank(src[i++]);
    }
  };
  const template = () => {
    out += src[i++];
    while (i < src.length) {
      if (src[i] === '`') { out += src[i++]; return; }
      if (src[i] === '\\') { out += blank(src[i++]); if (i < src.length) out += blank(src[i++]); continue; }
      if (src[i] === '$' && src[i + 1] === '{') { out += '${'; i += 2; code(0); continue; }
      out += blank(src[i++]);
    }
  };
  /** Code up to the `}` that closes a substitution (`depth` 0), or the end of the source at the top level (`depth` -1). */
  const code = (depth) => {
    while (i < src.length) {
      const ch = src[i];
      if (ch === '\'' || ch === '"') { quoted(ch); continue; }
      if (ch === '`') { template(); continue; }
      if (ch === '{') depth += depth >= 0 ? 1 : 0;
      if (ch === '}' && depth >= 0) { out += src[i++]; if (depth === 0) return; depth--; continue; }
      out += src[i++];
    }
  };
  code(-1);
  return out;
}

/**
 * Every module the built file at `entry` reaches: `{ files, bare }`, `bare` the non-relative specifiers with the file that names each.
 *
 * A dependency the walk cannot name is a bare specifier too, so the gates that hold `bare` to `[]` refuse it (Q-775 review S1): a dynamic
 * `import(...)` whose argument is not a plain string (`import(\`node:${x}\`)`, `import(name)`) is `import(<computed>)`, and any `require(...)`
 * (a built ES module has none: it is a package or a Node module reached by a door this walk does not read) is `require(<argument>)`. A template
 * literal with no substitution is a plain string, and is followed or named as one. The words `import(` and `require(` inside a string are no call (the
 * calls are found with each string's text blanked), and a `$` in a quoted path is part of the name (Q-775 fix round review, P2 and Pc).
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
    const specifier = new RegExp(`(?:\\bfrom\\s*|\\bimport\\s*\\(\\s*|\\bimport\\s+)${QUOTED_SPECIFIER}`, 'g');
    for (const m of src.matchAll(specifier)) {
      const spec = m[1] ?? m[2] ?? m[3] ?? '';
      if (spec.startsWith('.')) queue.push(resolve(dirname(file), spec));
      else bare.push({ spec, file: where });
    }
    // A call the pattern above did not read to a name: a dynamic import that is not a plain string, and every require. Found in the source with
    // the TEXT of its strings blanked (a message that says `import(x)` is no call), read from the source at the same place.
    const calls = /(?<![.\w$])(import|require)\s*\(\s*([^)]*)\)?/dg;
    for (const m of maskStringText(src).matchAll(calls)) {
      const [from, to] = m.indices?.[2] ?? [0, 0];
      const argument = src.slice(from, to);
      const plain = new RegExp(`^\\s*${QUOTED_SPECIFIER}\\s*$`).test(argument);
      if (m[1] === 'import' && plain) continue;
      bare.push({ spec: m[1] === 'import' ? 'import(<computed>)' : `require(${argument.trim()})`, file: where });
    }
  }
  return { files: [...files], bare };
}

/** Whether a bare specifier names a Node built-in. */
export const isNodeBuiltin = spec => spec.startsWith('node:') || builtinModules.includes(spec.split('/')[0]);
