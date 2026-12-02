/**
 * The part files of the space-act runner test run every row exactly once, and each opens only the spaces its rows use (Q-1040).
 *
 * ## The defect this refuses
 *
 * The space-act runner's 24 rows were one file that opened 22 spaces and ran 62.5 s in CI, over the 60 s a file may take (a file over it holds
 * its whole database shard). They are cut into part files over one helper (`_space-act-runner-cases.mjs`): each part is its own process and door
 * and opens only the spaces its rows name. Every part is green on its own rows, so a cut that gives a row no part, a part no file, or two files one
 * part is green everywhere while a row (or the retry it holds) runs nowhere. Asserted here, with no database:
 *
 * - every row has an integer part inside 0 to count-1, no part is empty, row names are unique, and at least the 24 rows the file held are there
 *   (a floor, so a dropped row is named, and an empty table cannot pass);
 * - every row names at least one space and every space it names is in the table of spaces (a space a row names that no door opens fails at its
 *   seed, loudly; one the table lists that no row uses is opened for nothing);
 * - over the real files: exactly `count` part files, each declares `const PART = <n>;` and asks `spaceActRunnerPart({ part: PART, ... })`, the name
 *   agrees with the index, the indexes are 0 to count-1 one file each, no file hands in a row list of its own, and no two files share a harness suite name;
 * - a planted set of files proves each of those problems is named.
 *
 * ## Seen red
 *
 * With `a-space-act-runner-runs-registers-and-retries-part-3-db.test.js` removed from the real set, the check named `no file runs part 2` and the file count (the
 * run is in the commit that added this file); the planted sets name the same.
 *
 * Run: node --test testing/standalone/the-parts-of-the-space-act-runner-test-run-every-row-once.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';
import { SPACE_ACT_RUNNER_PARTS, ALL_SPACES, spaceActRunnerRows, spacesOf, spaceActRunnerPart } from './_space-act-runner-cases.mjs';

/** The rows the file held before it was cut: a dropped row takes the table under this. */
const ROW_FLOOR = 24;
const STEM = 'a-space-act-runner-runs-registers-and-retries';

/** The part a file name says it is (0-based), or `undefined` for a file that is none of this test's parts. */
function partNamed(file) {
  const m = new RegExp(`(?:^|/)${STEM}(?:-part-(\\d+))?-db\\.test\\.js$`).exec(file);
  if (!m) return undefined;
  return m[1] === undefined ? 0 : Number(m[1]) - 1;
}

/** Every way the table of rows is wrong, as sentences. */
export function rowProblems(rows, count, allSpaces) {
  const v = [];
  if (rows.length < ROW_FLOOR) v.push(`only ${rows.length} row(s), below the ${ROW_FLOOR} the file held: a row was dropped`);
  const names = new Set();
  for (const r of rows) {
    if (names.has(r.name)) v.push(`the row '${r.name}' is in the table twice`);
    names.add(r.name);
    if (!Number.isInteger(r.part) || r.part < 0 || r.part >= count) v.push(`the row '${r.name}' is in part ${r.part}, outside 0 to ${count - 1}: no file runs it`);
    if (r.spaces.length === 0) v.push(`the row '${r.name}' names no space of the table: its part would open nothing for it`);
    for (const s of r.spaces) if (!allSpaces.includes(s)) v.push(`the row '${r.name}' names the space '${s}', which is not in the table`);
  }
  for (let p = 0; p < count; p++) if (!rows.some(r => r.part === p)) v.push(`part ${p} holds no row: it would pass and test nothing`);
  const used = new Set(rows.flatMap(r => r.spaces));
  for (const s of allSpaces) if (!used.has(s)) v.push(`the space '${s}' is in the table and no row uses it: a door would open it for nothing`);
  return v;
}

/** Every way the part files are wrong, as sentences; `files` is `[{ file, text }]` with comments stripped. */
export function partFileProblems(files, count) {
  const v = [];
  const mine = files.filter(f => partNamed(f.file) !== undefined);
  if (mine.length !== count) v.push(`the rows are cut into ${count} parts, and ${mine.length} file(s) are named for them`);
  const runBy = new Map();
  const suites = new Map();
  for (const { file, text } of mine) {
    const named = partNamed(file);
    const declared = /\bconst PART = (\d+);/.exec(text);
    if (!declared) { v.push(`${file} declares no \`const PART = <n>;\``); continue; }
    const index = Number(declared[1]);
    if (index !== named) v.push(`${file} runs part ${index}, not the part its name says (${named})`);
    if (index < 0 || index >= count) v.push(`${file} runs part ${index}, outside 0 to ${count - 1}`);
    if (!/\bspaceActRunnerPart\(\{\s*part: PART\b/.test(text)) v.push(`${file} does not ask spaceActRunnerPart({ part: PART, ... })`);
    // The standalone split runs a file with the database-backed ones only when it imports the database harness itself (not through a helper).
    if (!/from '\.\/_mongo-harness\.mjs'/.test(text)) v.push(`${file} does not import the database harness: the standalone split would run it with the pure files, with no database`);
    if (/\b(?:rows|cases|spaces)\s*:/.test(text)) v.push(`${file} hands in a row or space list of its own: the rows are cut by the helper's table alone`);
    runBy.set(index, [...(runBy.get(index) ?? []), file]);
    const suite = /suite:\s*'([^']+)'/.exec(text)?.[1];
    if (!suite) v.push(`${file} names no suite`);
    else suites.set(suite, [...(suites.get(suite) ?? []), file]);
  }
  for (let p = 0; p < count; p++) {
    const by = runBy.get(p) ?? [];
    if (by.length === 0) v.push(`no file runs part ${p}`);
    if (by.length > 1) v.push(`part ${p} of '${STEM}' is run by ${by.length} files: ${by.join(', ')}`);
  }
  for (const [suite, by] of suites) if (by.length > 1) v.push(`the suite name '${suite}' is shared by ${by.join(', ')}: parallel files would drop each other's database`);
  return v;
}

describe('the parts of the space-act runner test run every row once', () => {
  const rows = spaceActRunnerRows();

  it('every row has a part inside the range, no part is empty, and every space a row names is in the table and used', () => {
    assert.deepEqual(rowProblems(rows, SPACE_ACT_RUNNER_PARTS, ALL_SPACES), []);
  });

  it('the cut is real: a part opens only the spaces its rows name, and the parts together name every space', () => {
    const opened = [];
    for (let p = 0; p < SPACE_ACT_RUNNER_PARTS; p++) {
      const part = spaceActRunnerPart({ part: p, suite: `cover${p}` });
      const named = new Set(rows.filter(r => r.part === p).flatMap(r => r.spaces));
      assert.deepEqual([...part.spaces].sort(), [...named].sort(), `part ${p} opens spaces other than the ones its rows name`);
      assert.deepEqual(part.cases.map(c => c.name), rows.filter(r => r.part === p).map(r => r.name), `part ${p} does not run exactly its rows, in order`);
      assert.ok(part.spaces.length < ALL_SPACES.length, `part ${p} opens every space: the cut saves no setup`);
      opened.push(...part.spaces);
    }
    for (const s of ALL_SPACES) assert.ok(opened.includes(s), `no part opens '${s}'`);
    assert.deepEqual(spacesOf(() => 'wipe-a'), ['wipe-a'], 'the space derivation does not read a quoted name');
    assert.deepEqual(spacesOf(() => 'wipe-ab'), [], 'the space derivation matched a name inside another');
  });

  it('a part outside the range is refused', () => {
    assert.throws(() => spaceActRunnerPart({ part: SPACE_ACT_RUNNER_PARTS, suite: 'cover-x' }), /is not one of/);
    assert.throws(() => spaceActRunnerPart({ part: -1, suite: 'cover-x' }), /is not one of/);
  });

  it('names a row with no part, a part with no row, a dropped row, a row with no space and a space nobody uses (a planted table)', () => {
    const spaces = ['a-1', 'b-2'];
    const many = (n) => Array.from({ length: n }, (_, i) => ({ part: i % 2, name: `row ${i}`, spaces: [spaces[i % 2]] }));
    assert.deepEqual(rowProblems(many(ROW_FLOOR), 2, spaces), []);
    const problems = (rs, count = 2, all = spaces) => rowProblems(rs, count, all).join('\n');
    assert.match(problems(many(ROW_FLOOR - 1)), /below the 24 the file held/);
    assert.match(problems([...many(ROW_FLOOR - 1), { part: 2, name: 'lost', spaces: ['a-1'] }]), /'lost' is in part 2, outside 0 to 1/);
    assert.match(problems(many(ROW_FLOOR).map(r => ({ ...r, part: 0 }))), /part 1 holds no row/);
    assert.match(problems([...many(ROW_FLOOR - 1), { part: 0, name: 'bare', spaces: [] }]), /'bare' names no space/);
    assert.match(problems(many(ROW_FLOOR), 2, [...spaces, 'c-3']), /'c-3' is in the table and no row uses it/);
    assert.match(problems([...many(ROW_FLOOR - 1), { part: 0, name: 'x', spaces: ['z-9'] }]), /'z-9', which is not in the table/);
    assert.match(problems([...many(ROW_FLOOR), { part: 0, name: 'row 0', spaces: ['a-1'] }]), /'row 0' is in the table twice/);
  });

  it('the real part files are the parts 0 to count-1, one file each, each cut by spaceActRunnerPart with a suite of its own', () => {
    const files = readTrackedSources('testing/standalone', { ext: ['.test.js'], floor: 100 }).map(({ file, text }) => ({ file, text: stripComments(text) }));
    assert.deepEqual(partFileProblems(files, SPACE_ACT_RUNNER_PARTS), []);
  });

  it('names a missing part, a part run twice, a name that disagrees, a list of its own, a shared suite and a file that does not ask for its part (a planted set)', () => {
    const file = (name, index, { suite = `s${index}`, extra = '' } = {}) => ({
      file: `testing/standalone/${name}`,
      text: `import { mongoSkipReason } from './_mongo-harness.mjs';\nconst PART = ${index};\nconst x = spaceActRunnerPart({ part: PART, suite: '${suite}'${extra} });\n`,
    });
    const good = [file(`${STEM}-db.test.js`, 0), file(`${STEM}-part-2-db.test.js`, 1)];
    assert.deepEqual(partFileProblems(good, 2), []);
    const problems = (set, count = 2) => partFileProblems(set, count).join('\n');
    assert.match(problems(good.slice(0, 1)), /cut into 2 parts, and 1 file\(s\)[\s\S]*no file runs part 1/);
    assert.match(problems([good[0], file(`${STEM}-part-2-db.test.js`, 0)]), /not the part its name says \(1\)[\s\S]*part 0 of .* is run by 2 files/);
    assert.match(problems([good[0], file(`${STEM}-part-2-db.test.js`, 1, { extra: ', rows: [1]' })]), /row or space list of its own/);
    assert.match(problems([good[0], file(`${STEM}-part-2-db.test.js`, 1, { suite: 's0' })]), /suite name 's0' is shared/);
    assert.match(problems([good[0], { file: `testing/standalone/${STEM}-part-2-db.test.js`, text: 'const PART = 1;\nconst x = somethingElse({ part: PART });\n' }]), /does not ask spaceActRunnerPart/);
    assert.match(problems([good[0], { file: `testing/standalone/${STEM}-part-2-db.test.js`, text: 'spaceActRunnerPart({ part: 1 });\n' }]), /declares no `const PART/);
    assert.match(problems([good[0], { file: `testing/standalone/${STEM}-part-2-db.test.js`, text: 'const PART = 1;\nconst x = spaceActRunnerPart({ part: PART, suite: \'s1\' });\n' }]), /does not import the database harness/);
    assert.match(problems([...good, file(`${STEM}-part-3-db.test.js`, 2)]), /cut into 2 parts, and 3 file\(s\)[\s\S]*outside 0 to 1/);
  });
});
