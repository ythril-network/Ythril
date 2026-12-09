/**
 * Every piece of work the server starts and does not wait for goes through `util/background-work.ts`, or is allowed by name with its
 * reason (Q-1096, bundle-446).
 *
 * ## The failure that bought it
 *
 * The server started one-shot work behind its answers with a bare `void f()`: an audit row, a snapshot, a conversion run, a sweep. Nothing
 * held a handle on it, so a test that needed the work done had nothing to wait on and polled on a timer (78 test files), which costs run time
 * and turns red on a loaded runner. A rejection of such work was nobody's and became an unhandled rejection, and a shutdown closed the
 * database under work that was still running. `util/background-work.ts` holds every start, so a test and the shutdown can wait for it.
 *
 * ## What it refuses
 *
 * 1. **A `void` start.** A `void` whose operand is a call, or a property read off a call (`void f()`, `void a.b()`, `void import('x').then(...)`,
 *    `void (async () => {})()`, `void join(k, j).promise`), in every tracked `.ts` file under `SERVER_CODE_ROOTS`, read from the syntax tree.
 *    `void 0` and `void value` start nothing and are not read.
 * 2. **A floating promise.** A call whose type is a promise, used as a bare statement with no `void`, no `await` and no handler (`.catch(h)`,
 *    `.then(a, b)`): the same start with the `void` forgotten, which rule 1 cannot see. Read with the server's type checker (`serverProgram`):
 *    the server runs no ESLint, so `no-floating-promises` has no home there, and this is that rule over the same tree.
 *
 * ## Exceptions
 *
 * Only in `every-background-start-is-tracked.allow.json`: `entries` for rule 1, `floating` for rule 2, `excluded` for a folder neither reads.
 * A row names its site by file, the outermost named function around it (`within`, `<module>` at top level) and the callee up to its first
 * parenthesis (`call`), with a `count` when the same name starts more than one: never by line, so an edit above a site does not churn the
 * file. A row needs a reason of six words or more and a `reviewBy` that has not passed. `class` is `loop` (a process-lifetime worker),
 * `timer` (a tick that starts the next round), `other` (whose reason says what the caller waits on instead, so it holds the word "wait"),
 * or `pending` (a site a later slice of Q-1096 converts, named by `slice`; refused once that slice is in {@link SLICES_DONE}). A row that
 * matches fewer sites than its count is stale and fails, naming itself.
 *
 * ## Seen red
 *
 * Before the module existed and before any row was written, rule 1 listed the census sites of the design (`E:/TMP/Ythril/log/b446/gate-red.txt`
 * keeps the run), and each planted case below failed as it names.
 *
 * Run: node --test testing/standalone/every-background-start-is-tracked.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { trackedSources, REPO_ROOT, SERVER_CODE_ROOTS, isTestFile } from './_sources.mjs';
import { ts, parseSource, walkEveryNode, lineOf, unwrapExpression, outermostFunctionOf } from '../_shared/syntax-tree.mjs';
import { serverProgram } from '../_shared/server-program.mjs';

const ALLOW_FILE = 'every-background-start-is-tracked.allow.json';
const ALLOW = JSON.parse(readFileSync(new URL(`./${ALLOW_FILE}`, import.meta.url), 'utf8'));

/** The slices of Q-1096 whose sites are converted: a `pending` row of one of them is refused. A slice adds its name when it ends. */
const SLICES_DONE = Object.freeze(['S2', 'S3', 'S4', 'S5', 'S6']);

/** The classes a row may have, closed. */
const CLASSES = Object.freeze(['loop', 'timer', 'other', 'pending']);

/** A reason shorter than this many words says nothing a reviewer can check. */
const MIN_REASON_WORDS = 6;

/** The folders neither rule reads, each with its reason in the allow file. */
const EXCLUDED = ALLOW.excluded.map(e => e.path);
const isExcluded = (file) => EXCLUDED.some(p => file.startsWith(p));

/** The name a function is known by: its declaration, the variable or property it is assigned to, else `<anonymous>`. */
function nameOfFunction(fn) {
  if (fn.name && (ts.isIdentifier(fn.name) || ts.isStringLiteral(fn.name) || ts.isPrivateIdentifier(fn.name))) return fn.name.text;
  const p = fn.parent;
  if (p && (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) && p.name && ts.isIdentifier(p.name)) return p.name.text;
  return '<anonymous>';
}

/** Where a site is, for a row: the outermost function around it by name, or `<module>`. */
const withinOf = (node) => { const outer = outermostFunctionOf(node); return outer ? nameOfFunction(outer) : '<module>'; };

/** The callee of a call up to its first parenthesis, whitespace collapsed: `restampConvertedAtBoot`, `import`, `<iife>` for `(async () => {})()`. */
function callNameOf(call, sf) {
  const head = call.getText(sf).split('(')[0].replace(/\s+/g, '');
  return head === '' ? '<iife>' : head;
}

/** The call a `void` operand starts: the operand itself, or the call a property read is taken off (`join(k, j).promise`). Else null. */
function startedCall(operand) {
  let e = unwrapExpression(operand);
  while (e && (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e))) {
    if (ts.isCallExpression(unwrapExpression(e.expression))) return unwrapExpression(e.expression);
    e = unwrapExpression(e.expression);
  }
  return e && ts.isCallExpression(e) ? e : null;
}

/** Rule 1 over one source: every `void` start, as `{ file, line, within, call }`. */
export function voidStartsIn(file, text) {
  const sf = parseSource(file, text);
  const out = [];
  walkEveryNode(sf, (n) => {
    if (!ts.isVoidExpression(n)) return;
    const call = startedCall(n.expression);
    if (!call) return;
    out.push({ file, line: lineOf(sf, n), within: withinOf(n), call: callNameOf(call, sf) });
  });
  return out;
}

/**
 * Judge the sites against the rows: `hits` are sites no row covers, `bad` are rows refused (a short reason, a past or missing review date,
 * an unknown class, an `other` that names no wait, a `pending` row of a finished slice, a stale row). Shared by both rules and the planted cases.
 */
export function judge(sites, rows, { today, slicesDone = SLICES_DONE, label = 'entries' }) {
  const groups = new Map();
  for (const s of sites) {
    const k = JSON.stringify([s.file, s.within, s.call]);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  const hits = [];
  const bad = [];
  const covered = new Map();
  rows.forEach((r, i) => {
    const name = `${label}[${i}] ${r.file} ${r.within} ${r.call}`;
    const words = String(r.reason ?? '').trim().split(/\s+/).filter(Boolean).length;
    if (words < MIN_REASON_WORDS) bad.push(`${name}: its reason has ${words} word(s), fewer than ${MIN_REASON_WORDS}`);
    if (!r.reviewBy) bad.push(`${name}: no reviewBy date`);
    else if (r.reviewBy < today) bad.push(`${name}: past its review date ${r.reviewBy}`);
    if (!CLASSES.includes(r.class)) bad.push(`${name}: class '${r.class}' is not one of ${CLASSES.join(', ')}`);
    if (r.class === 'other' && !/wait/i.test(r.reason ?? '')) bad.push(`${name}: an 'other' row says what the caller waits on instead, and this reason does not`);
    if (r.class === 'pending' && slicesDone.includes(r.slice)) bad.push(`${name}: pending for ${r.slice}, which is done: convert the site`);
    if (r.class === 'pending' && !r.slice) bad.push(`${name}: a pending row names its slice`);
    const k = JSON.stringify([r.file, r.within, r.call]);
    const count = r.count ?? 1;
    const found = groups.get(k)?.length ?? 0;
    if (found < count) bad.push(`${name}: stale, matches ${found} site(s) of its count ${count}: remove or lower it`);
    covered.set(k, (covered.get(k) ?? 0) + count);
  });
  for (const [k, group] of groups) {
    const allowed = covered.get(k) ?? 0;
    if (group.length > allowed) hits.push(...group.map(s => `${s.file}:${s.line} ${s.within} ${s.call}`));
  }
  return { hits, bad };
}

const today = () => new Date().toISOString().slice(0, 10);

const sources = () => trackedSources(SERVER_CODE_ROOTS, { ext: ['.ts'], floor: 100 })
  .filter(file => !isTestFile(file) && !isExcluded(file))
  .map(file => ({ file, text: readFileSync(join(REPO_ROOT, file), 'utf8') }));

/** Handled: a `.catch(h)` or a `.then(a, b)` as the outermost call. */
function isHandled(call) {
  const callee = unwrapExpression(call.expression);
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const m = callee.name.text;
  return (m === 'catch' && call.arguments.length >= 1) || (m === 'then' && call.arguments.length >= 2);
}

/** A type a statement would leave floating: one with a callable `then`, or a union holding one. */
function isThenable(checker, type) {
  if (type.isUnion()) return type.types.some(t => isThenable(checker, t));
  const then = type.getProperty('then');
  if (!then) return false;
  const thenType = checker.getTypeOfSymbol(then);
  return thenType.getCallSignatures().length > 0;
}

/** Rule 2 over source files of a program: every bare call statement whose value is a promise and nobody handles, as rule 1's sites. */
export function floatingPromisesIn(sourceFiles, checker, pathOf) {
  const out = [];
  for (const sf of sourceFiles) {
    const file = pathOf(sf.fileName);
    walkEveryNode(sf, (n) => {
      if (!ts.isExpressionStatement(n)) return;
      const e = unwrapExpression(n.expression);
      if (n.expression.kind === ts.SyntaxKind.AwaitExpression || !e || !ts.isCallExpression(e) || isHandled(e)) return;
      if (!isThenable(checker, checker.getTypeAtLocation(e))) return;
      out.push({ file, line: lineOf(sf, n), within: withinOf(n), call: callNameOf(e, sf) });
    });
  }
  return out;
}

/** Fixture sources, parsed and type-checked in memory with the server's compiler options. */
function checkFixture(files) {
  const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, lib: ['lib.es2022.d.ts'], strict: true, noEmit: true, types: [] };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (name, lang) => (files[name] !== undefined ? parseSource(name, files[name]) : read(name, lang));
  host.fileExists = (name) => files[name] !== undefined || ts.sys.fileExists(name);
  host.readFile = (name) => files[name] ?? ts.sys.readFile(name);
  const program = ts.createProgram({ rootNames: Object.keys(files), options, host });
  return floatingPromisesIn(Object.keys(files).map(f => program.getSourceFile(f)), program.getTypeChecker(), (p) => p);
}

const ROOT = SERVER_CODE_ROOTS[0];

describe('every background start is tracked', () => {
  it('rule 1: no `void` start outside the allow file, and every row is still needed and well formed', (t) => {
    const sites = sources().flatMap(({ file, text }) => voidStartsIn(file, text));
    const { hits, bad } = judge(sites, ALLOW.entries, { today: today() });
    t.diagnostic(`void starts: ${sites.length}; rows: ${ALLOW.entries.length}, pending: ${ALLOW.entries.filter(r => r.class === 'pending').length}`);
    assert.deepEqual(hits, [], 'work started with a bare `void` that nothing tracks: start it with startInBackground (server/src/util/background-work.ts), '
      + `or allow it in ${ALLOW_FILE} with its class and reason:\n  ${hits.join('\n  ')}`);
    assert.deepEqual(bad, [], `${ALLOW_FILE}:\n  ${bad.join('\n  ')}`);
  });

  it('rule 1 sees the lifetime loop it allows: without its row the brain worker\'s loop is refused', () => {
    const sites = sources().flatMap(({ file, text }) => voidStartsIn(file, text));
    assert.ok(sites.length >= ALLOW.entries.length, `only ${sites.length} void starts were read: the scan is broken`);
    const rows = ALLOW.entries.filter(r => !(r.file.endsWith('brain/embed-worker.ts') && r.call === 'loop'));
    assert.equal(rows.length, ALLOW.entries.length - 1, 'the allow file has exactly one row for the brain worker\'s loop');
    const { hits } = judge(sites, rows, { today: today() });
    assert.ok(hits.some(h => /brain\/embed-worker\.ts:\d+ startBrainEmbeddingWorker loop$/.test(h)), `the loop was not refused: ${hits.join('; ')}`);
  });

  it('rule 2: no floating promise outside the allow file, and every row is still needed and well formed', (t) => {
    const { serverSources, schemaSources, checker, repoPath } = serverProgram();
    const files = [...serverSources(), ...schemaSources()].filter(sf => { const p = repoPath(sf.fileName); return !isTestFile(p) && !isExcluded(p); });
    assert.ok(files.length >= 300, `only ${files.length} source files were read: the program is broken`);
    const sites = floatingPromisesIn(files, checker, repoPath);
    const { hits, bad } = judge(sites, ALLOW.floating, { today: today(), label: 'floating' });
    t.diagnostic(`floating promises: ${sites.length}; rows: ${ALLOW.floating.length}`);
    assert.deepEqual(hits, [], 'a promise left floating: await it, hand it a .catch, or start it with startInBackground (server/src/util/background-work.ts); '
      + `or allow it in ${ALLOW_FILE} under "floating":\n  ${hits.join('\n  ')}`);
    assert.deepEqual(bad, [], `${ALLOW_FILE}:\n  ${bad.join('\n  ')}`);
  });

  describe('planted cases', () => {
    const file = `${ROOT}/planted.ts`;
    const day = '2026-12-08';
    const row = (over) => ({ file, within: 'f', call: 'startSweep', class: 'other', reason: 'the caller waits on the answer it already holds', reviewBy: '2027-01-01', ...over });

    it('1. a planted `void startSweep();` is refused, naming file:line', () => {
      const { hits } = judge(voidStartsIn(file, 'export function f() {\n  void startSweep();\n}\n'), [], { today: day });
      assert.deepEqual(hits, [`${file}:2 f startSweep`]);
    });

    it('2. a planted `void import(\'./x.js\').then(m => m.f());` is refused', () => {
      const { hits } = judge(voidStartsIn(file, "void import('./x.js').then(m => m.f());\n"), [], { today: day });
      assert.deepEqual(hits, [`${file}:1 <module> import`]);
    });

    it('3. a planted `void (async () => {})();` is refused, and a property read off a call too; `void 0` and `void x` are not', () => {
      const text = 'export const g = () => {\n  void (async () => {})();\n  void join(k, j).promise;\n  void 0;\n  void x;\n};\n';
      const { hits } = judge(voidStartsIn(file, text), [], { today: day });
      assert.deepEqual(hits, [`${file}:2 g <iife>`, `${file}:3 g join`]);
    });

    it('4. a row whose site was deleted is stale and names itself', () => {
      const { hits, bad } = judge(voidStartsIn(file, 'export function f() {}\n'), [row()], { today: day });
      assert.deepEqual(hits, []);
      assert.equal(bad.length, 1);
      assert.match(bad[0], /^entries\[0\] .*planted\.ts f startSweep: stale, matches 0 site\(s\) of its count 1/);
    });

    it('5. a row with a four-word reason is refused', () => {
      const { bad } = judge(voidStartsIn(file, 'export function f() {\n  void startSweep();\n}\n'), [row({ class: 'loop', reason: 'it is a loop' })], { today: day });
      assert.deepEqual(bad, [`entries[0] ${file} f startSweep: its reason has 4 word(s), fewer than 6`]);
    });

    it('6. a pending row whose slice is done is refused; so is a past date and an `other` that names no wait', () => {
      const sites = voidStartsIn(file, 'export function f() {\n  void startSweep();\n}\n');
      const pending = row({ class: 'pending', slice: 'S2', reason: 'converted by the slice that owns audit rows' });
      assert.deepEqual(judge(sites, [pending], { today: day, slicesDone: [] }).bad, []);
      assert.deepEqual(judge(sites, [pending], { today: day, slicesDone: ['S2'] }).bad, [`entries[0] ${file} f startSweep: pending for S2, which is done: convert the site`]);
      assert.match(judge(sites, [row()], { today: '2027-02-01' }).bad.join(), /past its review date 2027-01-01/);
      assert.match(judge(sites, [row({ reason: 'nothing observable follows this call at all' })], { today: day }).bad.join(), /names no wait|does not/);
    });

    it('7. a floating promise is found by its type; awaited, voided, handled and non-promise calls are not', () => {
      const name = '/planted/floating.ts';
      const text = [
        'async function f(): Promise<number> { return 1; }',
        'function g(): number { return 1; }',
        'export async function h() {',
        '  f();',
        '  f().then(() => 2);',
        '  f().finally(() => undefined);',
        '  await f();',
        '  void f();',
        '  f().catch(() => 0);',
        '  f().then(() => 1, () => 0);',
        '  g();',
        '  const p = f(); await p;',
        '}',
        '',
      ].join('\n');
      const found = checkFixture({ [name]: text });
      assert.deepEqual(found.map(s => `${s.line} ${s.within} ${s.call}`), ['4 h f', '5 h f', '6 h f']);
    });
  });
});
