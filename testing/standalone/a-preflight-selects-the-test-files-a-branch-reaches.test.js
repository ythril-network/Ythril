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
 * - a deleted test of any kind reaches only the tests that name it, because nothing imports a test; any other deleted file answers everything;
 * - the database budget runs every reached file within 10 recorded minutes, else the ones within two imports of a changed file, and names
 *   the rest as left to the Full run; the near files are kept nearest first and only while their recorded seconds fit the same budget, so no
 *   path runs past it.
 *
 * - every pure file that reads the tracked tree runs beside what a change reaches (Q-1100): a test lists the tree when it, or a module it
 *   reaches by import in any directory, calls trackedSources, readTrackedSources, testFiles or testBodies, runs `git ls-files`, or walks a
 *   directory. Such a gate reads files no import names, so the import walk alone never selects it; bundle-429's preflight passed while its
 *   first Full run failed four of them. The preflight's pure stage runs `pureSelection(reach)` and says how many readers it added; the database
 *   stage keeps the reached files alone (Q-1094's owner answer "Run reached ones").
 *
 * The planted trees are in memory (`selectReached` takes the sources); two cases read the real checkout, so the dist mapping and the tree
 * readers are held against the imports the repository really writes.
 *
 * Run: node --test testing/standalone/a-preflight-selects-the-test-files-a-branch-reaches.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as selector from '../_shared/reached-test-files.mjs';
import { selectReached, boundDatabaseFiles, graphSources, changedFiles } from '../_shared/reached-test-files.mjs';
import { makeScratchRepo } from '../_shared/scratch-git-repo.mjs';
import { escapeRegExp } from '../../scripts/_shared/escape-regexp.mjs';
import { REPO_ROOT } from './_sources.mjs';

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

  for (const test of ['client/src/app/pages/gone-page.component.spec.ts', 'testing/integration/gone.test.js', 'testing/standalone/gone-db.test.js']) {
    it(`a deleted test (${test}) adds nothing to what the rest of the change reaches: nothing imports a test`, () => {
      const alone = selectReached({ changed: ['server/src/db/leaf.ts'], sources: TREE });
      const r = selectReached({ changed: [test, 'server/src/db/leaf.ts'], deleted: [test], sources: TREE });
      assert.equal(r.everything, false, r.why);
      assert.deepEqual(r.files, alone.files);
    });

    it(`a deleted test (${test}) that a standalone test names selects that test`, () => {
      const r = selectReached({ changed: [test], deleted: [test], sources: [...TREE, S('testing/standalone/names-it.test.js', `readFileSync('${test}')`)] });
      assert.equal(r.everything, false, r.why);
      assert.deepEqual(r.files, ['testing/standalone/names-it.test.js']);
    });
  }

  for (const file of ['client/src/app/pages/gone-page.component.ts', 'testing/standalone/_gone-helper.mjs']) {
    it(`a deleted file that is no test (${file}) answers everything, also when a test names it`, () => {
      const r = selectReached({ changed: [file], deleted: [file], sources: [...TREE, S('testing/standalone/names-it.test.js', `readFileSync('${file}')`)] });
      assert.equal(r.everything, true, r.why);
      assert.match(r.why, new RegExp(escapeRegExp(file)));
    });
  }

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

/** A tree where three gates read the tracked tree by three routes and none imports the changed server file. */
const READERS_TREE = [
  ...TREE,
  S('testing/standalone/_sources.mjs', 'export function trackedSources(dirs) { return []; }\nexport const REPO_ROOT = ".";'),
  S('testing/standalone/lists-sources.test.js', "import { trackedSources } from './_sources.mjs';\nconst files = trackedSources(['server/src']);"),
  S('tools/flow-checks/a-probe.mjs', "import { execFileSync } from 'node:child_process';\nexport const files = () => execFileSync('git', ['ls-files']);"),
  S('testing/standalone/runs-a-probe.test.js', "import { files } from '../../tools/flow-checks/a-probe.mjs';"),
  S('testing/standalone/walks-a-folder.test.js', "import { readdirSync } from 'node:fs';\nfor (const f of readdirSync('docs/decisions')) {}"),
  S('testing/standalone/only-the-root.test.js', "import { REPO_ROOT } from './_sources.mjs';"),
  S('testing/standalone/_cycle-a.mjs', "import './_cycle-b.mjs';"),
  S('testing/standalone/_cycle-b.mjs', "import './_cycle-a.mjs';"),
  S('testing/standalone/in-a-cycle.test.js', "import './_cycle-a.mjs';"),
];
const READERS = ['testing/standalone/lists-sources.test.js', 'testing/standalone/runs-a-probe.test.js', 'testing/standalone/walks-a-folder.test.js'];

describe('reached-test-files: the gates that read the tracked tree run in every pure selection (Q-1100)', () => {
  it('the selector exports pureSelection and treeReaders', () => {
    assert.equal(typeof selector.pureSelection, 'function', 'reached-test-files.mjs exports no pureSelection');
    assert.equal(typeof selector.treeReaders, 'function', 'reached-test-files.mjs exports no treeReaders');
  });

  it('a change to one server source selects, for the pure stage, every gate that lists the tree, though none imports the change', () => {
    const r = selectReached({ changed: ['server/src/api/other.ts'], sources: READERS_TREE });
    assert.equal(r.everything, false, r.why);
    for (const f of READERS) assert.ok(!r.files.includes(f), `${f} is reached by import, so the plant tests nothing`);
    const pure = selector.pureSelection?.(r) ?? r;
    for (const f of READERS) assert.ok(pure.files.includes(f), `${f} lists the tree and was not selected`);
    assert.ok(pure.files.includes('testing/standalone/an-unrelated.test.js'), 'the file the change reaches by import was dropped');
  });

  it('a test that only takes REPO_ROOT, or sits in an import cycle that lists nothing, is no reader', () => {
    const readers = selector.treeReaders?.(READERS_TREE) ?? [];
    assert.deepEqual([...readers].sort(), READERS);
  });

  it('no changed file still selects nothing, and an everything answer stays everything', () => {
    const none = selector.pureSelection?.(selectReached({ changed: [], sources: READERS_TREE }));
    assert.deepEqual(none?.files, []);
    const all = selector.pureSelection?.(selectReached({ changed: ['package.json'], sources: READERS_TREE }));
    assert.equal(all?.everything, true);
  });

  it('the real checkout: the four gates bundle-429\'s first Full run failed are selected for a change to one server source', () => {
    const sources = graphSources();
    const r = selectReached({ changed: ['server/src/index.ts'], sources });
    assert.equal(r.everything, false, r.why);
    const pure = selector.pureSelection?.(r) ?? r;
    for (const g of ['column-filters', 'a-steerable-value-reaches-a-log-line-only-bounded', 'a-count-or-listing-is-read-on-a-space-of-its-own',
      'the-source-flow-probes-decide-from-the-code']) {
      const f = `testing/standalone/${g}.test.js`;
      assert.ok(sources.some(s => s.file === f), `${f} is not in this checkout`);
      assert.ok(pure.files.includes(f), `${f} reads the tree and is not selected for a server/src change`);
    }
  });

  it('the preflight\'s pure stage runs the pure selection and names how many tree readers it added; the database stage keeps the reached files', () => {
    const src = readFileSync(join(REPO_ROOT, 'scripts/preflight.mjs'), 'utf8');
    assert.match(src, /onlyReached\(runs, pureSelection\(reach\)\)/, 'the pure stage does not run pureSelection(reach)');
    assert.match(src, /tree reader/, 'the preflight log names no tree readers');
    // Two steps: the reached files without the ones this processor's database cannot run, then the budget over what is left.
    assert.match(src, /const here = leaveOutHere\(onlyReached\(runs, reach\)/, 'the database stage no longer starts from the reached files alone');
    assert.match(src, /boundDatabaseFiles\(here\.run,/, 'the database stage bounds something other than the reached files that can run here');
  });
});

describe('reached-test-files: the client specs that read server source as text', () => {
  const CLIENT_TREE = [
    ...TREE,
    S('client/src/app/testing/contract.spec.ts', "const SRC = readRepoSource('server/src/api/route.ts');"),
    S('client/src/app/testing/codes.ts', "const F = resolve(__dirname, '../../../../server/src/api/other.ts');"),
    S('client/src/app/pages/files/answers.spec.ts', "import { codes } from '../../testing/codes';"),
    S('client/src/app/core/plain.spec.ts', "// what 'server/src/api/route.ts' answers\nimport { a } from './plain';"),
  ];

  it('a server change selects each spec that names a server source, itself or through a helper, and none that only mentions one in a comment', () => {
    const r = selectReached({ changed: ['server/src/db/leaf.ts'], sources: CLIENT_TREE });
    assert.deepEqual(r.clientReaders, ['client/src/app/pages/files/answers.spec.ts', 'client/src/app/testing/contract.spec.ts']);
  });

  it('every partial answer names the list, empty when no spec reads what changed and for no change at all: the client stage reads it unasked', () => {
    for (const changed of [[], ['client/src/app/core/plain.spec.ts'], ['docs/a.md'], ['testing/standalone/a-star-spec.test.js']]) {
      const r = selectReached({ changed, sources: CLIENT_TREE });
      assert.equal(r.everything, false, r.why);
      assert.deepEqual(r.clientReaders, [], `changed: ${changed.join(', ') || 'nothing'}`);
    }
  });

  it('the real checkout: a change to one server source selects the contract specs, and the client stage runs them', () => {
    const r = selectReached({ changed: ['server/src/index.ts'], sources: graphSources() });
    for (const f of ['conversion-contract', 'vote-round-contract', 'space-act-contract']) {
      assert.ok(r.clientReaders?.includes(`client/src/app/testing/${f}.spec.ts`), `${f} reads server source and is not selected for a server/src change`);
    }
    assert.match(readFileSync(join(REPO_ROOT, 'scripts/preflight.mjs'), 'utf8'), /reach\.clientReaders/, 'the client stage does not run the specs that read server source');
  });
});

// The Full run of bundle-476 was red in two rules over the client's source that its green preflight had not run: no import leads from the changed file to them.
describe('reached-test-files: the client specs that read the client\'s own source as text', () => {
  const CLIENT_TREE = [
    ...TREE,
    S('client/src/app/testing/tree.ts', "export const all = () => execFileSync('git', ['ls-files', 'src/app']);"),
    S('client/src/app/testing/one-rule.spec.ts', "import { all } from './tree';"),
    S('client/src/app/pages/files/one-file.spec.ts', "const SRC = readFileSync(resolve(__dirname, './pane.component.ts'), 'utf8');"),
    S('client/src/app/pages/files/pane.component.ts', 'export class Pane {}'),
    S('client/src/app/testing/read.ts', "export const source = (f) => readFileSync(resolve(ROOT, f), 'utf8');"),
    S('client/src/app/pages/files/through-a-helper.spec.ts', "import { source } from '../../testing/read';\nconst SRC = source('src/app/pages/files/pane.component.ts');"),
    S('client/src/app/pages/files/built-name.spec.ts', "for (const n of ['pane', 'list']) readFileSync(resolve(__dirname, `./${n}.component.ts`), 'utf8');"),
    S('client/src/app/core/api.spec.ts', "const ALL = JSON.parse(readFileSync(resolve(__dirname, '../testing/fixtures/answers.json'), 'utf8'));"),
    S('client/src/app/core/words.spec.ts', "const EN = JSON.parse(readFileSync('public/assets/i18n/en.json', 'utf8'));"),
    S('client/src/app/core/plain.spec.ts', "// readFileSync('src/app/pages/files/pane.component.ts')\nimport { a } from './plain';"),
    S('client/src/app/core/no-reader.spec.ts', "expect(shown).toBe('pane.component.ts');"),
    S('client/src/app/testing/server-codes.spec.ts', "const F = readFileSync('../server/src/api/other.ts', 'utf8');"),
  ];
  // Run on every client change: one lists the tree, the other puts its file's name together at run time, so no text says which file it reads.
  const ALWAYS = ['client/src/app/pages/files/built-name.spec.ts', 'client/src/app/testing/one-rule.spec.ts'];
  const PANE = 'client/src/app/pages/files/pane.component.ts';
  const OF_PANE = [...ALWAYS, 'client/src/app/pages/files/one-file.spec.ts', 'client/src/app/pages/files/through-a-helper.spec.ts'].sort();
  const readersOf = (...changed) => {
    const r = selectReached({ changed, sources: CLIENT_TREE });
    assert.equal(r.everything, false, r.why);
    return r.clientReaders;
  };

  it('a change of any client source selects each spec that lists the tree, itself or through a helper, or builds the name of the file it reads', () => {
    assert.deepEqual(readersOf('client/src/app/core/other.component.ts'), ALWAYS);
  });

  it('a changed file selects also each spec that names it and reads files, itself or through a helper; one that does not read, or names it in a comment, stays out', () => {
    assert.deepEqual(readersOf(PANE), OF_PANE);
  });

  it('a changed fixture selects the spec that reads it by its path, and not the readers of another file', () => {
    assert.deepEqual(readersOf('client/src/app/testing/fixtures/answers.json'), ['client/src/app/core/api.spec.ts', ...ALWAYS]);
  });

  it('a change of a server source alone selects none of them, and one of both sides selects both kinds', () => {
    assert.deepEqual(readersOf('server/src/db/leaf.ts'), ['client/src/app/testing/server-codes.spec.ts']);
    assert.deepEqual(readersOf('server/src/db/leaf.ts', PANE), [...OF_PANE, 'client/src/app/testing/server-codes.spec.ts'].sort());
  });

  it('no change of a client source selects none', () => {
    for (const changed of [[], ['docs/a.md'], ['testing/standalone/a-star-spec.test.js']]) assert.deepEqual(readersOf(...changed), [], `changed: ${changed.join(', ') || 'nothing'}`);
  });

  it('the real checkout: the two rules that were red on GitHub alone are selected by the files that broke them', () => {
    const sources = graphSources();
    for (const [changed, rule] of [['client/src/app/core/removed-fields.ts', 'one-plain-object-question'], ['client/src/app/pages/brain/record-drawer.component.ts', 'the-active-language-has-one-reader']]) {
      const { clientReaders } = selectReached({ changed: [changed], sources });
      assert.ok(clientReaders.includes(`client/src/app/testing/${rule}.spec.ts`), `a change of ${changed} does not select ${rule}`);
    }
  });
});

describe('reached-test-files: the files a branch changes', () => {
  it('a renamed file counts as its old name gone and its new name added, committed or not: who names the old one is not in the graph', () => {
    const { dir, git, cleanup } = makeScratchRepo({ prefix: 'reached-rename-' });
    try {
      const body = Array.from({ length: 20 }, (_, i) => `export const v${i} = ${i};\n`).join('');
      writeFileSync(join(dir, 'committed.ts'), body);
      writeFileSync(join(dir, 'staged.ts'), body.replaceAll('v', 'w'));
      git('add', '.');
      git('commit', '-q', '-m', 'base');
      git('checkout', '-q', '-b', 'work');
      git('mv', 'committed.ts', 'committed-new.ts');
      git('commit', '-q', '-m', 'rename');
      git('mv', 'staged.ts', 'staged-new.ts');
      const r = changedFiles({ root: dir, upstream: 'main' });
      assert.deepEqual(r.changed, ['committed-new.ts', 'committed.ts', 'staged-new.ts', 'staged.ts']);
      assert.deepEqual(r.deleted, ['committed.ts', 'staged.ts']);
    } finally {
      cleanup();
    }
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
