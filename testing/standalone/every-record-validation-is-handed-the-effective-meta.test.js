/**
 * Every call that asks the schema validator about a record hands it the EFFECTIVE meta: one made by `resolveMetaRefs`, or by a maker that
 * goes through it (`readMetaForWrite`, `planMetaFor`, `getSpaceMeta`), never the stored meta (Q-772).
 *
 * ## The rule
 *
 * A space's stored meta says what each type declares of its OWN. What a record of a type is held to is more: its library `$ref` resolved,
 * the fixed definitions of a space with RDF on (Q-769), and, under each type with ancestors or equivalents, the type folded with them
 * (Q-772: required united, enums intersected, bounds tightened, ancestor rules under `<Ancestor>.<rule>`). `resolveMetaRefs` makes that
 * meta; a door that hands the validator the stored meta instead judges a `Cat` by `Cat` alone, and stores the records the space's schema
 * says it refuses, without a word.
 *
 * Every call of a validator (`validateEntity`, `validateFact`, `validateChrono`, `validateEdge`, and `violationsOfRecord`, the switch by
 * kind) is therefore held to ONE of three things in its meta argument:
 *
 *  - an expression traced, inside its function, to a call of a maker (through a variable, a destructuring, a `.meta` of a pair a maker
 *    returned, an object literal's property, `x ?? {}`, either arm of a choice, or `compileRulesInto`, which hands its meta back);
 *  - a parameter of the function it sits in, forwarded: that function is then a subject itself, and ITS callers are held to the same rule;
 *  - an entry in `every-record-validation-is-handed-the-effective-meta.allow.json`, by file and function, with its reason and a review date.
 *
 * An empty `{}` holds nothing a fold could add, so it passes, as `meta ?? {}` does.
 *
 * ## Where the subjects come from
 *
 * Derived through the server's type-checked program (`_shared/server-program.mjs`): every call whose callee RESOLVES, through an import, a
 * re-export or a `const` alias, to a validator; and, to a fixed point, every function that forwards one of its own parameters into a
 * subject's meta slot. The floors below are floors, not counts: fewer sites means the derivation broke, not that the tree got better.
 *
 * ## What it does not claim
 *
 * That the effective meta is the right SPACE's: a door reads its space, and a test of each door holds that
 * (`a-subtype-record-is-held-to-its-ancestors-db.test.js`). Behind this gate, `validate*` throw when handed a meta that declares a relation
 * and was not made by `resolveMetaRefs` (`the-effective-meta-is-computed-once-per-schema-version.test.js`): a site this gate misreads is
 * caught at run time.
 *
 * ## Seen red
 *
 * Before Q-772 it names the extraction proposal's two calls (a meta built by hand). Mutation: `validateEntity` handed the stored
 * `cfg.spaces.find(...).meta` at the merge door names that site; the snippet cases below plant each refused shape.
 *
 * Run: node --test testing/standalone/every-record-validation-is-handed-the-effective-meta.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ts, parseSource, lineOf } from '../_shared/syntax-tree.mjs';
import { serverProgram } from '../_shared/server-program.mjs';

/** The validator entry points, each with the position of its meta argument. */
const META_SLOT = Object.freeze({ validateEntity: 0, validateFact: 0, validateChrono: 0, validateEdge: 0, violationsOfRecord: 0 });
/**
 * The readers of a type's declaration that SHAPE or JUDGE a record without being a validator (slice 2 review G3): the RDF import's translation
 * reads a property's declared type, its marks (`carries`) and its merge functions through them, so it is held to the same effective meta. Each
 * is a subject only where it is called in `IN` (the import's translation, `quads-to-ops.ts`): the same readers serve the export, which writes
 * the space's own definitions and is right to.
 */
const READER_SLOT = Object.freeze({ typeSchemaOf: 0, declaredTypeOf: 0 });
const READER_IN = Object.freeze(['server/src/rdf/quads-to-ops.ts']);
/** The functions that make an effective meta (or a pair holding one as `.meta`); an interface method of the same name is one too (`translationBy`). */
const MAKERS = Object.freeze(['resolveMetaRefs', 'readMetaForWrite', 'planMetaFor', 'getSpaceMeta', 'translationBy']);
/** Calls that hand back the meta they are given, by the position of that argument. */
const PASS_THROUGH = Object.freeze({ compileRulesInto: 0 });

/** Fewer sites than this, or in fewer files, and the derivation is broken, not the tree: a loop over nothing passes. */
const SITES_FLOOR = 20;
const FILES_FLOOR = 8;

const ALLOW_FILE = new URL('./every-record-validation-is-handed-the-effective-meta.allow.json', import.meta.url);

/**
 * @param {import('typescript').TypeChecker} checker
 * @param {import('typescript').SourceFile[]} sources  every source to look in
 * @param {import('typescript').SourceFile[]} homes    the sources the validators and the makers are declared in
 * @param {(sf: import('typescript').SourceFile) => string} nameOf  the name findings are reported under
 */
function metaSites(checker, sources, homes, nameOf, readerFiles = READER_IN) {
  const subjects = new Map();   // symbol -> { name, index, via, path, only }
  const makers = new Set();
  const passThrough = new Map();
  for (const home of homes) {
    for (const st of home.statements) {
      // A maker that is a method of an interface (the RDF import's schema step is reached through one).
      if (ts.isInterfaceDeclaration(st)) {
        for (const m of st.members) {
          if (ts.isMethodSignature(m) && ts.isIdentifier(m.name) && MAKERS.includes(m.name.text)) {
            const sym = checker.getSymbolAtLocation(m.name);
            if (sym) makers.add(sym);
          }
        }
        continue;
      }
      if (!ts.isFunctionDeclaration(st) || !st.name) continue;
      const sym = checker.getSymbolAtLocation(st.name);
      if (!sym) continue;
      if (st.name.text in META_SLOT) subjects.set(sym, { name: st.name.text, index: META_SLOT[st.name.text], via: null, path: [], only: null });
      if (st.name.text in READER_SLOT) subjects.set(sym, { name: st.name.text, index: READER_SLOT[st.name.text], via: null, path: [], only: readerFiles });
      if (MAKERS.includes(st.name.text)) makers.add(sym);
      if (st.name.text in PASS_THROUGH) passThrough.set(sym, PASS_THROUGH[st.name.text]);
    }
  }
  const have = (names) => names.filter(n => [...subjects.values()].some(s => s.name === n));
  assert.equal(have(Object.keys(META_SLOT)).length, Object.keys(META_SLOT).length, `the validators' declarations were not all found: ${[...subjects.values()].map(s => s.name)}`);
  const makerNames = new Set([...makers].map(s => s.name));
  assert.ok(MAKERS.filter(n => n !== 'translationBy').every(n => makerNames.has(n)), `the makers' declarations were not all found: ${[...makerNames]}`);

  /** The symbol a callee or a name stands for, followed through imports, re-exports and `const alias = other`. */
  const resolveSym = (sym) => {
    while (sym && (sym.flags & ts.SymbolFlags.Alias)) sym = checker.getAliasedSymbol(sym);
    return sym;
  };
  const resolve = (expr, depth = 0) => {
    let sym;
    if (ts.isIdentifier(expr)) sym = checker.getSymbolAtLocation(expr);
    else if (ts.isPropertyAccessExpression(expr)) sym = checker.getSymbolAtLocation(expr.name);
    // A cast hides nothing: `(validateEntity as Loose)(...)` is the validator (slice 2 review G7: the case was listed and skipped).
    else if (ts.isParenthesizedExpression(expr) || ts.isNonNullExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)
      || ts.isTypeAssertionExpression(expr)) return resolve(expr.expression, depth);
    sym = resolveSym(sym);
    if (!sym) return undefined;
    const decl = sym.valueDeclaration;
    if (decl && ts.isVariableDeclaration(decl) && decl.initializer && depth < 6
      && (ts.isIdentifier(decl.initializer) || ts.isPropertyAccessExpression(decl.initializer))) {
      return resolve(decl.initializer, depth + 1) ?? sym;
    }
    return sym;
  };

  const unwrapped = (e) => {
    while (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)
      || ts.isAwaitExpression(e) || ts.isTypeAssertionExpression?.(e)) e = e.expression;
    return e;
  };
  const OK = Object.freeze({});
  const first = (...vs) => vs.find(v => v.problem) ?? vs.find(v => v.forwarded) ?? OK;

  /**
   * Where the value of `expr`, read through `path` (property names, outermost last), comes from: `{}` from a maker, `{ forwarded }` from a
   * parameter, `{ problem }` from anything else.
   */
  const judge = (expr, path, depth = 0) => {
    if (depth > 16) return { problem: 'the meta is traced through too many steps to follow' };
    const e = unwrapped(expr);
    if (ts.isPropertyAccessExpression(e)) return judge(e.expression, [e.name.text, ...path], depth + 1);
    if (ts.isObjectLiteralExpression(e)) {
      if (path.length === 0) return e.properties.length === 0 ? OK : { problem: 'the meta is an object built at the call, not one a maker made' };
      for (const p of e.properties) {
        const name = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : undefined;
        if (name !== path[0]) continue;
        if (ts.isPropertyAssignment(p)) return judge(p.initializer, path.slice(1), depth + 1);
        if (ts.isShorthandPropertyAssignment(p)) return judgeSymbol(checker.getShorthandAssignmentValueSymbol(p), path.slice(1), depth + 1);
      }
      return { problem: `the object the meta is read from has no '${path[0]}' the gate can follow` };
    }
    if (ts.isConditionalExpression(e)) return first(judge(e.whenTrue, path, depth + 1), judge(e.whenFalse, path, depth + 1));
    if (ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind)) {
      return first(judge(e.left, path, depth + 1), judge(e.right, path, depth + 1));
    }
    if (e.kind === ts.SyntaxKind.UndefinedKeyword || e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === 'undefined')) return OK;
    if (ts.isCallExpression(e)) {
      const callee = resolve(e.expression);
      if (callee && makers.has(callee)) return OK;
      if (callee && passThrough.has(callee)) {
        const arg = e.arguments[passThrough.get(callee)];
        return arg ? judge(arg, path, depth + 1) : { problem: `${callee.name}() is handed no meta` };
      }
      return { problem: `the meta is the value of ${callee?.name ?? 'a call'}(), not of a maker (${MAKERS.join(', ')})` };
    }
    if (ts.isIdentifier(e)) return judgeSymbol(checker.getSymbolAtLocation(e), path, depth + 1, e.text);
    return { problem: `the meta is a ${ts.SyntaxKind[e.kind]} the gate cannot trace to a maker` };
  };

  /** The right-hand sides of every `x = value` that assigns the variable `sym` declared at `decl` (none for a `const`). */
  const assignedTo = (sym, decl) => {
    if (ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & ts.NodeFlags.Const)) return [];
    let scope = decl.parent;
    while (scope && !ts.isSourceFile(scope) && !ts.isFunctionLike(scope)) scope = scope.parent;
    const out = [];
    const walk = (n) => {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left)
        && resolveSym(checker.getSymbolAtLocation(n.left)) === sym) out.push(n.right);
      ts.forEachChild(n, walk);
    };
    if (scope) walk(scope);
    return out;
  };

  const judgeSymbol = (raw, path, depth, text = '?') => {
    const sym = resolveSym(raw);
    const decl = sym?.valueDeclaration ?? sym?.declarations?.[0];
    if (!decl) return { problem: `'${text}' has no declaration the gate can follow` };
    if (ts.isParameter(decl)) return { forwarded: decl, path };
    if (ts.isVariableDeclaration(decl)) {
      // Every value the variable holds is judged: its initializer AND each assignment to it in the scope it is declared in (slice 2 review T4:
      // a reassigned `let meta` escaped the gate, caught only by the runtime guard).
      const values = [...(decl.initializer ? [decl.initializer] : []), ...assignedTo(sym, decl)];
      return values.length > 0 ? first(...values.map(v => judge(v, path, depth + 1))) : { problem: `'${text}' is declared without a value the gate can follow` };
    }
    if (ts.isBindingElement(decl)) {
      const key = decl.propertyName && ts.isIdentifier(decl.propertyName) ? decl.propertyName.text : ts.isIdentifier(decl.name) ? decl.name.text : undefined;
      const holder = decl.parent?.parent;
      if (holder && ts.isParameter(holder)) return { forwarded: holder, path: key ? [key, ...path] : path };
      if (holder && ts.isVariableDeclaration(holder) && holder.initializer && key) return judge(holder.initializer, [key, ...path], depth + 1);
      return { problem: `'${text}' is destructured from something the gate cannot follow` };
    }
    if (ts.isFunctionDeclaration(decl)) return { problem: `'${text}' is a function, not a meta` };
    return { problem: `'${text}' is a ${ts.SyntaxKind[decl.kind]} the gate cannot trace to a maker` };
  };

  const calls = [];
  for (const sf of sources) {
    const walk = (n) => { if (ts.isCallExpression(n)) calls.push({ sf, call: n }); ts.forEachChild(n, walk); };
    walk(sf);
  }

  /** The name of the outermost named function a node sits in: what an allow entry names a site by. */
  const functionOf = (node) => {
    let named;
    for (let n = node.parent; n; n = n.parent) {
      if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name) named = n.name.getText();
      else if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && ts.isVariableDeclaration(n.parent)) named = n.parent.name.getText();
    }
    return named ?? '(module)';
  };

  const sites = [];
  const seen = new Set();
  for (let changed = true; changed;) {
    changed = false;
    for (const { sf, call } of calls) {
      const callee = resolve(call.expression);
      const subject = callee && subjects.get(callee);
      if (!subject || seen.has(call)) continue;
      // A reader (not a validator) is a subject only where it shapes an import's record (`READER_IN`); a function that forwards a meta into it
      // is a subject everywhere.
      if (subject.only && !subject.only.includes(nameOf(sf))) continue;
      seen.add(call);
      const arg = call.arguments[subject.index];
      const v = arg ? judge(arg, subject.path) : { problem: `no meta argument (position ${subject.index + 1})` };
      const site = { file: nameOf(sf), line: lineOf(sf, call), fn: functionOf(call), callee: subject.name, via: subject.via, verdict: v.problem ?? null };
      if (v.forwarded) {
        // The meta is a parameter of the function this call sits in: that function is a subject, its callers are held to the rule.
        const fn = v.forwarded.parent;
        const sym = fn.name ? checker.getSymbolAtLocation(fn.name)
          : (ts.isVariableDeclaration(fn.parent) ? checker.getSymbolAtLocation(fn.parent.name) : undefined);
        if (!sym) {
          site.verdict = 'the meta is a parameter of a function with no name to follow its callers by';
        } else if (!subjects.has(sym)) {
          subjects.set(sym, { name: sym.name, index: fn.parameters.indexOf(v.forwarded), via: subject.name, path: v.path ?? [], only: null });
          changed = true;
        }
      }
      sites.push(site);
    }
  }
  return { sites, subjects: [...subjects.values()].map(s => s.name) };
}

/** A snippet type-checked on its own: the validators and makers are declared in it, so its callers are the tree's. */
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
  return metaSites(program.getTypeChecker(), [file], [file], () => name, [name]);
}

const PRELUDE = `
interface Meta { typeSchemas?: object }
interface Pair { meta: Meta | undefined }
declare const cfg: { spaces: Array<{ id: string; meta: Meta }> };
declare function validateEntity(meta: Meta, record: object): string[];
declare function validateFact(meta: Meta, record: object): string[];
declare function validateChrono(meta: Meta, record: object): string[];
declare function validateEdge(meta: Meta, record: object, ends?: object): string[];
declare function violationsOfRecord(meta: Meta, kind: string, record: object): string[];
declare function resolveMetaRefs(meta: Meta): Meta;
declare function readMetaForWrite(spaceId: string): Pair;
declare function planMetaFor(spaceId: string, ts: object): Pair;
declare function getSpaceMeta(spaceId: string): Meta | undefined;
declare function compileRulesInto(meta: Meta, programs: object): Meta;
declare function typeSchemaOf(meta: Meta, kind: string, type: string): object | undefined;
declare function declaredTypeOf(meta: Meta, kind: string, type: string | null, prop: string): string | undefined;
`;
const problemsOf = (code) => snippet(PRELUDE + code).sites.filter(s => s.verdict !== null).map(s => s.verdict);

describe('the rule, on literal snippets', () => {
  it('accepts a maker\'s value however it travels: a variable, a pair\'s .meta, a destructuring, a fallback, a pass-through, a forwarded parameter', () => {
    assert.deepEqual(problemsOf(`
      function a(id: string, r: object) { return validateEntity(getSpaceMeta(id) ?? {}, r); }
      function b(id: string, r: object) { const write = readMetaForWrite(id); return validateFact(write.meta ?? {}, r); }
      function c(id: string, r: object) { const { meta } = planMetaFor(id, {}); return validateChrono(meta ?? {}, r); }
      function d(m: Meta, r: object) { const held = { meta: compileRulesInto(resolveMetaRefs(m), {}) }; return validateEdge(held.meta, r); }
      function e(meta: Meta, r: object) { return violationsOfRecord(meta, 'entity', r); }
      function f(id: string, r: object) { return e(resolveMetaRefs(cfg.spaces[0]!.meta), r); }
      function g(id: string, r: object, c: boolean) { const m = c ? getSpaceMeta(id) : undefined; return validateEntity(m ?? {}, r); }
      function h(id: string, r: object) { let m = getSpaceMeta(id) ?? {}; m = resolveMetaRefs(m); return validateEntity(m, r); }
      function i(ctx: { meta: Meta }) { return typeSchemaOf(ctx.meta, 'entity', 'Cat'); }
      function j(id: string) { return i({ meta: resolveMetaRefs(cfg.spaces[0]!.meta) }); }
      function k(m: Meta) { return declaredTypeOf(m, 'entity', null, 'legs'); }
    `), []);
  });

  it('refuses the stored meta, a meta built at the call, an untraced call, and a forwarding wrapper\'s caller that hands either', () => {
    const cases = {
      'the stored meta': 'function f(r: object) { return validateEntity(cfg.spaces[0]!.meta, r); }',
      'the stored meta in a variable': 'function f(r: object) { const m = cfg.spaces.find(s => s.id === "x")!.meta; return validateFact(m, r); }',
      'a meta built at the call': 'function f(r: object) { return validateChrono({ typeSchemas: {} }, r); }',
      'a meta built in a variable': 'function f(r: object) { const m: Meta = { typeSchemas: {} }; return validateEdge(m, r); }',
      'an arm of a choice that is the stored meta': 'function f(id: string, r: object, c: boolean) { return validateEntity(c ? getSpaceMeta(id)! : cfg.spaces[0]!.meta, r); }',
      'a call that is no maker': 'declare function other(): Meta; function f(r: object) { return violationsOfRecord(other(), "fact", r); }',
      'no meta at all, through a cast of the validator': 'function f(r: object) { return (validateEntity as (...a: unknown[]) => string[])(); }',
      'a cast of the validator handed the stored meta': 'function f(r: object) { return (validateEntity as (...a: unknown[]) => string[])(cfg.spaces[0]!.meta, r); }',
      'a let meta reassigned to the stored meta': 'function f(id: string, r: object) { let m = getSpaceMeta(id) ?? {}; m = cfg.spaces[0]!.meta; return validateEntity(m, r); }',
      'a let meta assigned in a branch': 'function f(r: object, c: boolean) { let m: Meta = resolveMetaRefs(cfg.spaces[0]!.meta); if (c) { m = { typeSchemas: {} }; } return validateFact(m, r); }',
      'an import reader handed the stored meta through a context':
        'function f(ctx: { meta: Meta }) { return typeSchemaOf(ctx.meta, "entity", "Cat"); } function g() { return f({ meta: cfg.spaces[0]!.meta }); }',
    };
    for (const [what, code] of Object.entries(cases)) {
      assert.equal(problemsOf(code).length, 1, `${what} was not refused: ${code}`);
    }
    const wrapped = `
      function wrap(meta: Meta, r: object) { return validateEntity(meta, r); }
      function bad(r: object) { return wrap(cfg.spaces[0]!.meta, r); }
      function good(id: string, r: object) { return wrap(getSpaceMeta(id) ?? {}, r); }
    `;
    const found = snippet(PRELUDE + wrapped).sites;
    assert.deepEqual(found.filter(s => s.verdict !== null).map(s => s.fn), ['bad'], 'the caller of the wrapper that hands the stored meta was not found');
    assert.equal(found.filter(s => s.callee === 'wrap').length, 2, 'the wrapper was not made a subject');
  });

  it('follows an alias of a validator', () => {
    assert.equal(problemsOf('const v = validateEntity; function f(r: object) { return v(cfg.spaces[0]!.meta, r); }').length, 1, 'an alias hid the call');
  });
});

describe('every record validation is handed the effective meta', () => {
  const { checker, serverSources, sourceOf, repoPath } = serverProgram();
  const HOMES = ['server/src/spaces/schema-validation.ts', 'server/src/spaces/schema-stamp.ts', 'server/src/spaces/schema-rules.ts',
    'server/src/rdf/literals.ts', 'server/src/spaces/rdf-import-files.ts'];
  const found = metaSites(checker, serverSources(), HOMES.map(h => sourceOf.get(h)), (sf) => repoPath(sf.fileName));
  const bySite = (s) => `${s.file}:${s.line} in ${s.fn} (${s.via ? `${s.callee}, forwarded by ${s.via}` : s.callee})`;
  const allow = JSON.parse(readFileSync(ALLOW_FILE, 'utf8')).entries;
  const today = new Date().toISOString().slice(0, 10);
  const allowed = (s) => allow.some(e => e.file === s.file && e.function === s.fn);

  it('finds the sites: at least the floors, in at least the floor of files, and the forwarding wrappers', () => {
    const files = new Set(found.sites.map(s => s.file));
    assert.ok(found.sites.length >= SITES_FLOOR, `only ${found.sites.length} call site(s) were derived: the derivation is broken`);
    assert.ok(files.size >= FILES_FLOOR, `the sites sit in only ${files.size} file(s): the derivation is broken`);
    assert.ok(found.subjects.length > Object.keys(META_SLOT).length, 'no forwarding wrapper was derived: the wrapper half of the derivation is broken');
  });

  it('the RDF import\'s translation is among the sites: both readers of a declaration are called in it, and its meta is traced to a maker (slice 2 review G3)', () => {
    const readers = found.sites.filter(s => Object.keys(READER_SLOT).includes(s.callee) && s.via === null);
    assert.deepEqual([...new Set(readers.map(s => s.file))], READER_IN, 'the translation\'s reads of a type\'s declaration were not derived');
    assert.deepEqual([...new Set(readers.map(s => s.callee))].sort(), Object.keys(READER_SLOT).sort());
    assert.ok(found.sites.some(s => s.file === 'server/src/spaces/rdf-import-act.ts' && s.verdict === null), 'the translation\'s meta is not traced from the import act to a maker');
  });

  it('every site hands a maker\'s meta, or carries an allow entry with its reason', () => {
    const bad = found.sites.filter(s => s.verdict !== null && !allowed(s));
    assert.deepEqual(bad.map(s => `${bySite(s)}: ${s.verdict}`), [], 'a call asks the validator about a record with a meta no maker made: '
      + 'the type\'s ancestors, its library entry and the fixed definitions are then not folded in, and the record is judged by its type alone. '
      + 'Hand it resolveMetaRefs(meta), readMetaForWrite(id).meta, planMetaFor(...).meta or getSpaceMeta(id)');
  });

  it('every allow entry names a site that needs it, says why, and is not past its review date', () => {
    for (const e of allow) {
      assert.ok(typeof e.reason === 'string' && e.reason.trim().length > 20, `${e.file} ${e.function}: no reason`);
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(e.reviewBy ?? '') && e.reviewBy >= today, `${e.file} ${e.function} is past its review date (${e.reviewBy})`);
      assert.ok(found.sites.some(s => s.verdict !== null && s.file === e.file && s.fn === e.function), `${e.file} ${e.function}: a stale entry, no site needs it`);
    }
  });
});
