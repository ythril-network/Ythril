/**
 * No database test file (`*-db.test.js`) reads the tracked tree: a source gate lives in a pure file, where the local preflight runs it.
 *
 * ## What it prevents
 *
 * The local preflight runs the pure test files and no database file; those run only in CI's Full run. A source gate written inside a
 * database file therefore passes every local preflight and fails only in CI. Bundle-443 hit this: the gate that keeps every caller on
 * the guarded kind lookup sat in an-edge-endpoint-of-an-unknown-kind-fails-no-caller-db.test.js, and a new caller in graph-cloud.ts
 * failed the Full run after a local pass. That gate now has its own file.
 *
 * ## How it is checked
 *
 * A database file that imports `trackedSources` (the reader every source gate walks the tree with) is a database file holding a source
 * gate. The files that held one when this gate was written are listed in {@link HELD}: a ratchet. A new one fails, and a file that no
 * longer holds one must leave the list, so the list only shrinks.
 *
 * Run: node --test testing/standalone/a-database-test-file-holds-no-source-gate.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** Database files that held a source gate on 2026-12-10. Move a file's gate into a pure file, then drop it here. */
const HELD = new Set([
  'testing/standalone/a-failing-space-does-not-stop-the-dupe-scanner-db.test.js',
  'testing/standalone/a-pull-never-passes-an-uncommitted-position-db.test.js',
  'testing/standalone/a-pulled-file-is-recorded-and-processed-db.test.js',
  'testing/standalone/a-reindex-boot-failure-is-retried-by-the-tick-db.test.js',
  'testing/standalone/a-retired-record-stays-retired-when-rewritten-db.test.js',
  'testing/standalone/a-write-inside-a-seq-hold-always-ends-db.test.js',
  'testing/standalone/an-order-only-field-orders-and-is-never-returned-db.test.js',
  'testing/standalone/every-counter-writer-keeps-the-positions-marker-db.test.js',
  'testing/standalone/every-file-deletion-leaves-a-positioned-marker-db.test.js',
  'testing/standalone/every-last-sync-writer-stamps-both-db.test.js',
  'testing/standalone/every-position-read-is-index-served-db.test.js',
  'testing/standalone/identical-bytes-skip-media-pipeline-db.test.js',
  'testing/standalone/the-rdf-space-state-reads-its-schema-part-through-the-cache-db.test.js',
]);

const IMPORTS_TREE_READER = /import\s*\{[^}]*\btrackedSources\b[^}]*\}\s*from\s*['"]\.\/_sources\.mjs['"]/;

/** Every tracked database test file. */
function databaseTestFiles() {
  return execFileSync('git', ['ls-files', '--', 'testing/**/*-db.test.js'], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

describe('a database test file holds no source gate', () => {
  it('the detector finds the tree reader in an import and nowhere else', () => {
    assert.ok(IMPORTS_TREE_READER.test(`import { trackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';`));
    assert.ok(!IMPORTS_TREE_READER.test(`import { openTestMongo } from './_mongo-harness.mjs';`));
    assert.ok(!IMPORTS_TREE_READER.test(`// trackedSources from './_sources.mjs'`));
  });

  it('no database file outside the held list imports the tree reader', () => {
    const files = databaseTestFiles();
    assert.ok(files.length > 0, 'git ls-files listed no database test file: the pattern no longer matches the tree');
    const holding = files.filter(f => IMPORTS_TREE_READER.test(readFileSync(f, 'utf8')));
    assert.deepEqual(holding.filter(f => !HELD.has(f)), [],
      'a database test file holds a source gate, which the local preflight never runs: move the gate into a pure file');
    assert.deepEqual([...HELD].filter(f => !holding.includes(f)), [],
      'a held file no longer holds a source gate: drop it from HELD, so the list only shrinks');
  });
});
