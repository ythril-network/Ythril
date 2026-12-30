/**
 * A source file of the web client, loaded into a node test as it stands: transpiled, and imported from a data URL.
 *
 * For a rule that the client and the server both hold, so that one test asks the two. A copy of the client's function in a test would only prove
 * that the copy is right. The file may import nothing, since a data URL has no folder to resolve a path from.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';
import { ts } from '../_shared/syntax-tree.mjs';

/** The exports of the client file `rel`, a path from the root of the repository. */
export async function clientModule(rel) {
  const source = readFileSync(join(REPO_ROOT, rel), 'utf8');
  assert.doesNotMatch(stripComments(source), /^\s*import\s/m, `${rel} imports something, so it cannot be loaded on its own`);
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
}
