/**
 * Which configuration was a vector made under, and is it the one in force? A leaf module answers the first half
 * (`brain/embedding-configuration.ts`, Q-941, bundle-357); the two questions that read the configuration in force sit beside the embedder
 * (`brain/embedding.ts`), because the leaf must stay out of the import cycle the configuration loader is in.
 *
 * ## Why a leaf
 *
 * The reindex compared run targets with a private `sameTarget`, and the rebuild could not ask the question at all: nothing recorded which
 * configuration made a stored vector, so a stand-in answered "not current" for every record and a rebuild under a wrong key unset every
 * vector on its last try. The mark (`embeddingConfiguration`) is the JSON array `[model, width, prefixScheme]`:
 *  - a colon-joined string collides on Ollama tags (`nomic-embed-text:latest` + `768` + `none` reads two ways);
 *  - an object compares order-sensitively in Mongo.
 *
 * ## The table
 *
 *  - `configurationMark(target)`: the array string, the width as a number whatever type it came in;
 *  - `sameConfiguration(a, b)`: model, width (as numbers) and prefix scheme equal; an absent `a` is never the same;
 *  - `configurationInForce()`: the configured model and width, and the EFFECTIVE prefix scheme (`auto` resolved);
 *  - `isMarkOfConfigurationInForce(stored)`: true only for a string equal to the mark of the configuration in force WHEN ASKED; anything
 *    that is not a string (absent, null, a number, an array, an object) answers false, never a throw.
 *
 * Run: node --test testing/standalone/the-embedding-configuration-leaf-answers-its-one-question.test.js (after `npm run build` in server/)
 */
import { describe, it, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-b357-leaf-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
process.env['DATA_ROOT'] = path.join(tmpDir, 'data');
const ENV = ['EMBEDDING_URL', 'EMBEDDING_MODEL', 'EMBEDDING_DIMENSIONS', 'EMBEDDING_PREFIX_SCHEME'];
const saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]));
for (const k of ENV) delete process.env[k];

let leaf;
before(async () => {
  fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({ instanceId: 'leaf', instanceLabel: 'leaf', spaces: [], networks: [], tokens: [] }));
  (await import('../../server/dist/config/loader.js')).loadConfig();
  // The two questions about the configuration IN FORCE read the configuration, so they live beside the embedder (`embedding.ts`): the leaf
  // must not import the configuration loader, which sits in the server's largest import cycle.
  const { configurationInForce, isMarkOfConfigurationInForce } = await import('../../server/dist/brain/embedding.js');
  leaf = { ...await import('../../server/dist/brain/embedding-configuration.js'), configurationInForce, isMarkOfConfigurationInForce };
});
afterEach(() => { for (const k of ENV) delete process.env[k]; });
process.on('exit', () => {
  for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
});

describe('configurationMark', () => {
  it('is the JSON array of model, width and scheme, with the width a number whatever type it came in', () => {
    assert.equal(leaf.configurationMark({ model: 'm', dimensions: 768, prefixScheme: 'nomic' }), '["m",768,"nomic"]');
    assert.equal(leaf.configurationMark({ model: 'm', dimensions: '768', prefixScheme: 'nomic' }), '["m",768,"nomic"]');
  });

  it('does not collide on an Ollama tag, which a colon-joined string would', () => {
    const a = leaf.configurationMark({ model: 'nomic-embed-text:latest', dimensions: 768, prefixScheme: 'none' });
    const b = leaf.configurationMark({ model: 'nomic-embed-text', dimensions: 768, prefixScheme: 'none' });
    assert.notEqual(a, b);
    assert.deepEqual(JSON.parse(a), ['nomic-embed-text:latest', 768, 'none']);
  });

  it('differs when any one of the three differs', () => {
    const base = { model: 'm', dimensions: 4, prefixScheme: 'none' };
    const mark = leaf.configurationMark(base);
    for (const over of [{ model: 'n' }, { dimensions: 5 }, { prefixScheme: 'nomic' }]) {
      assert.notEqual(leaf.configurationMark({ ...base, ...over }), mark, JSON.stringify(over));
    }
  });
});

describe('sameConfiguration', () => {
  const t = { model: 'm', dimensions: 4, prefixScheme: 'none' };
  it('rows', () => {
    assert.equal(leaf.sameConfiguration(undefined, t), false, 'an absent target is never the same');
    assert.equal(leaf.sameConfiguration({ ...t }, t), true);
    assert.equal(leaf.sameConfiguration({ ...t, dimensions: '4' }, t), true, 'the width compares as a number');
    assert.equal(leaf.sameConfiguration({ ...t, model: 'n' }, t), false);
    assert.equal(leaf.sameConfiguration({ ...t, dimensions: 5 }, t), false);
    assert.equal(leaf.sameConfiguration({ ...t, prefixScheme: 'nomic' }, t), false);
    assert.equal(leaf.sameConfiguration({ ...t, prefixScheme: null }, { ...t, prefixScheme: undefined }), true, 'a missing scheme is one value');
  });
});

describe('configurationInForce', () => {
  it('the configured model and width, and the effective scheme: none behind an HTTP endpoint under auto, nomic for the bundled model', () => {
    process.env['EMBEDDING_MODEL'] = 'model-a';
    process.env['EMBEDDING_DIMENSIONS'] = '4';
    process.env['EMBEDDING_URL'] = 'http://127.0.0.1:9';
    assert.deepEqual({ ...leaf.configurationInForce() }, { model: 'model-a', dimensions: 4, prefixScheme: 'none' });
    delete process.env['EMBEDDING_URL'];
    assert.deepEqual({ ...leaf.configurationInForce() }, { model: 'model-a', dimensions: 4, prefixScheme: 'nomic' });
    process.env['EMBEDDING_PREFIX_SCHEME'] = 'qwen';
    assert.equal(leaf.configurationInForce().prefixScheme, 'qwen');
  });
});

describe('isMarkOfConfigurationInForce', () => {
  it('true for the mark of the configuration in force, false for every other mark', () => {
    process.env['EMBEDDING_MODEL'] = 'model-a';
    process.env['EMBEDDING_DIMENSIONS'] = '4';
    process.env['EMBEDDING_URL'] = 'http://127.0.0.1:9';
    assert.equal(leaf.isMarkOfConfigurationInForce('["model-a",4,"none"]'), true);
    for (const other of ['["model-b",4,"none"]', '["model-a",8,"none"]', '["model-a",4,"nomic"]', '["model-a","4","none"]', 'model-a:4:none']) {
      assert.equal(leaf.isMarkOfConfigurationInForce(other), false, other);
    }
  });

  it('anything that is not a string answers false and never throws', () => {
    process.env['EMBEDDING_MODEL'] = 'model-a';
    for (const v of [undefined, null, 4, ['model-a', 4, 'none'], { model: 'model-a' }, true]) {
      assert.equal(leaf.isMarkOfConfigurationInForce(v), false, JSON.stringify(v));
    }
  });

  it('reads the configuration when asked, not when loaded: a change of scheme makes the same mark not current', () => {
    process.env['EMBEDDING_MODEL'] = 'model-a';
    process.env['EMBEDDING_DIMENSIONS'] = '4';
    process.env['EMBEDDING_URL'] = 'http://127.0.0.1:9';
    const mark = leaf.configurationMark(leaf.configurationInForce());
    assert.equal(leaf.isMarkOfConfigurationInForce(mark), true);
    process.env['EMBEDDING_PREFIX_SCHEME'] = 'nomic';
    assert.equal(leaf.isMarkOfConfigurationInForce(mark), false, 'the answer was decided from a configuration read earlier');
    delete process.env['EMBEDDING_PREFIX_SCHEME'];
    process.env['EMBEDDING_DIMENSIONS'] = '8';
    assert.equal(leaf.isMarkOfConfigurationInForce(mark), false);
  });
});
