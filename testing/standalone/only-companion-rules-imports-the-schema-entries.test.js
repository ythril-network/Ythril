/**
 * No client source but `client/src/app/core/companion-rules.ts` imports the schema package (Q-1004, design Q2).
 *
 * ## The defect this prevents
 *
 * The package's two browser entries (`@ythril-network/schema/companions` and `/units`) weigh about 59 kB minified. The client loads them
 * through one lazy module, `core/companion-rules.ts`, which the build puts in a chunk of its own, loaded when a space marks a property. One
 * static import of either entry anywhere else (a component that wants `companionKey`, a helper that wants `readUcum`) pulls the whole of it
 * into the Brain chunk, whose budget it overruns (`client/angular.json`, the budget set after the chunk once reached twice the initial
 * bundle unseen), or into the settings popup's. Any other import of the package (its main entry) is not browser-safe at all.
 *
 * ## The check
 *
 * - Scope from git: every tracked `.ts` file under `client/src`, test files and the test harness (`client/src/app/testing/`) left out (they
 *   are never bundled), comments blanked with line numbers kept.
 * - An import is a static `import ... from '@ythril-network/schema...'`, an `export ... from` of it, or a dynamic `import('@ythril-network/schema...')`.
 * - The one file allowed is the lazy module, which must import both entries (a lint that reads nothing passes nothing).
 * - The pattern is proven on the lazy module's own import lines, taken from the repository and planted in another file name.
 *
 * Run: node --test testing/standalone/only-companion-rules-imports-the-schema-entries.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources, isTestFile } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';

/** The one client file that may import the schema package. */
const LAZY_MODULE = 'client/src/app/core/companion-rules.ts';

/** An import of the package, static, re-exported or dynamic. Built per call: a shared global regex keeps `lastIndex`. */
const packageImport = () => /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"\x60])@ythril-network\/schema(?:\/[\w-]+)?\1/;

/** Each `file:line: text` where a source imports the package, comments blanked first. */
function importsIn({ file, text }) {
  const lines = blankComments(text).split('\n');
  const original = text.split('\n');
  const hits = [];
  lines.forEach((line, i) => { if (packageImport().test(line)) hits.push(`${file}:${i + 1}: ${original[i].trim()}`); });
  return hits;
}

const clientSources = () => readTrackedSources('client/src', { ext: ['.ts'], floor: 300 })
  .filter(s => !isTestFile(s.file) && !s.file.startsWith('client/src/app/testing/'));

describe('only the lazy module imports the schema package', () => {
  const sources = clientSources();
  const lazy = sources.find(s => s.file === LAZY_MODULE);

  it('the lazy module exists and imports both browser entries', () => {
    assert.ok(lazy, `${LAZY_MODULE} is not tracked`);
    const hits = importsIn(lazy);
    assert.ok(hits.some(h => h.includes('@ythril-network/schema/companions')), `no import of ./companions in ${LAZY_MODULE}`);
    assert.ok(hits.some(h => h.includes('@ythril-network/schema/units')), `no import of ./units in ${LAZY_MODULE}`);
  });

  it('the pattern flags the lazy module\'s own import lines planted in another file, and a dynamic import', () => {
    const lines = lazy ? lazy.text.split('\n').filter(l => packageImport().test(l)) : [];
    assert.ok(lines.length >= 2, 'no import line to plant');
    const planted = { file: 'client/src/app/pages/brain/planted.ts', text: [...lines, "const m = await import('@ythril-network/schema/units');"].join('\n') };
    assert.equal(importsIn(planted).length, lines.length + 1);
    assert.deepEqual(importsIn({ file: 'x.ts', text: "import { x } from './companion-rules';\nconst y = '@ythril-network/schema is named in a sentence';" }), []);
  });

  it('no other client source imports it', () => {
    const hits = sources.filter(s => s.file !== LAZY_MODULE).flatMap(importsIn);
    assert.deepEqual(hits, [], 'import the rules through CompanionRulesService, which loads core/companion-rules.ts lazily');
  });
});
