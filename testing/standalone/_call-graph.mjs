/**
 * What a function actually reaches — resolved through each module's OWN imports.
 *
 * ## The question, and why a name is not enough to answer it
 *
 * Several gates want to ask *"does anything that runs at boot do X"*, and the honest version of that is a
 * call graph. The cheap version is to collect the identifiers a function calls and look each one up in a
 * tree-wide map keyed by NAME — and that version is wrong in the direction that gets a gate deleted.
 *
 * `no-boot-migration-on-synced-data` tried it twice on 2026-09-17 and withdrew both attempts. A name-keyed
 * map cannot tell one module's `start…` from another's, so following a boot callee's calls reported
 * `wipeSpace()` — a destructive operator action that nothing calls at boot — and narrowing the hop to the
 * callee's own imports reported it too, because the lookup was still by bare name. **A gate whose failures
 * are mostly false gets its assertion deleted rather than its subject fixed**, so neither shipped and the
 * limit was written down as a comment instead.
 *
 * So the unit here is `path:name`, never `name`. A call is resolved against the importing file's import
 * list first and its own top-level functions second, and anything that resolves to neither is DROPPED
 * rather than guessed at.
 *
 * ## The guard a hand-written copy drops
 *
 * **The floors.** An index that parses nothing, or a root set that resolves to nothing, produces an empty
 * reachable set — and an empty set passes every loop written over it, so a gate built on one reports a
 * green tick about code it never read. That is the same silent pass these gates exist to end, one level up.
 * `moduleIndex` throws when it finds implausibly few functions and `reachableFrom` throws when no root
 * resolves, so a caller cannot receive the failure quietly.
 *
 * ## What it follows beyond a bare call (`Q-97`)
 *
 * - **A method on an imported module or object.** `x.foo()` resolves when `x` is a namespace import
 *   (`import * as x`, or `const x = await import(…)`), a named import of an exported object literal, or a
 *   top-level object literal in the same file. Every top-level object literal's methods are indexed as
 *   `path:Object.method` — which is also how an MCP tool's `handle` becomes a function the graph can root.
 * - **A door.** `toolHandlerRoot` roots a tool by the name `TOOL_RIGHTS` prices it under, and
 *   `routeHandlerRoots` roots a REST registration's inline handler and middleware — both are closures,
 *   which the top-level index alone never contained, so no read-rung door resolved before this.
 * - **What a call causes, when asked.** `{ closures: true }` walks what a call CAUSES rather than what it
 *   does once: a `.map(async x => { … })` inside a request handler runs because of that request, and so may
 *   a function or an object of functions it hands on (`startIngest(…, productionDeps(…))`). A method called
 *   on a PARAMETER resolves to the same-file top-level objects that carry it — the injected default. The
 *   boot walk keeps the default, for the reason `withoutNestedClosures` gives.
 * - **A dispatch the caller knows.** `edges` lets a gate add what the text does not say, such as a
 *   `callTool({ name: 'recall' })` running the `recall` handler, without this module learning the registry.
 * - **A closure built at module scope (`Q-309`).** A top-level binding whose initializer builds a closure
 *   (`const _syncRunner = createCoalescingRunner({ onQueued: … })`) is a key of its own, flagged `binding`. The
 *   closure walk enters it the way it enters anything a body hands on — `_syncRunner` in `_syncRunner.run(…)` is
 *   a reference — so what its closures call is reached. The walk of what one call does, once, does not enter it
 *   through a member call; a bare call of one (`run()`) resolves like any call.
 * - **A call wherever it is written** — as an argument of another call included. The scans match by lookbehind,
 *   and `callSitesIn` / `memberCallSitesIn` say WHERE as well as what, as offsets into the body.
 *
 * ## What it deliberately does not see, stated rather than implied
 *
 * - **A function passed rather than called.** `router.get('/x', handler)` does not reach `handler`, and
 *   that is the behaviour that makes a boot walk usable at all: `createApp()` WIRES the request handlers
 *   and does not run them, so following references would make every route reachable from boot and drown
 *   the answer. (`routeHandlerRoots` is the one place a reference IS followed: it is the door itself.)
 * - **A method on a class instance or a value.** `runs.get()` on a `new IngestRuns()`, `this.x()`, and
 *   `handler.handle(ctx)` on a looked-up tool are not resolved — the receiver's type is not in the text.
 * - **A module-scope STATEMENT that is not a binding** — `setInterval(() => …)` or `process.on(…, () => …)` written
 *   at top level — has no key, so its closures are reached by no walk.
 *
 * Each of those is a hole a determined boot migration could hide in. They are named here so a gate built
 * on this module can say what it covers instead of implying it covers everything.
 */
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { resolveSpecifier } from './_relative-specifier.mjs';
import { REPO_ROOT, trackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';
import { argumentsOf, balancedFrom, statementFrom } from './_structural-window.mjs';

/** Words that are followed by `(` and are not calls. */
const NOT_A_CALL = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'await', 'function', 'yield', 'delete',
  'void', 'in', 'of', 'do', 'else', 'new', 'import', 'require', 'super', 'throw', 'case', 'instanceof',
]);

/** The index of a balanced closer, starting from the opener at `at`. */
function matchFrom(src, at, open, close) {
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    if (src[i] === open) depth++;
    else if (src[i] === close) { depth--; if (depth === 0) return i; }
  }
  return -1;
}

/**
 * The index of the brace that opens a function's BODY, starting from its parameter list's `)`.
 *
 * **Not `indexOf('{')`, and the difference is a whole function going missing.** A return type annotation
 * is written between the two and it is allowed to contain braces:
 *
 *     export async function reconcileLinksForDocument(…): Promise<{ added: number; removed: number }> {
 *
 * The naive search stops at the brace inside `Promise<…>`, so the "body" is the type literal — nine
 * characters with no calls in it. `reconcileLinksForDocument` parsed to nothing that way, and the boot walk
 * stopped one hop short of the writer it was following, reporting a clean boot for the link migration it
 * had been written to catch.
 *
 * So the scan tracks angle-bracket depth and ignores a brace inside a generic, then checks whether what it
 * found is a type literal by looking at what follows it: `: { a: number } {` puts one brace group before
 * the body, and a body is never followed immediately by another block.
 */
function bodyBraceAfter(src, close) {
  let angle = 0;
  for (let i = close + 1; i < src.length; i++) {
    const c = src[i];
    if (c === ';') return -1;             // an overload signature or a declaration: there is no body
    if (c === '<') angle++;
    else if (c === '>') { if (angle > 0) angle--; }
    else if (c === '{') {
      const end = matchFrom(src, i, '{', '}');
      if (end < 0) return -1;
      if (angle > 0) { i = end; continue; }
      const next = /\S/.exec(src.slice(end + 1));
      if (next && next[0] === '{') { i = end; continue; }   // that was the return type; the body is next
      return i;
    }
  }
  return -1;
}

/**
 * `name -> body` for every top-level function in one source, declaration and arrow form alike.
 *
 * Both forms, because the distinction is a style choice and a gate that reads only `function f()` is one
 * `const f = async () => {}` away from silence. The parameter list is matched by BALANCE rather than by
 * `[^)]*` — a default value or a typed callback puts a `)` inside the parameters and the cheap pattern
 * stops at it, losing the function entirely.
 */
export function topLevelFunctions(src) {
  return new Map([...topLevelFunctionSpans(src)].map(([name, span]) => [name, span.body]));
}

/**
 * The same functions as `name -> { body, start }`, `start` being the body's offset in `src` — so a caller
 * can ask which function a given position sits inside, which is how a writer is attributed to its function.
 */
export function topLevelFunctionSpans(src) {
  const out = new Map();

  for (const m of src.matchAll(/(?:^|\n)(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>(]*>)?\s*\(/g)) {
    const paren = src.indexOf('(', m.index + m[0].length - 1);
    const close = matchFrom(src, paren, '(', ')');
    if (close < 0) continue;
    const brace = bodyBraceAfter(src, close);
    if (brace < 0) continue;
    const end = matchFrom(src, brace, '{', '}');
    if (end < 0) continue;
    out.set(m[1], { body: src.slice(brace, end + 1), start: brace });
  }

  for (const m of src.matchAll(/(?:^|\n)(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]*)?=\s*(?:async\s+)?(?:<[^>(]*>)?\s*\(/g)) {
    const paren = src.indexOf('(', m.index + m[0].length - 1);
    const close = matchFrom(src, paren, '(', ')');
    if (close < 0) continue;
    // The brace must follow the `=>` directly. A concise body (`= (x) => x + 1`) has none, and searching
    // forward for one would hand back the next unrelated block in the file as this function's body.
    const tail = /^\s*(?::[^;{}=]*)?=>\s*\{/.exec(src.slice(close + 1, close + 300));
    if (!tail) continue;
    const brace = close + 1 + tail[0].lastIndexOf('{');
    const end = matchFrom(src, brace, '{', '}');
    if (end < 0) continue;
    out.set(m[1], { body: src.slice(brace, end + 1), start: brace });
  }

  return out;
}

/**
 * Every top-level OBJECT LITERAL's members, as `name -> { strings, methods, refs }`.
 *
 * - `strings`: `prop -> value` for a property whose value is a plain string literal (`name: 'recall'`).
 * - `methods`: `prop -> { body, start }` for a method (`async handle(ctx) { … }`) or a function-valued
 *   property (`handle: async (ctx) => { … }`, `handle: function (…) { … }`, and the concise arrow form).
 * - `refs`: `prop -> identifier` for a property that NAMES a function (`handle: handleRecall`).
 *
 * The object is bounded by `balancedFrom` and split by `argumentsOf`, both of which skip strings — a tool's
 * description is full of `{ … }` examples, and a naive brace count ends the object inside one of them.
 */
export function topLevelObjects(src) {
  const out = new Map();
  for (const m of src.matchAll(/(?:^|\n)(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=\n]+)?=\s*\{/g)) {
    const brace = m.index + m[0].length - 1;
    let group;
    let parts;
    try {
      group = balancedFrom(src, brace, `the object ${m[1]}`);
      parts = argumentsOf(src, brace, `the object ${m[1]}`);
    } catch { continue; }
    const strings = new Map();
    const methods = new Map();
    const refs = new Map();
    let cursor = brace;
    for (const part of parts) {
      const at = src.indexOf(part, cursor);
      if (at < 0 || at > brace + group.length) continue;
      cursor = at + part.length;
      const str = /^([A-Za-z_$][\w$]*)\s*:\s*(['"])((?:\\.|(?!\2).)*)\2\s*$/.exec(part);
      if (str) { strings.set(str[1], str[3]); continue; }
      const ref = /^([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)\s*$/.exec(part);
      if (ref) { refs.set(ref[1], ref[2]); continue; }
      // Method shorthand: `async handle(ctx: ToolContext): Promise<ToolResult> { … }`.
      const method = /^(?:async\s+)?\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>(]*>)?\s*\(/.exec(part);
      if (method && !['if', 'for', 'while', 'switch'].includes(method[1])) {
        const paren = at + part.indexOf('(', method[0].length - 1);
        const close = matchFrom(src, paren, '(', ')');
        const body = close < 0 ? -1 : bodyBraceAfter(src, close);
        if (body > 0 && body < at + part.length) {
          methods.set(method[1], { body: src.slice(body, at + part.length), start: body });
          continue;
        }
      }
      // A function-valued property: arrow (block or concise) or `function` expression. The whole value is
      // the body — a concise arrow has nothing else to be.
      const fnValue = /^([A-Za-z_$][\w$]*)\s*:\s*(?:async\s+)?(?:function\b|(?:<[^>(]*>)?\s*\([^]*?\)\s*(?::[^=]*?)?=>|[A-Za-z_$][\w$]*\s*=>)/.exec(part);
      if (fnValue) {
        const valueAt = at + part.indexOf(':') + 1;
        methods.set(fnValue[1], { body: src.slice(valueAt, at + part.length), start: valueAt });
      }
    }
    out.set(m[1], { strings, methods, refs, start: brace, end: brace + group.length });
  }
  return out;
}

/**
 * Every top-level BINDING whose initializer builds a closure, as `name -> { body, start }` — `body` the initializer
 * expression, `start` its offset in `src`. A name `taken` already (a top-level function or object) is not one.
 *
 * **What this is for: a closure built at module scope runs when the file's functions use what it was handed to.**
 * The sync engine's cycle runner (`sync/network-cycle-runner.ts`) holds `const _syncRunner = createCoalescingRunner({ onQueued: (id) => log.debug(…) })`, and
 * `runSyncForNetwork` reaches `_syncRunner.run(…)` through `runNetworkCycle` — so the request that runs the cycle runs `onQueued`. With no key
 * for the binding, no walk could reach what its closures call (`Q-309`; the log gate read every reached file's module
 * scope by hand to cover it). As a key, it is reached the way a function handed on is: the closure walk follows a
 * body's REFERENCES, and `_syncRunner` is one.
 *
 * Only an initializer that is not itself a function: `const f = (x) => { … }` is a top-level function already, and
 * a concise one (`const f = (x) => g(x)`) is a gap of its own that `_space-writers.mjs` reads by hand. A binding
 * with no closure in it (`const LIMIT = 10`, `const c = col('x')`) is not a key — it calls nothing later.
 */
export function topLevelBindings(src, taken = new Set()) {
  const out = new Map();
  for (const m of src.matchAll(/(?:^|\n)(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]*)?=(?![=>])\s*/g)) {
    if (taken.has(m[1])) continue;
    const start = m.index + m[0].length;
    const fnValue = /(?:async\s+)?(?:function\b|(?:<[^>(]*>)?\s*\(|[A-Za-z_$][\w$]*\s*=>)/y;
    fnValue.lastIndex = start;
    if (fnValue.test(src)) continue;
    let statement;
    try { statement = statementFrom(src, start, `the binding ${m[1]}`); } catch { continue; }
    const body = statement.slice(0, -1);
    if (!/=>|\bfunction\b/.test(body)) continue;
    out.set(m[1], { body, start });
  }
  return out;
}

/**
 * `localName -> file` for every relative NAMESPACE import: `import * as x from './…'` and the dynamic
 * `const x = await import('./…')`. `x.foo()` then resolves to `file:foo`.
 */
export function namespaceImports(src, file, has) {
  const map = new Map();
  const add = (local, spec) => {
    const target = resolveSpecifier(spec, file, has);
    if (target) map.set(local, target);
  };
  for (const m of src.matchAll(/import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"]/g)) add(m[1], m[2]);
  for (const m of src.matchAll(/(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) add(m[1], m[2]);
  return map;
}

/**
 * What one source hands on from another module: `export { a, b as c } from '…'` as `c -> { file, exported: 'b' }`, and the files of
 * every `export * from '…'`. A name a module re-exports has no body there; {@link indexSources} follows it to the module that has.
 * The server re-exports what moved to the schema package from the modules that used to define it, so a call the server makes through
 * one of those names is followed into the package.
 */
export function reExports(src, file, has) {
  const named = new Map();
  const star = [];
  for (const m of src.matchAll(/export\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    const target = resolveSpecifier(m[2], file, has);
    if (!target) continue;
    for (const part of m[1].split(',')) {
      const p = /^\s*(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/.exec(part);
      if (p) named.set(p[2] ?? p[1], { file: target, exported: p[1] });
    }
  }
  for (const m of src.matchAll(/export\s*\*\s*from\s*['"]([^'"]+)['"]/g)) {
    const target = resolveSpecifier(m[1], file, has);
    if (target) star.push(target);
  }
  return { named, star };
}

/**
 * `localName -> { file, exported }` for every relative import in one source, static and dynamic alike.
 *
 * The dynamic form is not an exotic case to be thorough about — it is the one the boot walk needed. The
 * 5.0 link migration is reached as `const { convertLinksOnBoot } = await import('./brain/…js')`, so a
 * resolver that read only static imports would have resolved nothing at the very first hop and reported
 * a clean boot.
 */
export function relativeImports(src, file, has) {
  const map = new Map();
  const add = (clause, spec) => {
    const target = resolveSpecifier(spec, file, has);
    if (!target) return;
    for (const part of clause.split(',')) {
      const m = /^\s*([A-Za-z_$][\w$]*)(?:\s+as\s+|\s*:\s*)?([A-Za-z_$][\w$]*)?\s*$/.exec(part);
      if (!m) continue;
      const exported = m[1];
      const local = m[2] ?? m[1];
      map.set(local, { file: target, exported });
    }
  };

  for (const m of src.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) add(m[1], m[2]);
  /*
   * `[^{}();]` on the dynamic clause, not `[^}]`. The loose class matched from the `{` of the enclosing
   * `if` block all the way to the destructuring's own closing brace, so the clause came back as a hundred
   * lines of statements and no local name resolved. It found the import and learned nothing from it —
   * which is worse than missing it, because the walk then reported a clean boot.
   */
  for (const m of src.matchAll(/\{([^{}();]*)\}\s*=\s*await\s+import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) add(m[1], m[2]);

  return map;
}

/**
 * A body with every NESTED closure's block removed — what this function does when it is called, once.
 *
 * **This is what makes a boot walk mean anything.** `createApp()` really does run at boot, and its body
 * registers a hundred request handlers written inline: `app.delete('/spaces/:id', async (req, res) => {
 * await wipeSpace(…) })`. Textually that is a call to `wipeSpace` inside the function boot invokes, so a
 * walk that reads the body whole concludes that booting the server wipes a space. It was that conclusion,
 * arriving as `wipeSpace()` from a one-hop expansion, that got two earlier attempts at this withdrawn.
 *
 * A closure written at the call site is PASSED, not run — so its block belongs to whoever calls it later,
 * which for a route handler is a request and not a boot.
 *
 * The concise arrow body (`() => doThing()`, no braces) is deliberately left in place: it is overwhelmingly
 * `.map(x => f(x))` and `.filter(…)`, which do run during the call, and cutting it would need an expression
 * parser to tell those from a deferred one-liner.
 */
export function withoutNestedClosures(body) {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const rest = body.slice(i, i + 12);
    const arrow = /^=>\s*\{/.exec(rest);
    const fn = /^function\b/.test(rest) && i > 0 && !/[\w$.]/.test(body[i - 1]);
    if (arrow) {
      const brace = body.indexOf('{', i);
      const end = matchFrom(body, brace, '{', '}');
      if (end < 0) break;
      out += body.slice(i, brace + 1) + blanked(body.slice(brace + 1, end)) + '}';
      i = end;
      continue;
    }
    if (fn) {
      const paren = body.indexOf('(', i);
      const close = paren < 0 ? -1 : matchFrom(body, paren, '(', ')');
      const brace = close < 0 ? -1 : body.indexOf('{', close);
      const end = brace < 0 ? -1 : matchFrom(body, brace, '{', '}');
      if (end < 0) { out += body[i]; continue; }
      out += `function${blanked(body.slice(i + 'function'.length, brace))}{${blanked(body.slice(brace + 1, end))}}`;
      i = end;
      continue;
    }
    out += body[i];
  }
  return out;
}

/**
 * `text` with every character but a line break turned into a space.
 *
 * What a cut closure is replaced BY, so the text a call scan reads keeps every offset and every line of the body
 * it was cut from. A cut that shortened the text (it used to write `=>{}`) made an offset found in it point at
 * some other character of the real body, so a scan could say WHAT was called and never WHERE — and a gate that
 * reports a line kept its own copy of the scan instead (`_space-writers.mjs` did, with the same consumed-prefix
 * bug as this module's).
 */
function blanked(text) {
  return text.replace(/[^\r\n]/g, ' ');
}

/*
 * The three scans below match a name by LOOKBEHIND — `(?<![.\w$])` — and never by a consumed prefix character
 * (`(^|[^.\w$])name\(`). The consumed form eats the character before a name, and in `f(g(x))` the match for `f(`
 * has already eaten the `(` that `g` needs as its prefix, so a call written as the first argument of another call
 * was invisible: `new Set(accessibleSpaces(req, 'write'))` read as a route enforced by nothing, and every walk
 * built here lost that edge without saying so (`Q-309`, pinned in `call-graph-helper.test.js`).
 *
 * A name reached through a dot is a member access and stays out — but the last dot of a SPREAD (`...fn(a)`,
 * `[...gen()]`, `{ ...build() }`) is not one. The lookbehind `(?<![.\w$])` read it as one, so every call written
 * with a spread was invisible to every gate built here. `NOT_A_MEMBER` is the one spelling of "not after a
 * member dot": a dot not itself the third of three.
 */
const NOT_A_MEMBER = String.raw`(?<![\w$])(?<!(?<!\.\.)\.)`;
const CALL_PATTERN = new RegExp(String.raw`${NOT_A_MEMBER}([A-Za-z_$][\w$]*)\s*(?:<[^>(;]*>)?\s*\(`, 'g');
const MEMBER_CALL_PATTERN = new RegExp(String.raw`(?<!\?)${NOT_A_MEMBER}([A-Za-z_$][\w$]*)\s*\??\.\s*([A-Za-z_$][\w$]*)\s*(?:<[^>(;]*>)?\s*\(`, 'g');
const REFERENCE_PATTERN = new RegExp(String.raw`${NOT_A_MEMBER}([A-Za-z_$][\w$]*)(?![\w$])(?!\s*(?:\(|:(?!:)|<[^>(;]*>\s*\())`, 'g');

/**
 * Every bare `name(` this body calls when it runs, as `{ name, at, paren }` in source order — `at` the offset of
 * the name and `paren` of its bracket, both offsets into `body` itself. Less the keywords, less anything reached
 * through a dot, and less everything inside a closure it merely hands to somebody else.
 */
export function callSitesIn(body, { closures = false } = {}) {
  const sites = [];
  for (const m of callableText(body, closures).matchAll(CALL_PATTERN)) {
    if (!NOT_A_CALL.has(m[1])) sites.push({ name: m[1], at: m.index, paren: m.index + m[0].length - 1 });
  }
  return sites;
}

/** The names `callSitesIn` finds: what this body calls, without where. */
export function callsIn(body, opts = {}) {
  return new Set(callSitesIn(body, opts).map(s => s.name));
}

/**
 * Every `obj.prop(` this body calls, as `{ obj, prop, at, paren }` in source order — `obj` a bare identifier,
 * never itself reached through a dot, so `a.b.c()` is not read as `b.c()`. Optional chaining (`obj?.prop(`)
 * counts. Offsets as in `callSitesIn`.
 */
export function memberCallSitesIn(body, { closures = false } = {}) {
  const sites = [];
  for (const m of callableText(body, closures).matchAll(MEMBER_CALL_PATTERN)) {
    sites.push({ obj: m[1], prop: m[2], at: m.index, paren: m.index + m[0].length - 1 });
  }
  return sites;
}

/** The distinct `[obj, prop]` pairs `memberCallSitesIn` finds. */
export function memberCallsIn(body, opts = {}) {
  const pairs = new Map();
  for (const s of memberCallSitesIn(body, opts)) pairs.set(`${s.obj}.${s.prop}`, [s.obj, s.prop]);
  return [...pairs.values()];
}

/**
 * Every bare identifier this body NAMES without calling it — `{ write: writeExtraction }`, `.map(toView)`,
 * `setImmediate(sweep)`. Only the closure walk reads these: a function handed on during a request is one the
 * request may cause to run, and `startIngest(…, productionDeps(…))` writes through exactly such an object.
 * Property keys (`name:`) and member names (`.name`) are not references.
 */
export function referencesIn(body) {
  const names = new Set();
  for (const m of callableText(body, true).matchAll(REFERENCE_PATTERN)) {
    if (!NOT_A_CALL.has(m[1])) names.add(m[1]);
  }
  return names;
}

/**
 * What a call scan reads: the body, closures cut unless the walk asks for them, declarations neutralised —
 * every change length-preserving, so an offset found in the result is an offset into `body`.
 *
 * A DECLARATION is not a call, and reading one as a call is how a boot walk loses its shape. Scanning
 * `index.ts`'s startup section reads `async function main(…)` and sees `main(` — so `main` became a boot
 * root, and since main calls everything else, every other root sat underneath it. Attributing an offender
 * to the boot entry that reaches it then answered "main" for all of them, and a per-entry exemption
 * covered the whole boot.
 */
function callableText(body, closures) {
  return (closures ? body : withoutNestedClosures(body))
    .replace(/(\bfunction\s*\*?\s*)([A-Za-z_$][\w$]*)(?=\s*\()/g, (_, kw, name) => kw + blanked(name));
}

/**
 * Every top-level function under `dirs`, keyed `path:name`, with each file's import map beside it.
 *
 * @param {string|string[]} dirs      as `trackedSources` takes them
 * @param {object}          [opts]    passed through to `trackedSources`; `floor` here is on FUNCTIONS
 */
export function moduleIndex(dirs, opts = {}) {
  const { functionFloor = 500, ...sourceOpts } = opts;
  // The server's code includes the package it imports by name (the schema package): a walk from a door follows a call into it.
  const list = [dirs].flat();
  if (SERVER_CODE_ROOTS.some(r => list.includes(r))) list.push(...SERVER_CODE_ROOTS.filter(r => !list.includes(r)));
  const files = trackedSources(list, { untracked: true, ...sourceOpts });
  const sources = new Map(files.map(file => [file, readFileSync(join(REPO_ROOT, file), 'utf8')]));
  return indexSources(sources, { functionFloor, label: [dirs].flat().join(', ') });
}

/** The most re-export hops a name is followed through before the call graph says it cannot tell (a real chain is two or three). */
const REEXPORT_HOPS_MAX = 16;

/**
 * The same index over sources already in hand, `path -> text` — what `moduleIndex` builds once it has read the
 * tree, and what a test builds over a fixture without writing files into the repo. Comments are stripped here.
 *
 * @param {Map<string, string>} rawSources
 * @param {{functionFloor?: number, label?: string}} [opts]  `functionFloor` as `moduleIndex` takes it
 */
export function indexSources(rawSources, { functionFloor = 500, label = 'the given sources' } = {}) {
  const files = [...rawSources.keys()];
  const set = new Set(files);
  const has = f => set.has(f);

  const bodies = new Map();
  const imports = new Map();
  const reexports = new Map();
  const namespaces = new Map();
  const objects = new Map();
  const sources = new Map();
  for (const file of files) {
    const src = stripComments(rawSources.get(file));
    sources.set(file, src);
    const functions = topLevelFunctionSpans(src);
    for (const [name, { body, start }] of functions) {
      bodies.set(`${file}:${name}`, { file, name, body, start, end: start + body.length });
    }
    const fileObjects = topLevelObjects(src);
    for (const [name, obj] of fileObjects) {
      objects.set(`${file}:${name}`, { file, name, ...obj });
      for (const [prop, { body, start }] of obj.methods) {
        bodies.set(`${file}:${name}.${prop}`, { file, name: `${name}.${prop}`, body, start, end: start + body.length });
      }
    }
    for (const [name, { body, start }] of topLevelBindings(src, new Set([...functions.keys(), ...fileObjects.keys()]))) {
      bodies.set(`${file}:${name}`, { file, name, body, start, end: start + body.length, binding: true });
    }
    imports.set(file, relativeImports(src, file, has));
    reexports.set(file, reExports(src, file, has));
    namespaces.set(file, namespaceImports(src, file, has));
  }

  if (bodies.size < functionFloor) {
    // THROWS rather than handing back a thin index. A parser that quietly stops matching produces a small
    // map, a small map produces an empty reachable set, and an empty set passes every assertion written
    // over it — the silent pass this module exists to prevent, arriving inside the module itself.
    throw new Error(
      `the call graph parsed only ${bodies.size} function(s) under ${label} with a floor of `
      + `${functionFloor}. The parse is broken, not the code: a thin index makes every reachability question `
      + 'answer "no" and every gate built on it pass about code it never read.');
  }

  /**
   * Where `name`, exported by `file`, has its body: `file` itself, or — when `file` only hands it on (a re-export, an `export { x }` of
   * an import, an `export *`) — the module it came from, followed hop by hop. Null when no body is in this tree, or when the chain comes
   * back to a module it already asked (a cycle of `export *`, kept off by `seen`). A chain longer than {@link REEXPORT_HOPS_MAX}
   * THROWS (Q-668, S-C3): it used to answer the same null as "not in this tree", so a call through a long chain was dropped and a walk
   * over it reported a clean graph.
   */
  const bodyOfExport = (file, name, depth = 0, seen = new Set()) => {
    const key = `${file}:${name}`;
    if (bodies.has(key)) return key;
    if (seen.has(key)) return null;
    seen.add(key);
    if (depth > REEXPORT_HOPS_MAX) {
      throw new Error(`the call graph followed ${name} through more than ${REEXPORT_HOPS_MAX} re-export hops (now at ${file}): the reader `
        + 'cannot tell where it is declared, and a null here would drop the call. Raise REEXPORT_HOPS_MAX if the chain is real.');
    }
    const named = reexports.get(file)?.named.get(name) ?? imports.get(file)?.get(name);
    if (named) return bodyOfExport(named.file, named.exported, depth + 1, seen);
    for (const target of reexports.get(file)?.star ?? []) {
      const found = bodyOfExport(target, name, depth + 1, seen);
      if (found) return found;
    }
    return null;
  };

  /** The `path:name` a bare call in `file` refers to, or null when it leaves this tree. */
  const resolve = (file, name) => {
    const imported = imports.get(file)?.get(name);
    if (imported) {
      const found = bodyOfExport(imported.file, imported.exported);
      if (found) return found;
    }
    if (bodies.has(`${file}:${name}`)) return `${file}:${name}`;
    return null;
  };

  /*
   * A property that NAMES a function (`handle: handleRecall`) becomes an alias of that function's key, so
   * `x.handle()` and a door rooted at `X.handle` both land on the body that runs. Done after every file is
   * read, because the named function may be imported from one parsed later.
   */
  for (const obj of objects.values()) {
    for (const [prop, ref] of obj.refs) {
      const target = resolve(obj.file, ref);
      if (target && !bodies.has(`${obj.file}:${obj.name}.${prop}`)) bodies.set(`${obj.file}:${obj.name}.${prop}`, { ...bodies.get(target), alias: target });
    }
  }

  /**
   * The `path:name` a MEMBER call `obj.prop()` in `file` refers to, or null. `obj` is a namespace import, a
   * named import of an exported object literal, or a top-level object literal of `file` itself.
   */
  const resolveMember = (file, obj, prop) => {
    const ns = namespaces.get(file)?.get(obj);
    if (ns && bodies.has(`${ns}:${prop}`)) return `${ns}:${prop}`;
    const imported = imports.get(file)?.get(obj);
    if (imported && bodies.has(`${imported.file}:${imported.exported}.${prop}`)) return `${imported.file}:${imported.exported}.${prop}`;
    if (bodies.has(`${file}:${obj}.${prop}`)) return `${file}:${obj}.${prop}`;
    return null;
  };

  /**
   * Every method of the top-level objects in `file` that carry `prop` — the answer for `x.prop()` when `x` is
   * a PARAMETER. Dependency injection is written that way here (`writers: ExtractionWriters = DOOR`, then
   * `writers.bulk(…)`), and the default it falls back to is a top-level object in the same file. Same file
   * only: widening it to the tree would make every `.get(` reach every object with a `get`.
   */
  const sameFileMethods = (file, prop) => objectsIn(file)
    .filter(o => bodies.has(`${file}:${o.name}.${prop}`))
    .map(o => `${file}:${o.name}.${prop}`);

  /**
   * The top-level objects of `file`, in index order. Grouped once, and again only when the object set changes size: `sameFileMethods` is
   * asked once per unresolved member call of every body a walk visits, and filtering every object of the tree each time was a seventh
   * of the time a door walk took (b276).
   */
  let grouped = { size: -1, byFile: new Map() };
  const objectsIn = file => {
    if (grouped.size !== objects.size) {
      grouped = { size: objects.size, byFile: new Map() };
      for (const o of objects.values()) {
        if (!grouped.byFile.has(o.file)) grouped.byFile.set(o.file, []);
        grouped.byFile.get(o.file).push(o);
      }
    }
    return grouped.byFile.get(file) ?? [];
  };

  return { files, bodies, imports, namespaces, objects, sources, resolve, resolveMember, sameFileMethods };
}

/**
 * Every `path:name` reachable from `roots`, following calls to exhaustion.
 *
 * Exhaustion rather than a fixed number of hops, and the real case is why: the 5.0 link migration writes
 * three calls deep — the boot entry point calls a local helper, which calls the converter, which calls the
 * reconciler that writes. Any hop limit is a number somebody picked, and the next migration is one call
 * longer than it.
 *
 * @param {ReturnType<typeof moduleIndex>} index
 * @param {Iterable<string>} roots  `path:name` keys
 */
export function reachableFrom(index, roots, opts = {}) {
  return walkFrom(index, roots, opts).seen;
}

/**
 * The same walk, breadth-first, with the edge that first reached each key — so a gate can print HOW a
 * root reaches something (`pathTo`), not only that it does. A finding without its path is a claim the
 * reader has to re-derive by hand, and the one they re-derive wrongly is the one that gets exempted.
 *
 * @param {{closures?: boolean, edges?: (entry: object) => Iterable<string>}} [opts] `closures: true` follows
 *   what a call CAUSES — every closure written inside a reached body, and every function or object of them
 *   it hands on — rather than what it does once. See the module header for why the boot walk must not.
 *   `edges` adds the keys a body reaches in a way the text alone does not say: a caller that knows a
 *   dispatch (`callTool({ name: 'recall' })` runs the `recall` handler) supplies it, so this module does not
 *   learn one registry's shape.
 */
export function walkFrom(index, roots, { closures = false, edges } = {}) {
  const seen = new Set();
  const parent = new Map();
  const queue = [...roots].filter(k => index.bodies.has(k));

  assert.ok(queue.length > 0,
    'no root resolved to a known function, so the reachable set is empty and every question asked of it '
    + 'answers "no". Re-anchor the roots before trusting the result.');

  const visit = (from, next) => {
    if (!next || seen.has(next) || parent.has(next)) return;
    parent.set(next, from);
    queue.push(next);
  };
  // A head index, not `shift()`: the queue holds thousands of keys and a shift moves them all. The order is the same.
  for (let head = 0; head < queue.length; head++) {
    const key = queue[head];
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = index.bodies.get(key);
    const scans = scansOf(entry);
    const { calls, members } = closures ? scans.closures : scans.plain;
    for (const name of calls) visit(key, index.resolve(entry.file, name));
    if (edges) for (const next of edges(entry)) visit(key, next);
    for (const [obj, prop] of members) {
      const member = index.resolveMember(entry.file, obj, prop);
      visit(key, member);
      if (!member && closures) for (const m of index.sameFileMethods(entry.file, prop)) visit(key, m);
    }
    if (!closures) continue;
    // What a request CAUSES includes what it hands on: a named function, or an object of them.
    for (const name of scans.references) {
      visit(key, index.resolve(entry.file, name));
      const imported = index.imports.get(entry.file)?.get(name);
      const obj = imported ? index.objects.get(`${imported.file}:${imported.exported}`) : index.objects.get(`${entry.file}:${name}`);
      if (obj) for (const prop of obj.methods.keys()) visit(key, `${obj.file}:${obj.name}.${prop}`);
    }
  }
  return { seen, parent };
}

const SCANS = new WeakMap();

/**
 * What a walk reads of one body: the names it calls, the member calls it makes and the names it hands on, in the two modes a walk
 * asks (`plain` cuts nested closures, `closures` keeps them). Each is a function of the body's text alone, so it is scanned once per
 * body and not once per walk: a door walk visits thousands of bodies, a gate walks every door, and the doors share most of them
 * (the scans were 12 of the 25 s that `every-properties-writer-validates-companions` spent in its walks, b276). Kept per entry object
 * and checked against its body text, so an entry replaced by a copy with another body is scanned afresh; the lookup of what a name
 * resolves to is NOT kept, because it depends on the index and a caller adds synthetic bodies to it.
 */
function scansOf(entry) {
  let s = SCANS.get(entry);
  if (!s || s.body !== entry.body) {
    // Each scan on its first ask: a boot walk never reads the closure modes and a plain walk never reads the references.
    const mode = closures => ({ calls: [...callsIn(entry.body, { closures })], members: memberCallsIn(entry.body, { closures }) });
    s = {
      body: entry.body,
      get plain() { return (this._plain ??= mode(false)); },
      get closures() { return (this._closures ??= mode(true)); },
      get references() { return (this._references ??= [...referencesIn(entry.body)]); },
    };
    SCANS.set(entry, s);
  }
  return s;
}

/**
 * Every `intervalJob(label, everyMs, run)` registration in the index, with its `run` made a function the walk can enter (`TST-7`).
 *
 * ## Why the walk cannot do this by itself
 *
 * A job's `run` is HANDED to `intervalJob`, never called by the code that registers it, and `walkFrom` follows calls (and, under
 * `closures`, closures written in a reached body) — so a run passed BY REFERENCE (`intervalJob(LABEL, MS, runEmbedStallTick)`) was
 * reached by no walk, and a gate that roots at "every timer" read a function it could not see as clean. The inline spelling had
 * the opposite problem: `intervalJob('x', MS, () => sweep())` at module scope is a binding with no name a call resolves to.
 *
 * - **A closure** is registered as a synthetic body, `file:intervalJob@<offset>`, the way `routeHandlerRoots` registers a route.
 * - **An identifier** is followed to the declaration `index.resolve` finds for it in that file (its own, or an import).
 * - **Anything else** (`this.run`, `make()`, a member of an object) is reported `unfollowable` with `key: null`. It is NEVER dropped:
 *   a gate that counts jobs must see it and either name it in an exemption or fail. That is the one place this module could hand
 *   back a smaller set quietly.
 *
 * ## Asking again costs nothing
 *
 * The scan (a regex over every source, and a parse of each match's arguments) is remembered per `sources` map (`scanIntervalJobs`), so a caller that
 * asks inside a walk's edge callback, once per function the walk visits, does not repeat it. Only the scan is remembered: the synthetic bodies are
 * inserted into the index given on EVERY call, because a copy of an index shares `sources` and owns its `bodies`.
 *
 * @param {ReturnType<typeof moduleIndex>} index  gains the synthetic bodies (idempotent: calling twice adds nothing)
 * @returns {{file: string, at: number, label: string, run: string, key: string|null, how: 'closure'|'reference'|'unfollowable'}[]}
 *   `at` is the offset of the `intervalJob` token in the comment-stripped source
 */
export function intervalJobRuns(index) {
  const out = [];
  for (const s of scanIntervalJobs(index.sources)) {
    let key = null;
    let how = 'unfollowable';
    if (s.shape === 'closure') {
      key = `${s.file}:intervalJob@${s.at}`;
      how = 'closure';
      // On every call, never only on the first: a copy of the index shares `sources` but owns its `bodies`, and the memoised scan below
      // must not leave it without the body its walk is going to look for.
      if (!index.bodies.has(key)) {
        index.bodies.set(key, { file: s.file, name: `intervalJob@${s.at}`, body: s.run, start: s.start, end: s.start + s.run.length, synthetic: true });
      }
    } else if (s.shape === 'reference') {
      key = index.resolve(s.file, s.run);
      how = key ? 'reference' : 'unfollowable';
    }
    out.push({ file: s.file, at: s.at, label: s.label, run: s.run, key, how });
  }
  return out;
}

/** The textual scan of `intervalJobRuns`, remembered per `sources` map (the one thing an index and its cut copies share). */
const intervalJobScans = new WeakMap();

/**
 * Every `intervalJob(` registration in the sources and the shape of its `run`, with no index state: what a copy of the index
 * needs from the scan. Remembered per `sources` map, so a caller that asks again (a walk's edge callback runs once per function
 * it visits) does not scan every source again.
 *
 * @param {Map<string, string>} sources
 * @returns {{file: string, at: number, label: string, run: string, start: number, shape: 'closure'|'reference'|'other'}[]}
 */
function scanIntervalJobs(sources) {
  const known = intervalJobScans.get(sources);
  if (known) return known;
  const scan = [];
  for (const [file, src] of sources) {
    for (const m of src.matchAll(/(?<![.\w$])intervalJob\s*(?:<[^>(;]*>)?\s*\(/g)) {
      // The declaration (`export function intervalJob(`) is not a registration.
      if (/\bfunction\s*$/.test(src.slice(Math.max(0, m.index - 12), m.index))) continue;
      const open = m.index + m[0].length - 1;
      const args = argumentsOf(src, open, `the intervalJob registration in ${file}`);
      const run = args[2] ?? '';
      const shape = /=>|^(?:async\s+)?function\b/.test(run) ? 'closure' : /^[A-Za-z_$][\w$]*$/.test(run) ? 'reference' : 'other';
      scan.push({ file, at: m.index, label: args[0] ?? '', run, start: shape === 'closure' ? src.indexOf(run, open) : -1, shape });
    }
  }
  intervalJobScans.set(sources, scan);
  return scan;
}

/**
 * The `edges` option of `walkFrom` that makes a function which REGISTERS a job reach the job's run.
 *
 * Without it `startTtlSweep()` reaches nothing the sweep does, because the sweep is a callback it hands to `intervalJob`. A
 * registration belongs to the function (or synthetic body) whose source span holds it.
 *
 * @param {ReturnType<typeof intervalJobRuns>} runs
 */
export function intervalJobEdges(runs) {
  return (entry) => runs
    .filter(r => r.key && r.file === entry.file && r.at >= entry.start && r.at < entry.end)
    .map(r => r.key);
}

/**
 * Every space act body handed to the runner (`defineSpaceActBody(kind, body)`), and the runner function that calls them.
 *
 * ## Why the walk cannot do this by itself
 *
 * A body is HANDED to the runner, which keeps it in a map and calls the one its persisted entry's kind names
 * (`bodies.get(entry.kind)`). No call names the body, so a door that registers an act reached the runner and stopped there: a
 * gate rooted at the doors read every write a body does as unreached (bundle-157 moved the restore's writes into one, and
 * `every-door-that-stores-a-record-reaches-a-validator` dropped its row for them as stale while the writes still happened).
 *
 * - **The bodies** are every `defineSpaceActBody(kind, fn)` call in the index; `fn` is followed to its declaration and the kind
 *   is a string literal or a `const` of one in that file. Anything else is returned with `key: null` (`unfollowable`), never
 *   dropped, so a gate counts it and fails.
 * - **The dispatch** is derived from `defineSpaceActBody` itself: the map its body `.set`s, and every function of that file
 *   whose body `.get`s from it.
 *
 * @param {ReturnType<typeof moduleIndex>} index
 * @returns {{ bodies: {file: string, kind: string|null, fn: string, key: string|null}[], dispatchers: string[] }}
 */
export function spaceActBodies(index) {
  const bodies = [];
  let dispatchers = [];
  for (const [file, src] of index.sources) {
    for (const m of src.matchAll(/(?<![.\w$])defineSpaceActBody\s*\(/g)) {
      if (/\bfunction\s*$/.test(src.slice(Math.max(0, m.index - 12), m.index))) {
        const decl = index.bodies.get(`${file}:defineSpaceActBody`);
        assert.ok(decl, `${file} declares defineSpaceActBody, but the index has no body for it - re-anchor`);
        const map = /([A-Za-z_$][\w$]*)\s*\.\s*set\s*\(/.exec(decl.body)?.[1];
        assert.ok(map, `defineSpaceActBody in ${file} no longer .set()s a map, so the runner's dispatch cannot be found - re-anchor`);
        const get = new RegExp(`(?<![\\w$])${map}\\s*\\.\\s*get\\s*\\(`);
        dispatchers = [...index.bodies.entries()].filter(([, b]) => b.file === file && get.test(b.body)).map(([k]) => k);
        continue;
      }
      const args = argumentsOf(src, m.index + m[0].length - 1, `the defineSpaceActBody call in ${file}`);
      const [kindArg = '', fn = ''] = args;
      const literal = /^['"]([\w-]+)['"]$/.exec(kindArg)?.[1];
      const constant = /^[A-Za-z_$][\w$]*$/.test(kindArg)
        ? new RegExp(`\\bconst\\s+${kindArg}\\s*=\\s*['"]([\\w-]+)['"]`).exec(src)?.[1] : undefined;
      const key = /^[A-Za-z_$][\w$]*$/.test(fn) ? index.resolve(file, fn) : null;
      bodies.push({ file, kind: literal ?? constant ?? null, fn, key: key ?? null });
    }
  }
  return { bodies, dispatchers };
}

/**
 * The `edges` option of `walkFrom` that makes the runner's dispatch reach every act body. Every body, not the kind's: the dispatch
 * reads the kind from a persisted entry, which no source tells, so a door that reaches the runner may cause any of them.
 *
 * @param {ReturnType<typeof spaceActBodies>} acts
 */
export function spaceActBodyEdges(acts) {
  const from = new Set(acts.dispatchers);
  const to = acts.bodies.map(b => b.key).filter(Boolean);
  return (entry) => (from.has(`${entry.file}:${entry.name}`) ? to : []);
}

/** The chain of keys from a root to `key`, root first, read off `walkFrom`'s parent map. */
export function pathTo(parent, key) {
  const chain = [key];
  while (parent.has(chain[0])) chain.unshift(parent.get(chain[0]));
  return chain;
}

/**
 * The key of the MCP tool handler registered under `tool` — the name `TOOL_RIGHTS` prices it by.
 *
 * Found by the tool object's own `name:` literal rather than by the variable holding it, because the two
 * differ (`queryTool` is `filter`, `find_similarTool` is `similar`) and the name is what a caller, and the
 * rights table, know it as. Throws when it resolves to anything but exactly one handler: a door that roots
 * nothing makes every question about it answer "no".
 */
export function toolHandlerRoot(index, tool) {
  const hits = [...index.objects.values()]
    .filter(o => o.strings.get('name') === tool && index.bodies.has(`${o.file}:${o.name}.handle`));
  assert.equal(hits.length, 1,
    `the tool '${tool}' resolved to ${hits.length} handler object(s) `
    + `(${hits.map(o => `${o.file}:${o.name}`).join(', ') || 'none'}); expected exactly one with a name: '${tool}' `
    + 'literal and a handle method. Re-anchor toolHandlerRoot before trusting any walk from it.');
  return `${hits[0].file}:${hits[0].name}.handle`;
}

/**
 * The roots of one REST registration: its inline handler and middleware as a function of their own, plus
 * every function the registration NAMES as a handler or middleware.
 *
 * @param {ReturnType<typeof moduleIndex>} index  gains one synthetic body per route, keyed
 *   `file:METHOD /served/path` — a key with a space in it, so it can never collide with a function's.
 * @param {{method: string, path: string, file: string, at: number}} route  as `mountedRoutes` returns it;
 *   `at` is an offset into the comment-stripped source, which is what `index.sources` holds.
 */
export function routeHandlerRoots(index, route) {
  const src = index.sources.get(route.file);
  assert.ok(src, `${route.file} is not in the index, so the route ${route.method} ${route.path} cannot be rooted`);
  const open = src.indexOf('(', route.at);
  const label = `${route.method} ${route.path}: the route registration`;
  const group = balancedFrom(src, open, label);
  const args = argumentsOf(src, open, label).slice(1);
  const key = `${route.file}:${route.method} ${route.path}`;
  index.bodies.set(key, {
    file: route.file, name: `${route.method} ${route.path}`, body: args.join(',\n'),
    start: open, end: open + group.length, synthetic: true,
  });
  const roots = [key];
  for (const arg of args) {
    const bare = /^([A-Za-z_$][\w$]*)$/.exec(arg);
    const member = /^([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)$/.exec(arg);
    const named = bare ? index.resolve(route.file, bare[1]) : member ? index.resolveMember(route.file, member[1], member[2]) : null;
    if (named) roots.push(named);
  }
  return roots;
}
