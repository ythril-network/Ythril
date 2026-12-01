/**
 * The one merge rule stores a language companion in canonical case, keeps one key per language, and is the only place a caller's key is
 * rewritten; the arrival never reaches it (Q-994, plan D-92).
 *
 * ## The rule
 *
 * `mergeProperties`, `mergePropertiesOrKeep` and `mergeTagsAndProperties` (`server/src/brain/merge-fields.ts`) take the type schema of the
 * record as the write leaves it, a required argument, so no writer can leave it out. Under it:
 * - `label@zh-hant` and `label@EN-gb` become `label@zh-Hant` and `label@en-GB`;
 * - a stored `label@DE` is dropped when the write names German as `label@de`; a stored `label@ar` when it names `label@AR--RTL` (one language);
 * - a write that names one language twice is returned as sent, so the validator refuses it (`language_repeated`) and nothing is guessed;
 * - an unmarked `note@DE`, `weight@unit`, a declared `a@b` and a bad tag are left as they are (the validator judges the bad tag).
 *
 * The lint half: no file under `server/src/sync/` or `server/src/api/sync/` imports `merge-fields`, nor any export that merges through it (derived
 * from the tree, `recordAfterUpsert` among them), by static, re-export, namespace or dynamic import (an arrival stores what the sender sent), and no file under
 * `server/src/` but `merge-fields.ts` and the files of `COMPANION_KEY_CALLERS` (each with its reason) call `companionKey` (the one writer of a
 * key's spelling). Proven on planted copies below.
 *
 * Run: node --test testing/standalone/the-merge-rule-canonicalises-companion-keys-and-the-arrival-never-does.test.js   (needs a server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { trackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const merge = await import('../../server/dist/brain/merge-fields.js');
const { mergeProperties, mergePropertiesOrKeep, mergeTagsAndProperties } = merge;

const TYPE = {
  propertySchemas: {
    label: { type: 'string', carries: { kind: 'languages' } },
    weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } },
    note: { type: 'string' },
    'a@b': { type: 'string' },
  },
};

describe('the merge rule under a marked type', () => {
  it('canonicalises a tag', () => {
    assert.deepEqual(mergeProperties(null, { 'label@zh-hant': 'x', 'label@EN-gb': 'y' }, TYPE), { 'label@zh-Hant': 'x', 'label@en-GB': 'y' });
  });
  it('drops a stored spelling of a language the write names', () => {
    assert.deepEqual(mergeProperties({ 'label@DE': 'a', 'label@fr': 'b' }, { 'label@de': 'c' }, TYPE), { 'label@fr': 'b', 'label@de': 'c' });
    assert.deepEqual(mergePropertiesOrKeep({ 'label@ar': 'a' }, { 'label@AR--RTL': 'b' }, TYPE), { 'label@ar--rtl': 'b' });
    assert.deepEqual(mergeTagsAndProperties({ tags: ['t'], properties: { 'label@DE': 'a' } }, { properties: { 'label@de': 'c' } }, TYPE),
      { tags: ['t'], properties: { 'label@de': 'c' } });
  });
  it('leaves a write naming one language twice as sent, for the validator to refuse', () => {
    assert.deepEqual(mergeProperties(null, { 'label@de': 'a', 'label@DE': 'b' }, TYPE), { 'label@de': 'a', 'label@DE': 'b' });
  });
  it('leaves an unmarked key, a unit, a declared a@b and a bad tag alone', () => {
    const incoming = { 'note@DE': 'n', 'weight@unit': 'g', 'a@b': 'x', 'label@english': 'e' };
    assert.deepEqual(mergeProperties(null, incoming, TYPE), incoming);
  });
  it('a patch that says nothing about properties keeps them untouched', () => {
    assert.deepEqual(mergePropertiesOrKeep({ 'label@DE': 'a' }, undefined, TYPE), { 'label@DE': 'a' });
  });
});

describe('languageKeyOf: the one test of "the same language" (merge, deleteFields and the write rule share it)', () => {
  const { languageKeyOf, NO_TYPE } = merge;
  it('reads one language under any case or direction as one id, and gives its canonical key', () => {
    const a = languageKeyOf(TYPE, 'label@ar'), b = languageKeyOf(TYPE, 'label@AR--RTL');
    assert.equal(a.id, b.id);
    assert.equal(a.key, 'label@ar');
    assert.equal(b.key, 'label@ar--rtl');
    assert.equal(languageKeyOf(TYPE, 'label@zh-hant').key, 'label@zh-Hant');
    assert.notEqual(languageKeyOf(TYPE, 'label@de').id, languageKeyOf(TYPE, 'label@fr').id);
  });
  it('reads no other key as a language', () => {
    for (const key of ['label', 'note@DE', 'weight@unit', 'a@b', 'label@english', 'label@unit', 'plain']) assert.equal(languageKeyOf(TYPE, key), undefined, key);
    assert.equal(languageKeyOf(undefined, 'label@de'), undefined);
    assert.equal(languageKeyOf(NO_TYPE, 'label@de'), undefined);
  });
});

/** Strip `//` and block comments, keeping line count, so a comment that names the rule is not read as a use of it. */
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const tracked = () => trackedSources(SERVER_CODE_ROOTS, { floor: 500, specs: false });

/** The exported declarations of one file's text (comments stripped), each with its body up to the next top-level declaration. */
function exportedBodies(text) {
  const src = stripComments(text);
  const starts = [...src.matchAll(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|const|let|var|class|type|interface|enum)\b/gm)].map(m => m.index);
  const out = [];
  // Every top-level function or constant, exported or not: an export that reaches the rule through a helper of its file merges through it too.
  for (const m of src.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function|const)\s+([A-Za-z_$][\w$]*)/gm)) {
    out.push({ name: m[1], body: src.slice(m.index, starts.find(i => i > m.index) ?? src.length) });
  }
  return out;
}

/**
 * Every name that canonicalises a key, DERIVED from the tree and never listed: the exports of `merge-fields.ts` that reach `canonicalIncoming`, and
 * (to a fixed point) every export of any server module whose body calls one of those names. `recordAfterUpsert` (write-validation.ts) is one: it
 * merges through `mergePropertiesOrKeep`, so an arrival that imported it rewrote a key as surely as one that imported the merge.
 */
function canonicalisingNames(sources) {
  const names = new Set();
  const home = sources.find(s => s.file === 'server/src/brain/merge-fields.ts');
  const bodies = sources.flatMap(s => exportedBodies(s.text).map(b => ({ ...b, home: s === home })));
  const calls = (body, name) => new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\s*\\(`).test(body.replace(/^(?:export\s+)?(?:async\s+)?(?:function|const)\s+[\w$]+/, ''));
  for (const b of bodies) if (b.home && /(?<![\w$.])canonicalIncoming\s*\(/.test(b.body)) names.add(b.name);
  for (let grew = true; grew;) {
    grew = false;
    for (const b of bodies) if (!names.has(b.name) && [...names].some(n => calls(b.body, n))) { names.add(b.name); grew = true; }
  }
  return names;
}

/**
 * The files besides the merge rule that call `companionKey`, each with its reason: a caller that names a stated key BEFORE the merge, as a write
 * body does, with the schema package's one spelling (never a second one of its own). The merge rule still stores the key.
 */
const COMPANION_KEY_CALLERS = {
  'server/src/rdf/marked-statements.ts': 'the RDF import names the key of each tagged or UCUM statement a file states (label@de, weight@unit) as a write body names it; mergeProperties (convergedProperties) then lays the stated keys over the stored ones',
};

let SOURCES;
const sourcesOfTree = () => (SOURCES ??= tracked().map(file => ({ file, text: readFileSync(resolve(ROOT, file), 'utf8') })));
let CANONICALISING;
const canonicalising = () => (CANONICALISING ??= canonicalisingNames(sourcesOfTree()));

/**
 * What one file takes from a module by name or whole: static imports and re-exports (`import { a as b } from`, `export { a } from`), dynamic
 * ones (`await import('x')`, with the names it destructures), and a namespace (`import * as ns from`, read as `ns.name`).
 */
function importsOf(src) {
  const found = [];
  const named = (list) => list.split(',').map(s => /^\s*(?:type\s+)?([\w$]+)/.exec(s)?.[1]).filter(Boolean);
  for (const m of src.matchAll(/\b(?:import|export)\s*(?:type\s*)?\{([^}]*)\}\s*from\s*(['"])([^'"]+)\2/g)) found.push({ from: m[3], names: named(m[1]) });
  for (const m of src.matchAll(/\bimport\s*\*\s*as\s+([\w$]+)\s+from\s*(['"])([^'"]+)\2/g)) {
    found.push({ from: m[3], names: [...src.matchAll(new RegExp(`(?<![\\w$.])${m[1]}\\.([\\w$]+)`, 'g'))].map(u => u[1]) });
  }
  for (const m of src.matchAll(/(?:\{([^}]*)\}\s*=\s*)?(?:await\s+)?\bimport\s*\(\s*(['"])([^'"]+)\2\s*\)/g)) {
    // A dynamic import with no destructuring holds the whole module, read by the names it is used by: counted as the module alone.
    found.push({ from: m[3], names: m[1] ? named(m[1]) : [] });
  }
  return found;
}

/** The lint over one file's text: what it breaks of the two rules. */
function breaks(file, text, canonical = canonicalising()) {
  const src = stripComments(text);
  const out = [];
  // The arrival is the sync writers (`server/src/sync/`) and the routes that take a peer's documents (`server/src/api/sync/`). It stores what the
  // sender sent, so it imports neither the merge rule nor any export that merges through it (derived above), statically or dynamically.
  const arrival = file.startsWith('server/src/sync/') || file.startsWith('server/src/api/sync/');
  if (arrival) {
    for (const { from, names } of importsOf(src)) {
      if (/(?:^|\/)merge-fields(?:\.js)?$/.test(from)) out.push(`${file} imports merge-fields`);
      else for (const n of names) if (canonical.has(n)) out.push(`${file} imports ${n}, which canonicalises a key`);
    }
  }
  const mayName = file === 'server/src/brain/merge-fields.ts' || Object.hasOwn(COMPANION_KEY_CALLERS, file);
  if (file.startsWith('server/src/') && !mayName && /(?<![\w$.])companionKey\s*\(/.test(src)) out.push(`${file} calls companionKey`);
  return out;
}

describe('the callers of companionKey besides the merge rule', () => {
  it('each is a tracked file that still calls it, with a reason', () => {
    for (const [file, reason] of Object.entries(COMPANION_KEY_CALLERS)) {
      assert.ok(reason.length > 40, `${file}: no reason`);
      const text = sourcesOfTree().find(x => x.file === file)?.text;
      assert.ok(text !== undefined && /(?<![\w$.])companionKey\s*\(/.test(stripComments(text)), `${file} calls companionKey no more: remove the entry`);
    }
  });
});

describe('the arrival never rewrites a key: the lint', () => {
  it('holds over server/src', () => {
    const found = tracked().flatMap(f => breaks(f, readFileSync(resolve(ROOT, f), 'utf8')));
    assert.deepEqual(found, []);
  });
  it('derives the names that canonicalise from the tree: the merge rule, and every export that merges through it', () => {
    const names = canonicalising();
    for (const n of ['mergeProperties', 'mergePropertiesOrKeep', 'mergeTagsAndProperties', 'recordAfterUpsert', 'classifyFactUpsertAgainst']) {
      assert.ok(names.has(n), `${n} merges a record's properties and is not derived as canonicalising`);
    }
    for (const n of ['classifyUpdateViolations', 'deltaBetween', 'boundedRows', 'mergePropertiesStage', 'mergeTags', 'recordAfterPatch']) assert.ok(!names.has(n), `${n} rewrites no key`);
  });
  it('finds an arrival that takes a canonicalising export by name, alias, namespace or a dynamic import (review of the fix round, R2-4)', () => {
    const sync = 'server/src/sync/x.ts';
    const one = (line) => breaks(sync, line);
    assert.deepEqual(one("import { recordAfterUpsert } from '../brain/write-validation.js';"), [`${sync} imports recordAfterUpsert, which canonicalises a key`]);
    assert.deepEqual(one("import { recordAfterUpsert as after, boundedRows } from '../brain/write-validation.js';"), [`${sync} imports recordAfterUpsert, which canonicalises a key`]);
    assert.deepEqual(one("export { recordAfterUpsert } from '../brain/write-validation.js';"), [`${sync} imports recordAfterUpsert, which canonicalises a key`]);
    assert.deepEqual(one("import * as wv from '../brain/write-validation.js';\nconst after = wv.recordAfterUpsert(a, b, c);"), [`${sync} imports recordAfterUpsert, which canonicalises a key`]);
    assert.deepEqual(one("const m = await import('../brain/merge-fields.js');"), [`${sync} imports merge-fields`]);
    assert.deepEqual(one("const { mergeProperties } = await import('../brain/merge-fields.js');"), [`${sync} imports merge-fields`]);
    assert.deepEqual(one("const { recordAfterUpsert } = await import('../brain/write-validation.js');"), [`${sync} imports recordAfterUpsert, which canonicalises a key`]);
    // What the arrival may take from the same modules: the lines its own files import (a recorder that classifies, a renderer of rows).
    assert.deepEqual(one("import { classifyUpdateViolations, deltaBetween } from '../brain/write-validation.js';"), []);
    assert.deepEqual(one("import * as wv from '../brain/write-validation.js';\nconst rows = wv.boundedRows(rows);"), []);
    assert.deepEqual(breaks('server/src/brain/x.ts', "import { recordAfterUpsert } from './write-validation.js';"), []);
  });
  it('finds a planted sync import and a planted companionKey call, and not a comment naming them', () => {
    assert.deepEqual(breaks('server/src/sync/x.ts', "import { mergeProperties } from '../brain/merge-fields.js';"), ['server/src/sync/x.ts imports merge-fields']);
    assert.deepEqual(breaks('server/src/brain/x.ts', 'const k = companionKey(p, tag);'), ['server/src/brain/x.ts calls companionKey']);
    assert.deepEqual(breaks('server/src/rdf/quads-to-ops.ts', 'const k = companionKey(p, tag);'), ['server/src/rdf/quads-to-ops.ts calls companionKey']);
    assert.deepEqual(breaks('server/src/rdf/marked-statements.ts', 'const k = companionKey(p, tag);'), [], 'the import\'s reader of stated keys is the one listed caller');
    assert.deepEqual(breaks('server/src/sync/x.ts', "// import from '../brain/merge-fields.js'; companionKey(p, t)"), []);
    // The routes that take a peer's documents are the arrival too (bundle-389 review: the lint read `server/src/sync/` only).
    assert.deepEqual(breaks('server/src/api/sync/x.ts', "import { mergeProperties } from '../../brain/merge-fields.js';"), ['server/src/api/sync/x.ts imports merge-fields']);
  });
});
