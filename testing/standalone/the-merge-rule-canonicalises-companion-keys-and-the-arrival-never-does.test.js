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
 * The lint half: no file under `server/src/sync/` imports `merge-fields` (an arrival stores what the sender sent), and no file under
 * `server/src/` but `merge-fields.ts` calls `companionKey` (the one writer of a stored key). Proven on planted copies below.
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

/** The lint over one file's text: what it breaks of the two rules. */
function breaks(file, text) {
  const src = stripComments(text);
  const out = [];
  // The arrival is the sync writers (`server/src/sync/`) and the routes that take a peer's documents (`server/src/api/sync/`). Direct imports only: every
  // module of the app reaches `merge-fields` through the one import cycle, so a transitive read would flag the whole tree.
  const arrival = file.startsWith('server/src/sync/') || file.startsWith('server/src/api/sync/');
  if (arrival && /from\s+['"][^'"]*merge-fields(\.js)?['"]/.test(src)) out.push(`${file} imports merge-fields`);
  if (file.startsWith('server/src/') && file !== 'server/src/brain/merge-fields.ts' && /(?<![\w$.])companionKey\s*\(/.test(src)) out.push(`${file} calls companionKey`);
  return out;
}

describe('the arrival never rewrites a key: the lint', () => {
  it('holds over server/src', () => {
    const found = tracked().flatMap(f => breaks(f, readFileSync(resolve(ROOT, f), 'utf8')));
    assert.deepEqual(found, []);
  });
  it('finds a planted sync import and a planted companionKey call, and not a comment naming them', () => {
    assert.deepEqual(breaks('server/src/sync/x.ts', "import { mergeProperties } from '../brain/merge-fields.js';"), ['server/src/sync/x.ts imports merge-fields']);
    assert.deepEqual(breaks('server/src/brain/x.ts', 'const k = companionKey(p, tag);'), ['server/src/brain/x.ts calls companionKey']);
    assert.deepEqual(breaks('server/src/sync/x.ts', "// import from '../brain/merge-fields.js'; companionKey(p, t)"), []);
    // The routes that take a peer's documents are the arrival too (bundle-389 review: the lint read `server/src/sync/` only).
    assert.deepEqual(breaks('server/src/api/sync/x.ts', "import { mergeProperties } from '../../brain/merge-fields.js';"), ['server/src/api/sync/x.ts imports merge-fields']);
  });
});
