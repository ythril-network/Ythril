/**
 * Every background start that is handed a promise the caller already began goes through `detachedFromWriteRequest`, or is allowed by name with its reason
 * (Q-961 S15 fix round 6, finding F2; `server/src/util/background-work.ts`, `util/write-request-scope.ts`).
 *
 * ## The failure that bought it
 *
 * `holdInBackground(kind, key, work)` and `trackInBackground(kind, key, work)` take work that has BEGUN, in the caller's turn. A caller inside a write request began
 * it inside that request, so the work inherited the request through async context and went on after the request ended: its writes joined a request that was over
 * (refused under strict mode, and in the server unmarked, seen in part by the triple index). Ten starters did it (a space act, a schema conversion, a network
 * cycle, a unit stamp, the wipe round's acts and additions, the converted-values sweep). `startInBackground` detaches its work itself; the other two cannot, so the
 * caller begins the work inside `detachedFromWriteRequest(() => work)`.
 *
 * ## What it refuses
 *
 * A call of `holdInBackground` or `trackInBackground` in a tracked `server/src` file whose third argument is anything but a call of `detachedFromWriteRequest`: a call
 * made in the caller's turn, a promise held in a variable, a chain over either. A site that cannot be inside a request (a boot step, a tick, a timer, a callback of
 * the store's own) or whose work writes nothing the index reads is a row of `every-held-background-start-is-detached-from-its-write-request.allow.json`, with the
 * reason. The coalescing runner detaches its job itself (`sync/coalescing-runner.ts`); the two registrations it makes name the promise it began detached.
 *
 * ## Exceptions
 *
 * Only in the allow file: a row names its site by file, the outermost named function around it (`within`, `<module>` at top level), the callee and the kind
 * (`call`, `holdInBackground:space-act`), with a `count` when the same pair starts more than one. A row needs a reason of six words or more and a `reviewBy` that
 * has not passed; a row that matches fewer sites than its count is stale and fails, naming itself. The count of rows is part of the failure's message.
 *
 * ## Seen red
 *
 * On f1bb96db0 the rule listed the starters of finding F2: `spaces/door-acts.ts` startSpaceAct, `sync/governance.ts` startRoundConversion,
 * `sync/network-cycle-runner.ts` inCycle, `spaces/unit-stamp-start.ts` startUnitStampsOfChange, `spaces/apply-wipe-round.ts` (two), `brain/converted-sweep.ts` (four).
 * The planted cases remove the wrapper from a site of the tree and fail as named.
 *
 * Run: node --test testing/standalone/every-held-background-start-is-detached-from-its-write-request.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { trackedSources, REPO_ROOT, SERVER_CODE_ROOTS, isTestFile } from './_sources.mjs';
import { ts, parseSource, walkEveryNode, lineOf, unwrapExpression, outermostFunctionOf } from '../_shared/syntax-tree.mjs';

const ALLOW = JSON.parse(readFileSync(new URL('./every-held-background-start-is-detached-from-its-write-request.allow.json', import.meta.url), 'utf8'));
/** The starts that take work already begun. */
const HELD = Object.freeze(['holdInBackground', 'trackInBackground']);
const MIN_REASON_WORDS = 6;
const EXCLUDED = ALLOW.excluded.map(e => e.path);

/** The name a function is known by: its declaration, the variable or property it is assigned to, else `<anonymous>`. */
function nameOfFunction(fn) {
  if (fn.name && (ts.isIdentifier(fn.name) || ts.isStringLiteral(fn.name))) return fn.name.text;
  const p = fn.parent;
  if (p && (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) && p.name && ts.isIdentifier(p.name)) return p.name.text;
  return '<anonymous>';
}
const withinOf = (node) => { const outer = outermostFunctionOf(node); return outer ? nameOfFunction(outer) : '<module>'; };
const isDetached = (e) => e !== undefined && ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'detachedFromWriteRequest';

/** Whether `node` holds a call of `detachedFromWriteRequest` anywhere in it. */
function holdsDetached(node) {
  let found = false;
  walkEveryNode(node, (m) => { if (isDetached(m)) found = true; });
  return found;
}

/**
 * Whether the work `arg` names was begun detached: a call of `detachedFromWriteRequest`, or a name (`const started = ... detachedFromWriteRequest(() => ...)`, or
 * `started = detachedFromWriteRequest(...)`) that the same file binds to an expression holding one.
 */
function isBeganDetached(sf, arg) {
  const e = unwrapExpression(arg);
  if (isDetached(e)) return true;
  if (!ts.isIdentifier(e)) return false;
  let bound = false;
  walkEveryNode(sf, (m) => {
    if (ts.isVariableDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === e.text && m.initializer && holdsDetached(m.initializer)) bound = true;
    if (ts.isBinaryExpression(m) && m.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(m.left) && m.left.text === e.text && holdsDetached(m.right)) bound = true;
  });
  return bound;
}

/** Every held start of `text` whose work is not begun inside `detachedFromWriteRequest`, as `{ file, line, within, call }`. */
export function undetachedStartsIn(file, text) {
  const sf = parseSource(file, text);
  const out = [];
  walkEveryNode(sf, (n) => {
    if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || !HELD.includes(n.expression.text) || n.arguments.length < 3) return;
    if (isBeganDetached(sf, n.arguments[2])) return;
    const kind = ts.isStringLiteral(n.arguments[0]) ? n.arguments[0].text : '<kind>';
    out.push({ file, line: lineOf(sf, n), within: withinOf(n), call: `${n.expression.text}:${kind}` });
  });
  return out;
}

/** `text` with the first `detachedFromWriteRequest(() => work)` replaced by `work`: the shape the rule refuses, taken from the tree itself. */
export function withoutTheWrapper(file, text) {
  const sf = parseSource(file, text);
  let target = null;
  walkEveryNode(sf, (n) => {
    if (target === null && isDetached(n) && n.arguments[0] && ts.isArrowFunction(n.arguments[0]) && !ts.isBlock(n.arguments[0].body)) target = n;
  });
  if (target === null) return null;
  return text.slice(0, target.getStart(sf)) + target.arguments[0].body.getText(sf) + text.slice(target.end);
}

/** Judge the sites against the rows: `hits` are sites no row covers, `bad` are rows refused. */
export function judge(sites, rows, today) {
  const key = (s) => JSON.stringify([s.file, s.within, s.call]);
  const groups = new Map();
  for (const s of sites) groups.set(key(s), [...groups.get(key(s)) ?? [], s]);
  const bad = [];
  const covered = new Map();
  rows.forEach((r, i) => {
    const name = `entries[${i}] ${r.file} ${r.within} ${r.call}`;
    const words = String(r.reason ?? '').trim().split(/\s+/).filter(Boolean).length;
    if (words < MIN_REASON_WORDS) bad.push(`${name}: its reason has ${words} word(s), fewer than ${MIN_REASON_WORDS}`);
    if (!r.reviewBy) bad.push(`${name}: no reviewBy date`); else if (r.reviewBy < today) bad.push(`${name}: past its review date ${r.reviewBy}`);
    const k = JSON.stringify([r.file, r.within, r.call]);
    const found = groups.get(k)?.length ?? 0;
    if (found < (r.count ?? 1)) bad.push(`${name}: stale, matches ${found} site(s) of its count ${r.count ?? 1}: remove or lower it`);
    covered.set(k, (covered.get(k) ?? 0) + (r.count ?? 1));
  });
  const hits = [];
  for (const [k, group] of groups) if (group.length > (covered.get(k) ?? 0)) hits.push(...group.map(s => `${s.file}:${s.line} ${s.within} ${s.call}`));
  return { hits, bad };
}

const today = () => new Date().toISOString().slice(0, 10);
const sources = () => trackedSources(SERVER_CODE_ROOTS, { ext: ['.ts'], floor: 100 })
  .filter(file => !isTestFile(file) && !EXCLUDED.some(p => file.startsWith(p)))
  .map(file => ({ file, text: readFileSync(join(REPO_ROOT, file), 'utf8') }));

/** The sites of the starters finding F2 named, as files of the tree: each is planted without its wrapper below. */
const F2_FILES = Object.freeze(['server/src/spaces/door-acts.ts', 'server/src/sync/governance.ts', 'server/src/sync/network-cycle-runner.ts', 'server/src/spaces/unit-stamp-start.ts',
  'server/src/spaces/apply-wipe-round.ts', 'server/src/brain/converted-sweep.ts']);

describe('every held background start is detached from its write request', () => {
  it('no held start hands work begun inside a request, but the sites the allow file names', () => {
    const sites = sources().flatMap(({ file, text }) => undetachedStartsIn(file, text));
    const { hits, bad } = judge(sites, ALLOW.entries, today());
    assert.deepEqual(bad, [], `rows of the allow file refused:\n${bad.join('\n')}`);
    assert.deepEqual(hits, [], `held starts whose work began inside the caller's write request (wrap it in detachedFromWriteRequest(() => ...), or add a row with the reason it needs none; ${ALLOW.entries.length} rows now):\n${hits.join('\n')}`);
  });

  it('the sites of finding F2 are each refused once their wrapper is removed (planted from the tree)', () => {
    for (const file of F2_FILES) {
      const text = readFileSync(join(REPO_ROOT, file), 'utf8');
      const planted = withoutTheWrapper(file, text);
      assert.notEqual(planted, null, `${file} holds no held start inside detachedFromWriteRequest(() => ...): the starter of finding F2 is not detached`);
      const before = undetachedStartsIn(file, text).length;
      const after = undetachedStartsIn(file, planted);
      assert.equal(after.length, before + 1, `${file}: a held start without its wrapper is not refused (${after.length} site(s), ${before} before)`);
      assert.deepEqual(judge(after, ALLOW.entries, today()).hits.length > 0, true, `${file}: the planted start is covered by a row of the allow file`);
    }
  });

  it('a row with no reason, a past date or no site is refused', () => {
    const rows = [{ file: 'a.ts', within: 'f', call: 'holdInBackground:x', reason: 'short', reviewBy: '2020-01-01' }];
    const { bad } = judge([], rows, '2026-12-11');
    assert.equal(bad.length, 3, `${bad.join('; ')}`);
  });
});
