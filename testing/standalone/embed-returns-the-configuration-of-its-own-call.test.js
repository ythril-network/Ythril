/**
 * `embed()` answers the configuration ITS OWN call ran under, beside the vector (`EmbeddingResult.configuration`, Q-941, bundle-357).
 *
 * ## Why from the call and never read again
 *
 * Every stored vector carries `embeddingConfiguration`, and a rebuild that fails keeps a vector whose mark is the configuration in force.
 * A mark read from the configuration AFTER the call would name a configuration changed while the call was queued or in flight, and a
 * vector of the old one would then pass for current. So the mark is built inside `embed()`, at both return sites, from the configuration
 * that call read once and from what the call measured:
 *  - model: the HTTP path's configured model of the call; the local path's model the inference process says it used;
 *  - width: the measured length of the vector (a vector narrower than configured is never current, R5);
 *  - prefix scheme: the effective scheme of the call's configuration.
 *
 * Each case changes the configuration while the call is in flight (inside the stub, before it answers) and expects the mark of the
 * configuration the call started under.
 *
 * Run: node --test testing/standalone/embed-returns-the-configuration-of-its-own-call.test.js (after `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { listenOnLoopback } from '../_shared/local-server.mjs';
import { createScriptedHost } from './_scripted-inference-host.mjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-b357-embed-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
process.env['DATA_ROOT'] = path.join(tmpDir, 'data');

let server, local, embedding, localInference;
/** Runs inside the stub, before it answers: the window in which the configuration changes under the call. */
let duringCall = () => {};
let width = 3;

describe('embed() returns the configuration of its own call', () => {
  before(async () => {
    server = http.createServer((req, res) => {
      req.on('data', () => {});
      req.on('end', () => {
        duringCall();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ embedding: Array.from({ length: width }, (_, i) => (i + 1) / 10) }] }));
      });
    });
    local = await listenOnLoopback(server);
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({ instanceId: 'b357e', instanceLabel: 'b357e', spaces: [], networks: [], tokens: [] }));
    (await import('../../server/dist/config/loader.js')).loadConfig();
    embedding = await import('../../server/dist/brain/embedding.js');
    localInference = await import('../../server/dist/brain/local-inference.js');
  });

  after(async () => {
    localInference?._setLocalInferenceForTests?.(null);
    await local?.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  beforeEach(() => {
    process.env['EMBEDDING_MODEL'] = 'model-a';
    process.env['EMBEDDING_DIMENSIONS'] = '4';
    delete process.env['EMBEDDING_PREFIX_SCHEME'];
    duringCall = () => {};
  });

  it('HTTP: the call\'s model, the measured width and the call\'s effective scheme, though all three change while it runs', async () => {
    process.env['EMBEDDING_URL'] = local.url;
    width = 3;
    duringCall = () => {
      process.env['EMBEDDING_MODEL'] = 'model-b';
      process.env['EMBEDDING_DIMENSIONS'] = '8';
      process.env['EMBEDDING_PREFIX_SCHEME'] = 'qwen';
    };
    const r = await embedding.embed('a passage');
    assert.equal(r.model, 'model-a');
    assert.equal(r.vector.length, 3);
    assert.equal(r.configuration, JSON.stringify(['model-a', 3, 'none']),
      'the mark is not the configuration the call ran under (re-read after the call, or the configured width instead of the measured one)');
  });

  it('local: the model the inference process used, the measured width and the call\'s effective scheme', async () => {
    delete process.env['EMBEDDING_URL'];
    const host = createScriptedHost();
    host.behaviour = async (r) => {
      process.env['EMBEDDING_PREFIX_SCHEME'] = 'none';
      process.env['EMBEDDING_MODEL'] = 'model-b';
      return { vector: [0.1, 0.2, 0.3, 0.4], modelId: `${r.modelId}-as-loaded`, inferenceMs: 1 };
    };
    localInference._setLocalInferenceForTests(host);
    try {
      const r = await embedding.embed('a passage');
      assert.equal(r.model, 'model-a-as-loaded');
      assert.equal(r.configuration, JSON.stringify(['model-a-as-loaded', 4, 'nomic']),
        'the mark is not the configuration the call ran under');
    } finally {
      localInference._setLocalInferenceForTests(null);
    }
  });
});
