/**
 * A web worker of the client answers its own requests only (Q-1121).
 *
 * ## The rule
 *
 * A `*.worker.ts` registers its message listener when it is loaded inside a worker. So no worker may load another worker's file, directly or
 * through what it imports: both listeners would then answer the same request, and the one it is not meant for answers `failed`, which ends the run.
 *
 * ## How it is proven
 *
 * The client unit tests cannot see it: they call the handlers directly, and no worker scope exists there. So the imports are followed from every
 * tracked `*.worker.ts` under `client/src/app` through the client's own files (type-only imports are left out, they load nothing), first on planted
 * files where a worker reaches another through an index, then on the tree.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { readTrackedSources } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

const ROOT = 'client/src/app';
const isWorker = (file) => file.endsWith('.worker.ts');

/** The relative modules `text` loads when it runs: `import type` and `export type` load nothing. */
function loadedBy(text) {
  const from = /\b(import|export)\b(\s+type\b)?[^;'"`]*?\bfrom\s*(['"])([^'"\n]+)\3|\bimport\s*\(?\s*(['"])([^'"\n]+)\5/g;
  return [...stripComments(text).matchAll(from)].filter((m) => !m[2]).map((m) => m[4] ?? m[6]).filter((s) => s.startsWith('.'));
}

/** Each path from a worker to another worker's file, as `a -> b -> c`; the first found for each pair. */
function workersReached(files) {
  const text = new Map(files.map((f) => [f.file, f.text]));
  const resolve = (file, spec) => {
    const at = posix.normalize(posix.join(posix.dirname(file), spec));
    return [at, `${at}.ts`, `${at}/index.ts`].find((p) => text.has(p));
  };
  const out = [];
  for (const start of [...text.keys()].filter(isWorker)) {
    const seen = new Set([start]), queue = [[start]];
    while (queue.length) {
      const path = queue.shift();
      for (const spec of loadedBy(text.get(path.at(-1)))) {
        const next = resolve(path.at(-1), spec);
        if (!next || seen.has(next)) continue;
        seen.add(next);
        if (isWorker(next)) out.push([...path, next].map((p) => posix.relative(ROOT, p)).join(' -> '));
        else queue.push([...path, next]);
      }
    }
  }
  return out;
}

describe("a client worker loads no other worker's listener", () => {
  it('names a planted worker that reaches another through an index, and not one that takes only its types', () => {
    const found = workersReached([
      { file: `${ROOT}/a/one.worker.ts`, text: "import { x } from '../b';" },
      { file: `${ROOT}/b/index.ts`, text: "export * from './two.worker';" },
      { file: `${ROOT}/b/two.worker.ts`, text: "import type { One } from '../a/one.worker';\n// import '../a/one.worker';" },
    ]);
    assert.deepEqual(found, ['a/one.worker.ts -> b/index.ts -> b/two.worker.ts']);
  });

  it('finds none in the client', () => {
    const tree = readTrackedSources(ROOT, { ext: '.ts', floor: 100 }).filter((f) => !f.file.endsWith('.spec.ts'));
    const workers = tree.filter((f) => isWorker(f.file));
    assert.ok(workers.length >= 2, `only ${workers.length} workers read: the reader looks in the wrong place`);
    const found = workersReached(tree);
    console.log(`${workers.length} workers over ${tree.length} files, ${found.length} reach another worker's file`);
    assert.deepEqual(found, []);
  });
});
