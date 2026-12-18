/**
 * A test is declared in the test file that runs it — never in a helper module the test file imports.
 *
 * ## What this prevents
 *
 * Node records a test against the file that CALLS `it`, not the file it ran. `_write-landing-experiment.mjs` declared its
 * suite itself, so the 49 cases two test files ran were recorded under the helper: the gate that proves every test file ran
 * (`scripts/executed-tests.mjs`) named both test files as never run, and the timing record put their minutes on a helper
 * nobody runs. A helper that wants to share cases returns them as data and lets the test file declare them.
 *
 * ## The rule, derived
 *
 * Every tracked non-test module under `testing/` (a floor of them) imports none of `describe`, `it`, `test`, `suite` from
 * `node:test`. The fixtures under `_fixtures/` are excepted: they ARE test files, run by the reporter's own tests as such.
 *
 * A test file does not hand a declaring function it imports to a call either (`defineCases(it)`): the helper then calls it, and
 * node records each test under the helper just the same. `the-star-path-never-changes-an-answer-through-the-door-db` did, and
 * Full run 50386141238 named it as never run although its 15 tests passed in database shard 6. A file that binds the name again
 * itself (`for (const it of items)`, `function answered(it)`) is left out: there the name is no longer the import.
 *
 * Run: node --test testing/standalone/a-test-is-declared-where-it-runs.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { trackedSources, isTestFile, REPO_ROOT } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

/** An import of a declaring function from `node:test` (hooks such as `before` are not declarations, and are allowed). */
const declaresATest = (text) => {
  for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]node:test['"]/g)) {
    const names = m[1].split(',').map(s => s.trim().split(/\s+as\s+/)[0]);
    if (names.some(n => ['describe', 'it', 'test', 'suite'].includes(n))) return true;
  }
  return false;
};

/** The declaring names a file imports from `node:test`, each under the local name it is bound to. */
const declaringNames = (text) => {
  const names = [];
  for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]node:test['"]/g)) {
    for (const part of m[1].split(',')) {
      const [imported, local] = part.trim().split(/\s+as\s+/);
      if (['describe', 'it', 'test', 'suite'].includes(imported)) names.push(local ?? imported);
    }
  }
  return names;
};

/** A declaring name the file passes as an argument to a call, where the file does not bind that name again itself. */
const handsADeclarerAway = (text) => {
  // The import braces list the names too (`{ describe, it, before }`), so the search reads the text without its imports.
  const body = text.replace(/import\s*\{[^}]*\}\s*from\s*['"][^'"]+['"]/g, '');
  return declaringNames(text).filter((n) => {
    const rebound = new RegExp(`\\b(?:const|let|var)\\s+${n}\\b|function\\s*\\w*\\s*\\([^)]*\\b${n}\\b|\\(\\s*${n}\\s*[,)]\\s*=>`).test(body);
    return !rebound && new RegExp(`[(,]\\s*${n}\\s*[,)]`).test(body);
  });
};

describe('a test is declared where it runs', () => {
  it('no helper module under testing/ declares a test', () => {
    const helpers = trackedSources(['testing'], { ext: ['.mjs', '.js'], floor: 100 })
      .filter(f => !isTestFile(f) && !f.includes('/_fixtures/'));
    assert.ok(helpers.length >= 40, `only ${helpers.length} helper module(s) under testing/ — the scan has stopped reading`);
    const declaring = helpers.filter(f => declaresATest(stripComments(readFileSync(resolve(REPO_ROOT, f), 'utf8'))));
    assert.deepEqual(declaring, [],
      'these helpers declare tests, which node then records under the HELPER, not the test file that ran them: return the cases as data and declare them in the test file');
  });

  it('no test file hands a declaring function to a call', () => {
    const tests = trackedSources(['testing'], { ext: ['.mjs', '.js'], floor: 100 })
      .filter(f => isTestFile(f) && !f.includes('/_fixtures/'));
    assert.ok(tests.length >= 100, `only ${tests.length} test file(s) under testing/ — the scan has stopped reading`);
    const handing = tests.filter(f => handsADeclarerAway(stripComments(readFileSync(resolve(REPO_ROOT, f), 'utf8'))).length > 0);
    assert.deepEqual(handing, [],
      'these test files pass `it` (or another declaring function) to a helper, which node then records under the HELPER: let the helper return the cases and declare them here');
  });

  it('the hand-over rule reads a passed declarer and lets a rebound name through', () => {
    // The declarer's name is spliced in, so this file's own source never passes it and the scan above does not name this file.
    const d = 'it';
    const imp = `import { describe, ${d}, before } from 'node:test';\n`;
    assert.deepEqual(handsADeclarerAway(`${imp}describe('x', () => { defineCases(${d}); });`), [d]);
    assert.deepEqual(handsADeclarerAway(`${imp}register(name, ${d});`), [d]);
    assert.deepEqual(handsADeclarerAway(`import { test as t } from 'node:test';\nrun(${'t'});`), ['t']);
    assert.deepEqual(handsADeclarerAway(`${imp}${d}('a', () => {}); for (const [n, f] of cases) ${d}(n, f);`), []);
    assert.deepEqual(handsADeclarerAway(`${imp}async function answered(${d}) { return ${d}.text; } answered(${d});`), []);
    assert.deepEqual(handsADeclarerAway(`${imp}for (const ${d} of items) open(${d});`), []);
  });

  it('the rule reads a declaring import and lets a hook-only import through', () => {
    assert.ok(declaresATest("import { describe, it, before } from 'node:test';"));
    assert.ok(declaresATest("import { test as t } from 'node:test';"));
    assert.ok(!declaresATest("import { before, after } from 'node:test';"));
    assert.ok(!declaresATest("import assert from 'node:assert/strict';"));
  });
});
