/**
 * Every call that asks the schema validator about an EDGE hands it the resolved ends, or says in code why it has none (Q-443).
 *
 * ## The rule
 *
 * `validateEdge` checks `endpoints` only for an end whose type the caller resolved and `functional` only when the caller counted the
 * subject's other edges; an absent field is "not looked", never a violation. So a call that hands it nothing is silent about two rules
 * of the schema, and nothing in the output says so: the arrival recorder was exactly that for as long as it was written
 * (`violationsOfRecord` built the view and called `validateEdge(meta, view)`), and its statistic under-reported without a line.
 *
 * Every call site of the validator (and of `violationsOfRecord`, the one switch by kind, when its kind can be an edge) is therefore held to
 * ONE of three things in its ends argument:
 *
 *  - an expression the caller RESOLVED (a call to the resolver, an object built from what it read, a variable holding one);
 *  - a parameter of the function it sits in, forwarded: that function is then a subject itself, and ITS callers are held to the same rule
 *    (`classifyEdgeUpsertAgainst` defaults the parameter to `{}`, so a caller that left it out would be a call with no ends the default hid);
 *  - `endsNotResolved('<reason>')`, whose reason is a string literal that is not blank: the site says why it has no ends where a reviewer reads it.
 *
 * Not accepted: no argument, `{}`, a variable initialised to `{}`, `undefined` / `null` — and `{}` however it is dressed: `{} as Ends`, `({})`, or
 * an arm of a choice (`c ? ends : {}`, `ends ?? {}`, `ends || {}`), on the argument or on the initializer of the variable it names.
 *
 * ## Where the subjects come from
 *
 * Derived through the server's type-checked program (`_shared/server-program.mjs`, floor inside): every call whose callee RESOLVES, through
 * an import, a re-export or a `const` alias, to a subject; and, to a fixed point, every function that forwards one of its own parameters
 * into a subject's ends slot. A call of `violationsOfRecord` whose kind argument is a literal other than `'edge'` is not about an edge and
 * needs no ends. The floors below are floors, not counts: the gate holds the rule over whatever sites exist.
 *
 * ## What it does not claim
 *
 * That the ends a site resolves are the RIGHT ones. It holds that a site cannot hand none by accident; the arrival's own cases are
 * `an-arriving-edge-is-recorded-against-its-endpoint-and-functional-rules-db`.
 *
 * ## Seen red
 *
 * Before Q-443 it names the arrival recorder's two `violationsOfRecord` calls, the validate door's two, the extraction validator's `{}` and
 * `violationsOfRecord`'s own `validateEdge` call. After the fix it is seen red again by dropping the ends from the recorder's call, by an
 * empty reason, and by a caller of the forwarding wrapper that leaves its ends out.
 *
 * Run: node --test testing/standalone/every-edge-validation-is-handed-its-ends-or-says-why.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ts, parseSource, lineOf } from '../_shared/syntax-tree.mjs';
import { serverProgram } from '../_shared/server-program.mjs';
import { REPO_ROOT, trackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';
import { bodyOf } from './_structural-window.mjs';

/** The validator entry points, each with the position of its ends argument. */
const ENDS_SLOT = Object.freeze({ validateEdge: 2, violationsOfRecord: 3 });
/** The function a caller says "no ends, and why" with. */
const NO_ENDS = 'endsNotResolved';

/** Fewer sites than this, or in fewer files, and the derivation is broken, not the tree: a loop over nothing passes. */
const SITES_FLOOR = 5;
const FILES_FLOOR = 3;

/**
 * @param {import('typescript').TypeChecker} checker
 * @param {import('typescript').SourceFile[]} sources  every source to look in
 * @param {import('typescript').SourceFile[]} homes    the sources the validator and `endsNotResolved` are declared in
 * @param {(sf: import('typescript').SourceFile) => string} nameOf  the name findings are reported under
 * @returns {{ sites: Array<{ file: string, line: number, callee: string, via: string | null, verdict: string | null }>, subjects: string[] }}
 */
function edgeValidationSites(checker, sources, homes, nameOf) {
  const subjects = new Map();   // symbol -> { name, index, via }
  let noEnds;
  for (const home of homes) {
    for (const st of home.statements) {
      if (!ts.isFunctionDeclaration(st) || !st.name) continue;
      const sym = checker.getSymbolAtLocation(st.name);
      if (!sym) continue;
      if (st.name.text in ENDS_SLOT) subjects.set(sym, { name: st.name.text, index: ENDS_SLOT[st.name.text], via: null });
      if (st.name.text === NO_ENDS) noEnds = sym;
    }
  }
  assert.ok(subjects.size === Object.keys(ENDS_SLOT).length, `the validator's declarations were not found: ${[...subjects.values()].map(s => s.name)}`);

  /** The symbol a callee names, followed through imports, re-exports and `const alias = other` — or undefined. */
  const resolve = (expr, depth = 0) => {
    let sym;
    if (ts.isIdentifier(expr)) sym = checker.getSymbolAtLocation(expr);
    else if (ts.isPropertyAccessExpression(expr)) sym = checker.getSymbolAtLocation(expr.name);
    else if (ts.isParenthesizedExpression(expr) || ts.isNonNullExpression(expr)) return resolve(expr.expression, depth);
    if (!sym) return undefined;
    while (sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    const decl = sym.valueDeclaration;
    if (decl && ts.isVariableDeclaration(decl) && decl.initializer && depth < 6
      && (ts.isIdentifier(decl.initializer) || ts.isPropertyAccessExpression(decl.initializer))) {
      return resolve(decl.initializer, depth + 1) ?? sym;
    }
    return sym;
  };

  const calls = [];
  for (const sf of sources) {
    const walk = (n) => { if (ts.isCallExpression(n)) calls.push({ sf, call: n }); ts.forEachChild(n, walk); };
    walk(sf);
  }

  /** The literal values a kind argument can take, or null when it is not a closed set of string literals. */
  const kindsOf = (arg) => {
    const t = checker.getTypeAtLocation(arg);
    const parts = t.isUnion() ? t.types : [t];
    return parts.every(p => p.isStringLiteral()) ? parts.map(p => p.value) : null;
  };

  /** An expression without the wrappers that change its type and not its value: `x as T`, `(x)`, `x!`, `x satisfies T`. */
  const unwrapped = (e) => {
    while (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
    return e;
  };

  /**
   * Is this expression an empty `{}` — as written, however wrapped, or as an ARM of a choice (`c ? ends : {}`, `ends ?? {}`, `ends || {}`)?
   * An arm counts because the call then hands no ends whenever that arm is taken, and a gate that read only the whole expression would pass
   * the one spelling that hides the empty object behind a condition.
   */
  const isEmptyLiteral = (expr) => {
    const e = unwrapped(expr);
    if (ts.isObjectLiteralExpression(e)) return e.properties.length === 0;
    if (ts.isConditionalExpression(e)) return isEmptyLiteral(e.whenTrue) || isEmptyLiteral(e.whenFalse);
    if (ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind)) {
      return isEmptyLiteral(e.left) || isEmptyLiteral(e.right);
    }
    return false;
  };

  /** What is wrong with the ends argument of this call, or null. A forwarded parameter reports `{ forwarded }` to make its function a subject. */
  const verdictOf = (call, index) => {
    const arg = call.arguments[index];
    if (!arg) return { problem: `no ends argument (position ${index + 1})` };
    const e = unwrapped(arg);
    if (isEmptyLiteral(e)) return { problem: 'the ends are an empty `{}`, or an arm of a choice is' };
    if (e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === 'undefined')) return { problem: 'the ends are `undefined` / `null`' };
    if (ts.isIdentifier(e)) {
      const decl = checker.getSymbolAtLocation(e)?.valueDeclaration;
      if (decl && ts.isVariableDeclaration(decl) && decl.initializer && isEmptyLiteral(decl.initializer)) {
        return { problem: `the ends are \`${e.text}\`, a variable initialised to \`{}\` (or to a choice with an empty arm)` };
      }
      if (decl && ts.isParameter(decl)) return { forwarded: decl };
    }
    if (ts.isCallExpression(e) && noEnds && resolve(e.expression) === noEnds) {
      const why = e.arguments[0];
      const text = why && (ts.isStringLiteral(why) || ts.isNoSubstitutionTemplateLiteral(why)) ? why.text : null;
      if (text === null || text.trim() === '') return { problem: `\`${NO_ENDS}\` is not given a non-blank string literal reason` };
    }
    return {};
  };

  const sites = [];
  const seen = new Set();
  for (let changed = true; changed;) {
    changed = false;
    for (const { sf, call } of calls) {
      const callee = resolve(call.expression);
      const subject = callee && subjects.get(callee);
      if (!subject || seen.has(call)) continue;
      // A call of the switch by kind whose kind is a literal other than 'edge' is not about an edge.
      if (subject.name === 'violationsOfRecord' && call.arguments[1]) {
        const kinds = kindsOf(call.arguments[1]);
        if (kinds && !kinds.includes('edge')) continue;
      }
      seen.add(call);
      const v = verdictOf(call, subject.index);
      if ('forwarded' in v) {
        // The ends are a parameter of the function this call sits in: that function is a subject, its callers are held to the rule.
        const fn = v.forwarded.parent;
        const sym = fn.name ? checker.getSymbolAtLocation(fn.name)
          : (ts.isVariableDeclaration(fn.parent) ? checker.getSymbolAtLocation(fn.parent.name) : undefined);
        if (!sym) {
          sites.push({ file: nameOf(sf), line: lineOf(sf, call), callee: subject.name, via: subject.via, verdict: 'the ends are a parameter of a function with no name to follow its callers by' });
        } else {
          sites.push({ file: nameOf(sf), line: lineOf(sf, call), callee: subject.name, via: subject.via, verdict: null });
          if (!subjects.has(sym)) {
            subjects.set(sym, { name: sym.name, index: fn.parameters.indexOf(v.forwarded), via: subject.name });
            changed = true;
          }
        }
        continue;
      }
      sites.push({ file: nameOf(sf), line: lineOf(sf, call), callee: subject.name, via: subject.via, verdict: v.problem ?? null });
    }
  }
  return { sites, subjects: [...subjects.values()].map(s => s.name) };
}

/** A snippet type-checked on its own: the validator and `endsNotResolved` are declared in it, so its callers are the tree's. */
function snippet(code) {
  const name = 'snippet.ts';
  const options = { noLib: true, noResolve: true, target: ts.ScriptTarget.ES2022, strict: true };
  const host = ts.createCompilerHost(options);
  const sf = parseSource(name, code);
  host.getSourceFile = (f) => (f === name ? sf : undefined);
  host.fileExists = (f) => f === name;
  host.readFile = (f) => (f === name ? code : undefined);
  const program = ts.createProgram({ rootNames: [name], options, host });
  const file = program.getSourceFile(name);
  return edgeValidationSites(program.getTypeChecker(), [file], [file], () => name);
}

const PRELUDE = `
type Kind = 'entity' | 'edge' | 'fact';
interface Ends { fromType?: string | null }
declare function validateEdge(meta: object, record: object, resolved?: Ends): string[];
declare function violationsOfRecord(meta: object, kind: Kind, record: object, ends?: Ends): string[];
declare function endsNotResolved(reason: string): Ends;
declare function resolveEnds(): Ends;
`;
const problemsOf = (code) => snippet(PRELUDE + code).sites.filter(s => s.verdict !== null).map(s => s.verdict);

describe('the rule, on literal snippets', () => {
  it('accepts a resolved expression, a stated reason, and a forwarded parameter whose callers pass ends', () => {
    assert.deepEqual(problemsOf(`
      function a(m: object, r: object) { return validateEdge(m, r, resolveEnds()); }
      function b(m: object, r: object) { return violationsOfRecord(m, 'edge', r, endsNotResolved('a sample is the caller\\'s own record')); }
      function c(m: object, r: object, ends: Ends) { return validateEdge(m, r, ends); }
      function d(m: object, r: object) { return c(m, r, resolveEnds()); }
    `), []);
  });

  it('refuses no argument, an empty literal (however wrapped, or an arm of a choice), a variable initialised to one, undefined, and an unexplained endsNotResolved', () => {
    const cases = {
      'no argument': 'function f(m: object, r: object) { return validateEdge(m, r); }',
      'empty literal': 'function f(m: object, r: object) { return validateEdge(m, r, {}); }',
      'variable initialised to {}': 'function f(m: object, r: object) { const e = {}; return validateEdge(m, r, e); }',
      'undefined': 'function f(m: object, r: object) { return validateEdge(m, r, undefined); }',
      'a variable initialised to {} with an `as` on the initializer': 'function f(m: object, r: object) { const e = {} as Ends; return validateEdge(m, r, e); }',
      'a conditional with an empty-object arm': 'function f(m: object, r: object, c: boolean, ends: Ends) { return validateEdge(m, r, c ? ends : {}); }',
      'a conditional with an empty-object arm, in a variable': 'function f(m: object, r: object, c: boolean, ends: Ends) { const e = c ? {} : ends; return validateEdge(m, r, e); }',
      'a fallback to an empty object': 'function f(m: object, r: object, ends?: Ends) { return validateEdge(m, r, ends ?? {}); }',
      'a blank reason': 'function f(m: object, r: object) { return violationsOfRecord(m, \'edge\', r, endsNotResolved(\'  \')); }',
      'a reason that is not a literal': 'function f(m: object, r: object, why: string) { return violationsOfRecord(m, \'edge\', r, endsNotResolved(why)); }',
      'violationsOfRecord with no ends, for a kind that can be an edge': 'function f(m: object, r: object, k: Kind) { return violationsOfRecord(m, k, r); }',
    };
    for (const [what, code] of Object.entries(cases)) assert.equal(problemsOf(code).length, 1, `${what} was not refused: ${code}`);
  });

  it('does not ask a literal non-edge kind for ends', () => {
    assert.deepEqual(problemsOf('function f(m: object, r: object) { return violationsOfRecord(m, \'entity\', r); }'), []);
    assert.equal(problemsOf('function f(m: object, r: object, k: \'entity\' | \'edge\') { return violationsOfRecord(m, k, r); }').length, 1);
  });

  it('follows an alias, and a forwarding wrapper to its callers', () => {
    assert.equal(problemsOf('const v = validateEdge; function f(m: object, r: object) { return v(m, r); }').length, 1, 'an alias hid the call');
    const wrapped = `
      function wrap(m: object, r: object, resolved: Ends = {}) { return validateEdge(m, r, resolved); }
      function leaves(m: object, r: object) { return wrap(m, r); }
      function gives(m: object, r: object) { return wrap(m, r, resolveEnds()); }
    `;
    const found = snippet(PRELUDE + wrapped).sites;
    assert.deepEqual(found.filter(s => s.verdict !== null).map(s => s.via), ['validateEdge'], 'the caller of the wrapper that leaves its ends out was not found');
    assert.equal(found.filter(s => s.callee === 'wrap').length, 2, 'the wrapper was not made a subject');
  });

  it('a parameter of an unnamed function cannot be followed, and is refused', () => {
    assert.equal(problemsOf('function f(m: object, r: object) { return [1].map((ends: Ends) => validateEdge(m, r, ends)); }').length, 1);
  });
});

describe('every edge validation is handed its ends or says why', () => {
  const { checker, serverSources, sourceOf, repoPath } = serverProgram();
  const HOME = 'server/src/spaces/schema-validation.ts';
  const found = edgeValidationSites(checker, serverSources(), [sourceOf.get(HOME)], (sf) => repoPath(sf.fileName));
  const bySite = (s) => `${s.file}:${s.line} (${s.via ? `${s.callee}, forwarded by ${s.via}` : s.callee})`;

  it('finds the sites: at least the floors, in at least the floor of files', () => {
    const files = new Set(found.sites.map(s => s.file));
    assert.ok(found.sites.length >= SITES_FLOOR, `only ${found.sites.length} call site(s) were derived: the derivation is broken`);
    assert.ok(files.size >= FILES_FLOOR, `the sites sit in only ${files.size} file(s): the derivation is broken`);
    assert.ok(found.subjects.length > Object.keys(ENDS_SLOT).length, 'no forwarding wrapper was derived: the wrapper half of the derivation is broken');
  });

  it('every site hands its ends, or says why it has none', () => {
    const bad = found.sites.filter(s => s.verdict !== null);
    assert.deepEqual(bad.map(s => `${bySite(s)}: ${s.verdict}`), [], 'a call asks the validator about an edge and hands it no ends: '
      + 'the rules `endpoints` and `functional` are then never checked there, and nothing says so. Resolve them, or `endsNotResolved(\'<why>\')`');
  });
});

/*
 * Q-773 (D-75 C1): a site that COUNTS hands both ends' counts, through the one helper `edgeCardinalityOf` (brain/functional-subject.ts).
 *
 * `validateEdge` judges `functional` from `otherEdgesFromSubject` and `inverseFunctional` from `otherEdgesToObject`, and an absent count is
 * "not looked", never a violation. Four sites count (the planner's read set and the arrival page, both through `resolvedEnds`; the stored-edge
 * dry run; the merge's relink warning), and each spelled `otherEdgesFromSubject` by hand: a site that kept doing so would report every
 * inverse-functional label as clean. The helper builds both counts, the symmetric one-per-end union included (B-773-4).
 *
 * The SITES are derived: every server file whose code sets an end count (an object member or an assignment) or calls the helper must be a row,
 * and each row's function calls the helper and sets no count by hand. A row whose function no longer counts fails (stale).
 *
 * Seen red at 523e8489c: "resolvedEnds hands its counts to validateEdge without edgeCardinalityOf" (and judgeEdgeGroup, detectEndpointRuleBreaks).
 * Mutation after the change: hand `otherEdgesFromSubject: subjectEdges.others(...)` in judgeEdgeGroup beside the helper's result: red.
 */
describe('every edge validation that counts hands both ends through edgeCardinalityOf', () => {
  const HELPER_HOME = 'server/src/brain/functional-subject.ts';
  const SHAPE_HOME = 'server/src/spaces/schema-validation.ts';
  /** `path: [functions]`, each a function that counts the edges at an end and hands the counts to `validateEdge`. */
  const SITES = {
    // The read set's planner count and the arrival page's both resolve here (`resolveEdgeEndsOfPage` calls it per edge).
    'server/src/brain/write-plan/plan-edge.ts': ['resolvedEnds'],
    'server/src/spaces/validate-stored-edges.ts': ['judgeEdgeGroup'],
    'server/src/brain/merge.ts': ['detectEndpointRuleBreaks'],
  };
  const SETS_A_COUNT = /\botherEdges(?:FromSubject|ToObject)\s*:(?!\s*number)|\.otherEdges(?:FromSubject|ToObject)\s*=[^=]/;
  const CALLS_HELPER = /\bedgeCardinalityOf\s*\(/;
  const read = (file) => stripComments(readFileSync(join(REPO_ROOT, file), 'utf8'));

  it('every file that sets an end count or asks the helper is a row', () => {
    const unclaimed = [];
    for (const file of trackedSources(SERVER_CODE_ROOTS, { untracked: true })) {
      if (!file.endsWith('.ts') || file === HELPER_HOME || file === SHAPE_HOME) continue;
      const src = read(file);
      if ((SETS_A_COUNT.test(src) || CALLS_HELPER.test(src)) && !(file in SITES)) unclaimed.push(file);
    }
    assert.deepEqual(unclaimed, [], 'these count the edges at an end with no row here: hand the counts through edgeCardinalityOf and add the row');
  });

  for (const [file, fns] of Object.entries(SITES)) {
    for (const fn of fns) {
      it(`${file}: ${fn} asks edgeCardinalityOf and sets no count by hand`, () => {
        const body = bodyOf(read(file), fn, `${file}:${fn}`);
        assert.ok(CALLS_HELPER.test(body), `${fn} hands its counts to validateEdge without edgeCardinalityOf: the object's count (inverseFunctional) can be dropped`);
        assert.doesNotMatch(body, SETS_A_COUNT, `${fn} sets an end count by hand`);
      });
    }
  }

  it('no other function of a row\'s file sets a count by hand', () => {
    const wrong = [];
    for (const [file, fns] of Object.entries(SITES)) {
      let rest = read(file);
      for (const fn of fns) rest = rest.replace(bodyOf(rest, fn, `${file}:${fn}`), '');
      if (SETS_A_COUNT.test(rest)) wrong.push(`${file}: ${rest.match(SETS_A_COUNT)[0]}`);
    }
    assert.deepEqual(wrong, []);
  });
});
