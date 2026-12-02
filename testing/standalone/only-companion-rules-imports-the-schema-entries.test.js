/**
 * No client source but `client/src/app/core/companion-rules.ts` imports the schema package (Q-1004, design Q2).
 *
 * ## The defect this prevents
 *
 * The package's two browser entries (`./companions` and `./units`) weigh about 59 kB minified. The client loads them through one lazy module,
 * `core/companion-rules.ts`, which the build puts in a chunk of its own, loaded when a space marks a property. One static import of either
 * entry anywhere else (a component that wants `companionKey`, a helper that wants `readUcum`) pulls the whole of it into the Brain chunk,
 * whose budget it overruns (`client/angular.json`, the budget set after the chunk once reached twice the initial bundle unseen), or into the
 * settings popup's. Any other import of the package (its main entry) is not browser-safe at all.
 *
 * ## The check
 *
 * - Scope from git: every tracked `.ts` file under `client/src`, test files and the test harness (`client/src/app/testing/`) left out (they
 *   are never bundled), comments blanked with line numbers kept.
 * - An import is a static `import ... from`, an `export ... from` or a dynamic `import(...)` of the package, by the name its manifest gives
 *   (`schemaSpecifierSource`, so a rename needs no edit here), with or without a subpath.
 * - The one file allowed is the lazy module, which must import both entries (a lint that reads nothing passes nothing).
 * - The pattern is proven on the lazy module's own import lines, taken from the repository and planted in another file name.
 * - The lazy module itself is reached by value only through `CompanionRulesService` (`rulesImportsIn`): a static `import { ... } from
 *   '.../companion-rules'` in a component pulls its 59 kB into that component's chunk as surely as an import of the package would. An
 *   `import type` and a `typeof import(...)` are erased and stay allowed; the planted copies show each form.
 *
 * Run: node --test testing/standalone/only-companion-rules-imports-the-schema-entries.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources, isTestFile } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';
import { schemaSpecifierSource } from './_relative-specifier.mjs';

/** The one client file that may import the schema package. */
const LAZY_MODULE = 'client/src/app/core/companion-rules.ts';

/** An import of the package, static, re-exported or dynamic. Built per call: a shared global regex keeps `lastIndex`. */
const packageImport = () => new RegExp(String.raw`(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"\x60])` + schemaSpecifierSource() + String.raw`(?:\/[\w-]+)?\1`);
/** An import of one entry of the package. */
const entryImport = (entry) => new RegExp(String.raw`(['"\x60])` + schemaSpecifierSource([entry]) + String.raw`\1`);

/** Each `{ at, line }` where a source imports the package, comments blanked first. */
function importsIn({ file, text }) {
  const lines = blankComments(text).split('\n');
  const hits = [];
  lines.forEach((line, i) => { if (packageImport().test(line)) hits.push({ at: `${file}:${i + 1}`, line }); });
  return hits;
}

/** The one client file that may load the lazy module: the service, by a dynamic import, so the build gives the module a chunk of its own. */
const RULES_SERVICE = 'client/src/app/core/companion-rules.service.ts';

/**
 * Each `{ at, line }` where a source takes the lazy module as a VALUE: a static import (`import type` and `export type` are erased and let through),
 * a re-export, or a dynamic `import(...)`; `typeof import(...)` is a type query and let through. A static value import pulls the module, and the
 * schema entries behind it, into the importing chunk.
 */
export function rulesImportsIn({ file, text }) {
  const source = blankComments(text);
  const hits = [];
  // Three forms: `import|export ... from '...'`, a dynamic `import('...')`, and a side-effect `import '...'` (it loads the module as surely as a binding does).
  const statement = /\b(?:import|export)\b[^;'"`]*?\bfrom\s*(['"`])[^'"`]*\/companion-rules\1|\bimport\s*\(\s*(['"`])[^'"`]*\/companion-rules\2\s*\)|\bimport\s*(['"`])[^'"`]*\/companion-rules\3/g;
  for (const m of source.matchAll(statement)) {
    const head = m[0];
    if (/^(?:import|export)\s+type\b/.test(head)) continue;
    if (/\btypeof\s*$/.test(source.slice(0, m.index))) continue;
    hits.push({ at: `${file}:${source.slice(0, m.index).split('\n').length}`, line: head });
  }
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
    assert.ok(hits.some(h => entryImport('/companions').test(h.line)), `no import of ./companions in ${LAZY_MODULE}`);
    assert.ok(hits.some(h => entryImport('/units').test(h.line)), `no import of ./units in ${LAZY_MODULE}`);
  });

  it('the pattern flags the lazy module\'s own import lines planted in another file, and a dynamic import of one', () => {
    const lines = lazy ? blankComments(lazy.text).split('\n').filter(l => packageImport().test(l)) : [];
    assert.ok(lines.length >= 2, 'no import line to plant');
    const dynamic = lines[0].replace(/^.*?from\s*/, 'const m = await import(').replace(/;?\s*$/, ');');
    const planted = { file: 'client/src/app/pages/brain/planted.ts', text: [...lines, dynamic].join('\n') };
    assert.equal(importsIn(planted).length, lines.length + 1);
    assert.deepEqual(importsIn({ file: 'x.ts', text: "import { x } from './companion-rules';" }), []);
  });

  it('no other client source imports it', () => {
    const hits = sources.filter(s => s.file !== LAZY_MODULE).flatMap(importsIn).map(h => h.at);
    assert.deepEqual(hits, [], 'import the rules through CompanionRulesService, which loads core/companion-rules.ts lazily');
  });
});

describe('only the service loads the lazy module', () => {
  const sources = clientSources();
  const plant = (text) => ({ file: 'client/src/app/shared/planted.component.ts', text });

  it('flags a value import of the lazy module in a component, in each form', () => {
    for (const text of [
      "import { readKey } from '../core/companion-rules';",
      "import * as rules from '../core/companion-rules';",
      "import '../core/companion-rules';",
      'import "../core/companion-rules";',
      "import {\n  readKey,\n  type KeyReading,\n} from '../core/companion-rules';",
      "import { type KeyReading } from '../core/companion-rules';",
      "export { readKey } from '../core/companion-rules';",
      "const rules = await import('../core/companion-rules');",
    ]) assert.equal(rulesImportsIn(plant(text)).length, 1, text);
  });

  it('lets a type-only import and a type query through', () => {
    for (const text of [
      "import type { KeyReading } from '../core/companion-rules';",
      "import type {\n  KeyReading,\n} from '../core/companion-rules';",
      "export type { KeyReading } from '../core/companion-rules';",
      "type Rules = typeof import('../core/companion-rules');",
      "import { CompanionRulesService } from '../core/companion-rules.service';",
    ]) assert.deepEqual(rulesImportsIn(plant(text)), [], text);
  });

  it('flags the service\'s own load planted in another file, and the service alone loads it', () => {
    const service = sources.find(s => s.file === RULES_SERVICE);
    assert.ok(service, `${RULES_SERVICE} is not tracked`);
    assert.equal(rulesImportsIn(service).length, 1, 'the service loads the module once, by a dynamic import');
    assert.equal(rulesImportsIn({ ...service, file: 'client/src/app/shared/planted.component.ts' }).length, 1);
    const hits = sources.filter(s => s.file !== RULES_SERVICE && s.file !== LAZY_MODULE).flatMap(rulesImportsIn).map(h => h.at);
    assert.deepEqual(hits, [], 'a static import of core/companion-rules pulls its 59 kB into the importing chunk: ask CompanionRulesService, which loads it lazily');
  });
});
