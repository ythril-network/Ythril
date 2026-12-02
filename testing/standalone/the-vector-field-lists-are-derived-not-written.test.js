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

/** A hand list of the vector's fields: the quoted name beside the quoted vector name, or a projection keying both to 1. */
function handLists(src) {
  const text = blankComments(src);
  const lines = src.split(/\r?\n/);
  const out = [];
  const patterns = [
    /\[[^\]]*'embedding'[^\]]*'embeddingModel'[^\]]*\]/g,
    /\[[^\]]*'embeddingModel'[^\]]*'embedding'[^\]]*\]/g,
    /\{[^{}]*\bembedding:\s*1\b[^{}]*\bembeddingModel:\s*1\b[^{}]*\}/g,
  ];
  for (const re of patterns) {
    for (let m; (m = re.exec(text));) {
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
    const passes = {
      'the write of the one module': 'return { embedding: result.vector, embeddingModel: result.model, embeddingConfiguration: result.configuration };',
      'the vector alone': "{ $unset: { embedding: '' } }",
      'the model alone in a projection': '{ _id: 1, embeddingModel: 1, matchedText: 1 }',
      'a list of one': "['embedding', 'matchedText']",
    };
    for (const [what, src] of Object.entries(passes)) assert.deepEqual(handLists(src), [], `${what} was reported as a hand list: ${src}`);
  });
});
