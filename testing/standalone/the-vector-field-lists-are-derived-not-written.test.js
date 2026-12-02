/**
 * The lists of fields a removal unsets with a vector are DERIVED from `UNSET_VECTOR` (`sync/local-only-fields.ts`), never written out by hand
 * (Q-941, bundle-357).
 *
 * ## What it prevents
 *
 * The vector gained a third field, its mark `embeddingConfiguration`. Four removals spelled the vector's fields by hand
 * (`'embedding', 'embeddingModel'`): the strip of a deleted file (`STRIPPED`), the drop of what replaced bytes made (`REPLACED`, both in
 * `files/derived-fields.ts`), the chrono redaction list (`brain/redacted-chrono-fields.ts`) and the redaction's read projection
 * (`brain/chrono-redaction.ts`, which unsets only what it read). A hand list misses the field the module gains, and the mark would then
 * outlive its vector: a mark beside no vector is harmless, but a mark that outlives a vector a later write replaces names a configuration
 * that vector was not made under. So none of these files may spell the model's name; each takes the vector's fields from `UNSET_VECTOR`.
 *
 * The scope is the files that remove a vector on their own: every tracked `server/src` source naming a vector removal field in a list, read
 * from the tree (an array or a projection holding the quoted or keyed name `embeddingModel` beside `embedding`), less the module that
 * owns the classes.
 *
 * Run: node --test testing/standalone/the-vector-field-lists-are-derived-not-written.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, SERVER_CODE_ROOTS, trackedSources } from './_sources.mjs';
import { stripComments, blankComments } from './_strip-comments.mjs';

const OWNER = 'server/src/sync/local-only-fields.ts';
/**
 * The removals Q-941 found spelled by hand, each with the derived list it must read: the vector's own (`UNSET_VECTOR`), or the chrono redaction
 * list, which this gate holds to `UNSET_VECTOR` in its own file. Each must be in the scan, so the scan cannot pass by not reading them.
 */
const KNOWN_REMOVERS = {
  'server/src/files/derived-fields.ts': 'UNSET_VECTOR',
  'server/src/brain/redacted-chrono-fields.ts': 'UNSET_VECTOR',
  'server/src/brain/chrono-redaction.ts': 'REDACTED_CHRONO_FIELDS',
};

/** The two names of a hand list as a quoted list member, whichever quote the file uses, and as an object key given a flag (a removal or a projection). */
const QUOTED = (name) => `['"\`]${name}['"\`]`;
const FLAGGED = (name) => `(?:\\b${name}|['"\`]${name}['"\`])\\s*:\\s*(?:''|""|-?\\d+|true|false|null)(?![\\w.])`;

/**
 * Whether the object at `at` is declared as a `Record<keyof X, ...>` (an exhaustive key map of a record type): the compiler refuses it until every key of
 * the record, the vector's among them, is named, so a field the vector gains cannot be left out of it. It lists every field of a document; it removes none.
 */
function isExhaustiveKeyMap(text, at) {
  const statement = text.slice(0, at).split(/[;}]\s*\n/).at(-1) ?? '';
  return /Record<[^;=]*\bkeyof\b/.test(statement);
}

/**
 * A hand list of the vector's fields: the quoted name beside the quoted vector name (single, double or backtick quotes), or an object giving both
 * names a flag, in either order (`$unset: { embedding: '', embeddingModel: '' }`, a projection `{ embedding: 1, embeddingModel: 1 }` or `: 0`).
 * An object that gives the fields a VALUE (the one module's write) is no hand list of a removal and is not reported here.
 */
function handLists(src) {
  const text = blankComments(src);
  const lines = src.split(/\r?\n/);
  const out = [];
  const patterns = [
    new RegExp(`\\[[^\\]]*${QUOTED('embedding')}[^\\]]*${QUOTED('embeddingModel')}[^\\]]*\\]`, 'g'),
    new RegExp(`\\[[^\\]]*${QUOTED('embeddingModel')}[^\\]]*${QUOTED('embedding')}[^\\]]*\\]`, 'g'),
    new RegExp(`\\{[^{}]*${FLAGGED('embedding')}[^{}]*${FLAGGED('embeddingModel')}[^{}]*\\}`, 'g'),
    new RegExp(`\\{[^{}]*${FLAGGED('embeddingModel')}[^{}]*${FLAGGED('embedding')}[^{}]*\\}`, 'g'),
  ];
  for (const re of patterns) {
    for (let m; (m = re.exec(text));) {
      if (isExhaustiveKeyMap(text, m.index)) continue;
      const line = text.slice(0, m.index).split('\n').length;
      out.push(`${line}: ${(lines[line - 1] ?? '').trim().slice(0, 120)}`);
    }
  }
  return out;
}

const SOURCES = trackedSources(SERVER_CODE_ROOTS, { ext: ['.ts'], specs: false, untracked: true, floor: 500 });

describe('the vector-field lists of a removal are derived from UNSET_VECTOR', () => {
  it('the files Q-941 found are read, and each takes the vector\'s fields from UNSET_VECTOR', () => {
    for (const [f, list] of Object.entries(KNOWN_REMOVERS)) {
      assert.ok(SOURCES.includes(f), `${f} is not a tracked source any more: re-point this gate`);
      const src = stripComments(readFileSync(join(REPO_ROOT, f), 'utf8'));
      assert.match(src, new RegExp(`\\b${list}\\b`), `${f} does not read the vector's fields from ${list}`);
      assert.doesNotMatch(src, /'embeddingModel'|\bembeddingModel:\s*1\b/, `${f} still spells the model's name by hand`);
    }
  });

  it('no source but the owner spells a list of the vector\'s fields', () => {
    const found = SOURCES.filter(f => f !== OWNER)
      .flatMap(f => handLists(readFileSync(join(REPO_ROOT, f), 'utf8')).map(l => `${f}:${l}`));
    assert.deepEqual(found, [], 'derive the list from Object.keys(UNSET_VECTOR) (sync/local-only-fields.ts) so a field the vector gains is removed with it');
  });

  it('the scan finds a planted hand list and passes a derived one', () => {
    assert.equal(handLists("const STRIPPED = ['embedding', 'embeddingModel', 'matchedText'];").length, 1);
    assert.equal(handLists("{ projection: { _id: 1, embedding: 1, embeddingModel: 1 } }").length, 1);
    assert.deepEqual(handLists("const STRIPPED = [...Object.keys(UNSET_VECTOR), 'matchedText'];\n// ['embedding', 'embeddingModel']"), []);
  });

  it('the scan finds every removal shape a hand-written list takes (an unset, a double-quoted list, an exclusion projection), and passes a write and a lone field', () => {
    const planted = {
      'an unset of both': "{ $unset: { embedding: '', embeddingModel: '', matchedText: '' } }",
      'an unset, model first': "{ $unset: { embeddingModel: '', embedding: '' } }",
      'an unset with quoted keys': "{ $unset: { 'embedding': '', \"embeddingModel\": '' } }",
      'a double-quoted list': 'const L = ["embedding", "embeddingModel", "matchedText"];',
      'a backtick list': 'const L = [`embeddingModel`, `embedding`];',
      'an exclusion projection': '{ projection: { embedding: 0, embeddingModel: 0 } }',
      'an inclusion projection': '{ projection: { _id: 1, embedding: 1, embeddingModel: 1 } }',
      'a flag of true': '{ embedding: true, embeddingModel: true }',
    };
    for (const [what, src] of Object.entries(planted)) assert.equal(handLists(src).length, 1, `${what} is not reported: ${src}`);
    assert.deepEqual(handLists('const FILE_KEYS: Readonly<Record<keyof FileMetaDoc, true>> = {\n  _id: true, embedding: true, embeddingModel: true,\n};'), [],
      'an exhaustive Record<keyof ...> key map was reported');
    assert.equal(handLists('const FILE_KEYS: Readonly<Record<string, true>> = {\n  _id: true, embedding: true, embeddingModel: true,\n};').length, 1,
      'a Record that is not keyed by keyof was let through');
    const passes = {
      'the write of the one module': 'return { embedding: result.vector, embeddingModel: result.model, embeddingConfiguration: result.configuration };',
      'the vector alone': "{ $unset: { embedding: '' } }",
      'the model alone in a projection': '{ _id: 1, embeddingModel: 1, matchedText: 1 }',
      'a list of one': "['embedding', 'matchedText']",
    };
    for (const [what, src] of Object.entries(passes)) assert.deepEqual(handLists(src), [], `${what} was reported as a hand list: ${src}`);
  });
});
