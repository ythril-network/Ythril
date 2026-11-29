/**
 * No source outside `schema/src/companion-keys.ts` cuts a string at `@`: the companion-key naming rule is written once (Q-989).
 *
 * ## The defect this prevents
 *
 * A companion key (`label@de`, `weight@unit`, a declared `a@b` with `a@b@de`) is cut at its LAST `@`, and only when the part before
 * is a property the type marks; a declared key wins over any cut. A door, a read or an editor that writes its own `key.split('@')`
 * cuts `a@b@de` at the first `@`, reads an unmarked `note@de` as German, or skips the tag canonicalisation, and stores or refuses on
 * one door what another does not. `companionOf`, `companionKey` and `companionsOf` are the rule; this lint keeps it the only one.
 *
 * ## The check
 *
 * - Scope from git: every tracked `.ts`, `.js` and `.mjs` file under `server/src`, `client/src` and `schema/src`, test files left out
 *   (two client specs hold regexes over Angular's `@if` / `@for`, which are not keys), comments blanked with line numbers kept.
 * - A cut is `.split`, `.indexOf`, `.lastIndexOf`, `.search`, `.match` or `.matchAll` called with `'@'` (any quote) or with a regex
 *   literal holding `@`. `startsWith('@')` (view ids) is not a cut and is not matched.
 * - The one allowed file is the naming module; the gate also proves the pattern on that module's own cut, a line taken from the
 *   repository, and on planted lines from the design: five cuts flag, five non-cuts pass.
 *
 * Run: node --test testing/standalone/no-key-is-cut-at-an-at-sign-outside-the-naming-module.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources, isTestFile, SERVER_CODE_ROOTS } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';

/** The one file that may cut a key at `@`: the naming rule itself. */
const NAMING_MODULE = 'schema/src/companion-keys.ts';

/** A call that cuts a string at `@`. Built per call: a shared global regex under-scans (it keeps `lastIndex`). */
const atCut = () => /\.(?:split|indexOf|lastIndexOf|search|match|matchAll)\(\s*(?:(['"`])@\1|\/[^/\n]*@[^/\n]*\/[a-z]*)\s*[,)]/;

/** Each `file:line: text` where a source line cuts at `@`, comments blanked first, lines as in the file. */
function cutsIn({ file, text }) {
  const lines = blankComments(text).split('\n');
  const original = text.split('\n');
  const hits = [];
  lines.forEach((line, i) => { if (atCut().test(line)) hits.push(`${file}:${i + 1}: ${original[i].trim()}`); });
  return hits;
}

const sources = () => readTrackedSources([...SERVER_CODE_ROOTS, 'client/src'], { ext: ['.ts', '.js', '.mjs'], floor: 1000 })
  .filter(s => !isTestFile(s.file));

describe('the pattern', () => {
  const cuts = [
    "const [base, tag] = key.split('@');",
    'const at = k.lastIndexOf("@");',
    'const i = key.indexOf(`@`, 1);',
    'const parts = key.split(/@/);',
    'const m = key.match(/^(.*)@([^@]+)$/);',
  ];
  const nonCuts = [
    "/** Mail us at ops@example.com; never key.split('@') by hand. */",
    "// const [a, b] = key.split('@');",
    "const contact = 'user@example.com';",
    "if (id.startsWith('@')) return view;",
    'const doc = `write to support@ythril.example`;',
  ];
  for (const line of cuts) it(`flags ${line}`, () => assert.equal(cutsIn({ file: 'planted.ts', text: line }).length, 1));
  for (const line of nonCuts) it(`passes ${line}`, () => assert.deepEqual(cutsIn({ file: 'planted.ts', text: line }), []));

  it('flags the naming module\'s own cut, a line taken from the repository', () => {
    const own = sources().find(s => s.file === NAMING_MODULE);
    assert.ok(own, `${NAMING_MODULE} is not a tracked source`);
    assert.ok(cutsIn(own).length >= 1, `${NAMING_MODULE} cuts no key at @: the pattern or the module is wrong`);
  });
});

describe('no key is cut at an @ sign outside the naming module', () => {
  it('no tracked source but the naming module cuts at @', () => {
    const hits = sources().filter(s => s.file !== NAMING_MODULE).flatMap(cutsIn);
    assert.deepEqual(hits, [], `cut a companion key with companionOf / companionsOf from the schema package, never by hand:\n${hits.join('\n')}`);
  });
});
