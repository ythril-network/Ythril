/**
 * A type control must offer the types the SERVER will accept.
 *
 * ## The bug underneath the bug
 *
 * The owner reported a wording problem: the chrono type filter was labelled "kind" and its dropdown listed
 * standard values instead of schema-derived ones. The label was real. What sat under it was worse.
 *
 * `getAllowedChronoTypes` (server/src/spaces/schema-validation.ts) is **exclusive**:
 *
 *     const customTypes = meta?.typeSchemas?.chrono;
 *     if (customTypes && Object.keys(customTypes).length > 0) return new Set(Object.keys(customTypes));
 *     return new Set(['event', 'deadline', 'plan', 'prediction', 'milestone']);
 *
 * A space that declares its own chrono types allows those and ONLY those — the five built-ins are refused.
 * That gate is on the REST create route, the REST update route, sync, bulk and MCP: five call sites.
 *
 * The client had **no copy of that rule**. Every chrono select of the create form and the editors bound the
 * hardcoded `store.chronoKinds`. So in a space with declared chrono types, every option the dropdown offered
 * was a value the API answers `type must be one of: …` to, and the type the space actually required was not
 * offered anywhere. The create form could not create. The form also *opened* on `'event'`, arming the
 * rejected value before the user touched anything.
 *
 * There was a free-text "custom" escape hatch beside the presets, carrying the comment "the server accepts
 * free-text values beyond the predefined enum". True when written, false once the allowlist landed — the
 * allowlist arrived later (see chrono-type-allowlist.test.js, "the gap this closes") and nobody came back for
 * the client. So the escape hatch could only ever produce a 400, which is why it is gone rather than fixed.
 *
 * ## What this gate checks, and why by shape
 *
 * Two halves, because either alone passes on the broken code:
 *
 * 1. No `<select>` in the brain UI may draw its options from a bare property. An option list that is a
 *    property rather than a call is a static array by construction — the defect itself. Calls are allowed
 *    because a call can consult `spaceMeta()`. Closed enums that are genuinely not schema-extensible
 *    (chrono lifecycle status) are named exemptions, and the exemption list is asserted to be USED, so a
 *    stale exemption cannot sit here quietly granting cover to a future static list.
 *
 * 2. The client's mirror must still agree with the server's rule: `chronoAllowedTypes` has to REPLACE the
 *    built-ins on a declared schema, not union with them. The union version is the tempting fix — it makes
 *    the schema types appear, which is what the report asked for, while still offering five values that 400.
 *
 * Mutation-tested against the pre-fix code: restoring `store.chronoKinds` in any of the selects fails
 * half 1, and rewriting the mirror as `[...chronoKinds, ...declared]` fails half 2.
 *
 * Run: node --test testing/standalone/schema-derived-type-controls.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { trackedSources } from './_sources.mjs';
import { readFileSync } from 'node:fs';
import { blockAfter, bodyOf } from './_structural-window.mjs';

const BRAIN_DIR = 'client/src/app/pages/brain';

/** Tracked files only — a gitignored scratch component is not part of the product. */
function trackedComponents() {
  // `ext` narrows to components rather than every source, and the floor is 3 because this is one directory.
  return trackedSources(BRAIN_DIR, { ext: ['.component.ts'], floor: 3 });
}

/** Comments are not code: a comment that names `store.chronoKinds` must not fail this gate, and the
 *  comment explaining the fix is exactly the text that would. */
function stripComments(src) {
  return src.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * Option lists that are legitimately static: a closed enum the space schema cannot extend. Each entry must
 * be matched by something real, so this list cannot rot into a blanket permission.
 */
const CLOSED_ENUMS = [
  // Chrono lifecycle statuses. Not schema-driven on the server either — validated against a fixed union.
  'store.chronoStatusOptions',
  // The five record collections. A space declares TYPES within a collection; it cannot add a collection,
  // and the TS union `QueryCollection` is the same fixed set.
  'queryCollections',
];

/** Every `@for (x of EXPR; track …)` that sits inside a `<select>` element. */
function selectOptionSources(src) {
  const out = [];
  /*
   * A WINDOW, converted: a select runs from its open tag to its own `</select>`, and that is a structural
   * bound rather than a length.
   *
   * The comment here used to justify the cap as stopping "a runaway match" swallowing the next select. The
   * lazy `?` already does that — the first `</select>` wins. What the number actually did was the opposite of
   * its stated purpose: a select LONGER than the cap matched nothing at all, so its options were never
   * examined and the gate reported the file clean. The cap had also already been raised once, 1600 to 2400,
   * which is the signature of a number nobody chooses — it gets raised until the test passes.
   */
  const selects = [];
  for (const m of src.matchAll(/<select\b/g)) {
    const close = src.indexOf('</select>', m.index);
    assert.ok(close > -1, `a <select> at index ${m.index} is never closed`);
    selects.push(src.slice(m.index, close + '</select>'.length));
  }
  for (const sel of selects) {
    for (const m of sel.matchAll(/@for\s*\(\s*\w+\s+of\s+([^;]+);\s*track/g)) {
      out.push(m[1].trim());
    }
  }
  return out;
}

describe('a brain type control offers server-accepted values, not a hardcoded list', () => {
  it('no <select> draws its options from a bare property', () => {
    const offenders = [];
    const exemptionsUsed = new Set();

    for (const file of trackedComponents()) {
      const src = stripComments(readFileSync(file, 'utf8'));
      for (const expr of selectOptionSources(src)) {
        if (CLOSED_ENUMS.includes(expr)) { exemptionsUsed.add(expr); continue; }
        // A call can consult the space schema; a bare property cannot. Signals and function calls both
        // end in `()`, and either is free to read `spaceMeta()`.
        if (!expr.endsWith(')')) offenders.push(`${file}: @for (… of ${expr})`);
      }
    }

    assert.deepEqual(offenders, [],
      'these option lists are static arrays — bind an accessor that consults the space schema instead:\n  ' +
      offenders.join('\n  '));

    // The gate must be looking at real selects, or it passes by finding nothing.
    assert.ok(exemptionsUsed.size > 0, 'no closed-enum select was found — the <select> scan is not matching');
    for (const exempt of CLOSED_ENUMS) {
      assert.ok(exemptionsUsed.has(exempt), `stale exemption \`${exempt}\` — nothing binds it; delete the entry`);
    }
  });

  it('the chrono select list is schema-derived on at least three surfaces', () => {
    // create form, the list's type filter, drawer: only the option lists count, so a refactor that drops one is caught.
    const files = ['chrono-tab.component.ts', 'record-drawer.component.ts'];
    let bound = 0;
    for (const f of files) {
      const src = stripComments(readFileSync(`${BRAIN_DIR}/${f}`, 'utf8'));
      bound += selectOptionSources(src).filter(expr => /^store\.chrono(AllowedTypes|TypeOptions)\(\)$/.test(expr)).length;
      assert.ok(!/@for\s*\(\s*\w+\s+of\s+store\.chronoKinds\s*;/.test(src),
        `${f} binds the built-in fallback \`store.chronoKinds\` in a template — a space that declares ` +
        '`typeSchemas.chrono` does not allow those values');
    }
    assert.ok(bound >= 3, `expected the chrono type accessors on 3+ surfaces, found ${bound}`);
  });

  it('the client mirror REPLACES the built-ins on a declared schema — it does not union with them', () => {
    const src = stripComments(readFileSync(`${BRAIN_DIR}/brain-store.service.ts`, 'utf8'));
    const at = src.indexOf('chronoAllowedTypes()');
    assert.ok(at > -1, 'chronoAllowedTypes() not found in brain-store.service.ts');
    // The method body, bounded by its own closing brace rather than by 600 characters of it.
    const body = blockAfter(src, at, 'chronoAllowedTypes');

    assert.match(body, /typeSchemas\?\.chrono/, 'the mirror must read the space\'s declared chrono types');

    // The union bug offers the declared types AND the five rejected ones. Distinguishing it from the correct
    // code needs the ternary's two branches read SEPARATELY: both mention `chronoKinds` and `declared`
    // somewhere in the body, so any proximity match between the two names passes on the bug and fails on the
    // fix. Optional chaining is stripped first — `?.` would otherwise split the ternary in the wrong place.
    const ret = /return ([^;]+);/.exec(body.replace(/\?\./g, '.'));
    assert.ok(ret, 'chronoAllowedTypes() has no single return expression to check');
    const ternary = /^([\s\S]*?)\?([\s\S]*?):([\s\S]*)$/.exec(ret[1]);
    assert.ok(ternary, 'the mirror must branch on whether the space declared any chrono types');
    const [, condition, whenDeclared, fallback] = ternary;

    assert.match(condition, /length\s*>\s*0/, 'the branch must test whether any chrono type was declared');
    assert.ok(!/chronoKinds/.test(whenDeclared),
      'chronoAllowedTypes() offers the built-ins in the DECLARED branch. The server rule is exclusive: when a ' +
      'space declares `typeSchemas.chrono`, the built-ins are REFUSED, so offering them there dresses five ' +
      'guaranteed 400s as valid choices.');
    assert.match(fallback, /chronoKinds/,
      'the fallback branch must offer the five built-ins — that is what the server falls back to');
  });

  it('the server rule this mirrors is still exclusive — if it changes, come back here', () => {
    const src = stripComments(readFileSync('server/src/spaces/schema-validation.ts', 'utf8'));
    // The whole function, to the next top-level declaration.
    const fnBody = bodyOf(src, 'getAllowedChronoTypes', 'the client mirror has lost its subject');
    // Two returns, one per branch, and the declared branch returns ONLY the declared keys.
    assert.match(fnBody, /return new Set\(Object\.keys\(customTypes\)\)/,
      'the declared branch no longer returns exactly the declared keys — re-check chronoAllowedTypes()');
  });
});
