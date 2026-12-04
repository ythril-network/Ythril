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
 * is not counted.
 *
 * ## Why a parser
 *
 * The file is read with the TypeScript compiler's own parser (`../_shared/syntax-tree.mjs`), never with patterns. A comment stripper and a string
 * masker written by hand each missed a shape (a regex literal holding a backtick or two slashes, a string continued over a line end, `//` or `/*` inside
 * a string), and every miss was a `require(` or an import a leaf could grow unseen (Q-775 fix round review, P2, Pc, H3). The parser knows where a
 * comment, a string, a template and a regex literal begin and end, so a call is a call node and nothing else is.
 */
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { parseSource, walkEveryNode, ts } from '../_shared/syntax-tree.mjs';

const ROOT = process.cwd();

/** The text of a module specifier that is a plain string (a quote, or a template without a substitution), else `undefined`. */
const plainSpecifier = (node) => (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined);

/**
 * Every module the built file at `entry` reaches: `{ files, bare }`, `bare` the non-relative specifiers with the file that names each.
 *
 * A dependency the walk cannot name is a bare specifier too, so the gates that hold `bare` to `[]` refuse it (Q-775 review S1): a dynamic
 * `import(...)` whose argument is not a plain string (`import(\`node:${x}\`)`, `import(name)`) is `import(<computed>)`, and any `require(...)`
 * (a built ES module has none: it is a package or a Node module reached by a door this walk does not read) is `require(<argument>)`. A template
 * literal with no substitution is a plain string, and is followed or named as one. A member call (`x.require(...)`) is no call of `require`.
 */
export function importGraph(entry) {
  const files = new Set();
  const bare = [];
  const queue = [resolve(entry)];
  while (queue.length) {
    const file = queue.shift();
    if (files.has(file)) continue;
    files.add(file);
    const where = relative(ROOT, file).replace(/\\/g, '/');
    const tree = parseSource(file, readFileSync(file, 'utf8'));
    const name = (spec) => {
      if (spec.startsWith('.')) queue.push(resolve(dirname(file), spec));
      else bare.push({ spec, file: where });
    };
    walkEveryNode(tree, (node) => {
      // `import … from 'x'`, `import 'x'`, `export … from 'x'`: the specifier is a string literal by the grammar.
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
        name(plainSpecifier(node.moduleSpecifier) ?? '');
        return;
      }
      // `import x = require('y')`, which only a TypeScript file holds: a require, named and never followed.
      if (ts.isExternalModuleReference(node)) {
        bare.push({ spec: `require(${node.expression.getText(tree)})`, file: where });
        return;
      }
      if (!ts.isCallExpression(node)) return;
      const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      if (!isImport && !(ts.isIdentifier(node.expression) && node.expression.text === 'require')) return;
      const spec = isImport && node.arguments.length >= 1 ?plainSpecifier(node.arguments[0]) : undefined;
      if (spec !== undefined) { name(spec); return; }
      bare.push({ spec: isImport ? 'import(<computed>)' : `require(${node.arguments.map(a => a.getText(tree)).join(', ')})`, file: where });
    });
  }
  return { files: [...files], bare };
}

/** Whether a bare specifier names a Node built-in. */
export const isNodeBuiltin = spec => spec.startsWith('node:') || builtinModules.includes(spec.split('/')[0]);
