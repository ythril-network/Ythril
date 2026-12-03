/**
 * A walk's hop reads its edges in one round trip.
 *
 * Each hop of a graph walk reads the frontier's edges with a bound: the walk's budget plus one probe row. The
 * driver's first batch is 101 rows by default, so a hop that read more than that (a hub holding 400 edges) paid a
 * `getMore` round trip of its own on every hop. The bundle-274 bench probe saw one per hop on recall's batched row
 * walk. Asking for the whole bound in the first batch, as `readByIds` does, makes a hop one command.
 *
 * Every bounded edge read of a walk is held here: recall's frontier read (shared by the per-seed and the batched
 * walk) and the standalone traverse's hop.
 *
 * Run: node --test testing/standalone/a-walk-hop-reads-its-edges-in-one-batch.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripComments } from './_strip-comments.mjs';
import { bodyOf } from './_structural-window.mjs';
import { escapeRegExp } from '../../scripts/_shared/escape-regexp.mjs';

const read = (p) => stripComments(readFileSync(p, 'utf8'));

/** Each walk's bounded edge read: the file, the function, and the bound its limit is given, as written. */
const READS = [
  ['server/src/brain/recall-seed-traversal.ts', 'readFrontierEdges', 'limit'],
  ['server/src/brain/traverse-graph.ts', 'traverseGraph', 'hopBudget + 1'],
];

describe('a walk hop reads its edges in one batch', () => {
  for (const [file, fn, bound] of READS) {
    it(`${fn} asks for its whole bound in the first batch`, () => {
      const body = bodyOf(read(file), fn);
      assert.match(body, new RegExp(`\\.limit\\(${escapeRegExp(bound)}\\)`), `${fn} no longer bounds its edge read by ${bound}`);
      assert.match(body, new RegExp(`batchSize(?:\\(|:\\s*)${escapeRegExp(bound)}\\b`),
        `${fn} reads up to ${bound} edges but leaves the first batch at the driver's 101 rows, so a larger hop pays a getMore`);
    });
  }
});
