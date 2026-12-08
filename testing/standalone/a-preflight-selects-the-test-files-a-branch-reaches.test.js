/**
 * Local preflight runs the standalone test files a branch's changes reach, and every one when it cannot tell (Q-1094, Q-1095).
 *
 * The selector is `testing/_shared/reached-test-files.mjs`. Its rule, held here case by case:
 *
 * - a change in a server source selects the database file that imports it through `server/dist` (premise P1), and nothing else;
 * - a change no test imports selects nothing;
 * - a change reached only through a `.mjs` helper beside the tests selects the spec that imports the helper (premise P3);
 * - a package file, a lockfile, a tsconfig, a harness file (`testing/_init/**`, `testing/_shared/**`, `scripts/preflight.mjs`,
 *   `scripts/_shared/**`) and a file the graph cannot place each answer EVERYTHING, with that file named as the reason: the guard is inside
 *   the module, so no caller can drop it, and an unknown answer is never an empty selection;
 * - the database budget runs every reached file within 10 recorded minutes, else the ones within two imports of a changed file, and names
 *   the rest as left to the Full run; the near files are kept nearest first and only while their recorded seconds fit the same budget, so no
 *   path runs past it.
 *
 * The planted trees are in memory (`selectReached` takes the sources); one case reads the real checkout, so the dist mapping is held against
 * the imports the repository really writes.
 *
 * Run: node --test testing/standalone/a-preflight-selects-the-test-files-a-branch-reaches.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { selectReached, boundDatabaseFiles, graphSources } from '../_shared/reached-test-files.mjs';
import { escapeRegExp } from '../../scripts/_shared/escape-regexp.mjs';

const S = (file, code = '') => ({ file, code });

/** A small tree: a server leaf, a server module importing it, a db file and a pure file importing the server, a helper and its spec. */
const TREE = [
  S('server/src/db/leaf.ts', 'export const x = 1;'),
  S('server/src/api/route.ts', "import { x } from '../db/leaf.js';"),
  S('server/src/api/other.ts', 'export const y = 2;'),
  S('testing/standalone/a-route-writes-db.test.js', "import { r } from '../../server/dist/api/route.js';"),
  S('testing/standalone/a-leaf-is-pure.test.js', "import { x } from '../../server/dist/db/leaf.js';"),
  S('testing/standalone/an-unrelated.test.js', "import { y } from '../../server/dist/api/other.js';"),
  S('testing/standalone/_star-path.mjs', "export { y } from '../../server/dist/api/star.js';"),
  S('server/src/api/star.ts', 'export const y = 3;'),
  S('testing/standalone/a-star-spec.test.js', "import { y } from './_star-path.mjs';"),
  S('testing/standalone/reads-a-fixture.test.js', "readFileSync('testing/fixtures/sample.ttl')"),
];

describe('reached-test-files: which standalone files a change reaches', () => {
  it('a change in a server source selects the db file that imports it through server/dist, and the file that imports it two steps away', () => {
    const r = selectReached({ changed: ['server/src/db/leaf.ts'], sources: TREE });
    assert.equal(r.everything, false, r.why);
    assert.deepEqual(r.files, ['testing/standalone/a-leaf-is-pure.test.js', 'testing/standalone/a-route-writes-db.test.js']);
  });

  it('a change no test imports selects nothing, and says so', () => {
    const r = selectReached({ changed: ['server/src/api/unused.ts'], sources: [...TREE, S('server/src/api/unused.ts', 'export {}')] });
    assert.equal(r.everything, false, r.why);
    assert.deepEqual(r.files, []);
  });

  it('a change reached only through a .mjs helper beside the tests selects the spec (premise P3)', () => {
    const r = selectReached({ changed: ['server/src/api/star.ts'], sources: TREE });
    assert.deepEqual(r.files, ['testing/standalone/a-star-spec.test.js']);
  });

  it('a file a test names by its path, with no import, selects that test', () => {
    const r = selectReached({ changed: ['testing/fixtures/sample.ttl'], sources: TREE });
    assert.deepEqual(r.files, ['testing/standalone/reads-a-fixture.test.js']);
  });

  it('docs and Markdown reach no imported test (the text stage and the source gates run them every time)', () => {
    const r = selectReached({ changed: ['docs/testing/README.md', 'CHANGELOG.md'], sources: TREE });
    assert.equal(r.everything, false);
    assert.deepEqual(r.files, []);
  });

  for (const trigger of ['package.json', 'server/package.json', 'package-lock.json', 'server/tsconfig.json', 'client/tsconfig.spec.json',
    'testing/_init/run-standalone.mjs', 'testing/_shared/standalone-split.mjs', 'scripts/preflight.mjs', 'scripts/_shared/preflight-stages.mjs',
    'schema/src/index.ts', '.github/workflows/unknown.yml']) {
    it(`a change to ${trigger} answers everything, naming that file`, () => {
      const r = selectReached({ changed: ['server/src/db/leaf.ts', trigger], sources: TREE });
      assert.equal(r.everything, true, `${trigger} left the answer partial: ${r.why}`);
      assert.match(r.why, new RegExp(escapeRegExp(trigger)));
      assert.equal(r.files.length, TREE.filter(s => s.file.endsWith('.test.js')).length);
    });
  }

  it('a deleted server source answers everything (what imported it is not in the graph any more)', () => {
    const r = selectReached({ changed: ['server/src/api/gone.ts'], deleted: ['server/src/api/gone.ts'], sources: TREE });
    assert.equal(r.everything, true);
    assert.match(r.why, /gone\.ts/);
  });

  it('near(2) holds the files within two imports of a changed file, and a changed test itself', () => {
    const r = selectReached({ changed: ['server/src/db/leaf.ts', 'testing/standalone/an-unrelated.test.js'], sources: TREE });
    assert.deepEqual(r.near(1), ['testing/standalone/a-leaf-is-pure.test.js', 'testing/standalone/an-unrelated.test.js']);
    assert.deepEqual(r.near(2), ['testing/standalone/a-leaf-is-pure.test.js', 'testing/standalone/a-route-writes-db.test.js', 'testing/standalone/an-unrelated.test.js']);
  });

  it('nearest(2) lists the same files nearest first: a changed test, then one import away, then two', () => {
    const r = selectReached({ changed: ['server/src/db/leaf.ts', 'testing/standalone/an-unrelated.test.js'], sources: TREE });
    assert.deepEqual(r.nearest(2), [
      'testing/standalone/an-unrelated.test.js',
      'testing/standalone/a-leaf-is-pure.test.js',
      'testing/standalone/a-route-writes-db.test.js',
    ]);
    assert.deepEqual(r.nearest(0), ['testing/standalone/an-unrelated.test.js']);
  });

  it('the real checkout: a server source a -db file imports through server/dist selects that file', () => {
    const sources = graphSources();
    const db = sources.find(s => /-db\.test\.js$/.test(s.file) && /server\/dist\/[\w/-]+\.js/.test(s.code));
    assert.ok(db, 'no -db file imports server/dist in this checkout');
    const target = `server/src/${db.code.match(/server\/dist\/([\w/-]+)\.js/)[1]}.ts`;
    const r = selectReached({ changed: [target], sources });
    assert.equal(r.everything, false, r.why);
    assert.ok(r.files.includes(db.file), `${target} did not select ${db.file}`);
    assert.ok(r.files.length < sources.filter(s => s.file.endsWith('.test.js')).length, 'a leaf change selected every file');
  });
});

describe('reached-test-files: the 10-minute database budget', () => {
  const times = { 'a-db.test.js': 400, 'b-db.test.js': 300, 'c-db.test.js': 100 };
  it('runs every reached file whose recorded seconds sum within the budget', () => {
    const b = boundDatabaseFiles(['a-db.test.js', 'c-db.test.js'], { times, near: [] });
    assert.deepEqual(b.run, ['a-db.test.js', 'c-db.test.js']);
    assert.deepEqual(b.left, []);
  });
  it('over the budget, runs the near files and names the rest as left to the Full run', () => {
    const b = boundDatabaseFiles(['a-db.test.js', 'b-db.test.js', 'c-db.test.js'], { times, near: ['c-db.test.js'] });
    assert.deepEqual(b.run, ['c-db.test.js']);
    assert.deepEqual(b.left, ['a-db.test.js', 'b-db.test.js']);
    assert.match(b.why, /left to the Full run/);
  });
  it('a near set that alone records more than the budget is kept nearest first until the budget is spent, and the rest named as left', () => {
    const big = { 'n0-db.test.js': 300, 'n1-db.test.js': 200, 'n1b-db.test.js': 200, 'n2-db.test.js': 150, 'far-db.test.js': 500 };
    const reached = ['far-db.test.js', 'n2-db.test.js', 'n1b-db.test.js', 'n1-db.test.js', 'n0-db.test.js'];
    const nearestFirst = ['n0-db.test.js', 'n1-db.test.js', 'n1b-db.test.js', 'n2-db.test.js'];
    const b = boundDatabaseFiles(reached, { times: big, near: nearestFirst });
    assert.deepEqual(b.run, ['n0-db.test.js', 'n1-db.test.js']);
    assert.deepEqual(b.left, ['far-db.test.js', 'n2-db.test.js', 'n1b-db.test.js']);
    assert.ok(b.run.reduce((s, f) => s + big[f], 0) <= 600, 'the files run record more than the 10-minute budget');
    assert.match(b.why, /left to the Full run/);
  });
  it('a near file that is not reached is never run, and the nearest reached file that alone exceeds the budget stops the run there', () => {
    const b = boundDatabaseFiles(['heavy-db.test.js', 'light-db.test.js'], { times: { 'heavy-db.test.js': 900, 'light-db.test.js': 10 }, near: ['gone-db.test.js', 'heavy-db.test.js', 'light-db.test.js'] });
    assert.deepEqual(b.run, []);
    assert.deepEqual(b.left, ['heavy-db.test.js', 'light-db.test.js']);
  });
  it('a file with no recorded time weighs the median of the recorded ones, never nothing', () => {
    const b = boundDatabaseFiles(['a-db.test.js', 'b-db.test.js', 'new-db.test.js'], { times, near: [] });
    assert.equal(b.seconds, 1100);
    assert.deepEqual(b.run, []);
  });
});
