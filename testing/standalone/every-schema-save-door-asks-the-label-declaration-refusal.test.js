/**
 * Every door that saves a type schema asks `typeSchemasRefusal` (Q-765, design P9 pick A), and no door asks the `$ref` half alone.
 *
 * ## What it prevents
 *
 * A cross-label contradiction (an inverse name that is also a label, a name two labels claim) is not refused by the strict body: a stored
 * or merged meta is parsed by that body, so a refusal there would refuse a whole stored meta at boot. It is refused at the SAVE doors, by
 * `typeSchemasRefusal` (`schema/src/validate.ts`), the `$ref` refusal and the label-declaration refusal in one call. A door that saves
 * without it stores a contradiction nothing refuses later. That happened before this gate was written: the schema library's group apply
 * (`POST /api/schema-library/groups/:group/apply`) commits `$ref`s through `commitOwnMetaEdit` and never asked the `$ref` refusal, since its
 * references resolve by construction, so a group entry declaring `inverseOf: ownedBy` on a space that has `ownedBy` would be stored.
 *
 * ## What holds
 *
 * - DERIVED, not listed: every function or route handler that calls `commitOwnMetaEdit` (the one commit of a space's own definitions)
 *   calls `typeSchemasRefusal` in its own body, or is exempt below with its reason. An exemption that names no caller fails, so the list
 *   cannot outlive its subject.
 * - The three planners every other save reaches (the space PATCH and `schema_update` through `planSpaceMetaUpdate`, creation through
 *   `planSpaceCreate`, the dry run through `beginSchemaValidate`) and the package's own `validateSpaceMeta` call it.
 * - No body but `typeSchemasRefusal` itself calls `libraryRefRefusal`: the `$ref` half alone is the door that skipped the other half.
 * - Mutation: the group apply's call renamed in a copy of the sources is found.
 * - Every call of `typeSchemasRefusal` says the switch it judges by (`rdf:`, Q-769/Q-770): the type relations are refused while RDF is off,
 *   an own `sameAs` while it is on, and switching off is judged against the switch before the write. The option is required in the type, so
 *   the compiler holds every door; this holds the source too, derived from every call in `server/src` and `schema/src` (a floor of the seven
 *   save doors), and a call with its `rdf:` removed in a copy is found.
 *
 * Run: node --test testing/standalone/every-schema-save-door-asks-the-label-declaration-refusal.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { indexSources, routeHandlerRoots, callsIn } from './_call-graph.mjs';
import { mountedRoutes } from './_routes.mjs';
import { REPO_ROOT, SERVER_CODE_ROOTS, trackedSources } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';

const COMMIT = 'server/src/spaces/effective-meta.ts:commitOwnMetaEdit';
const REFUSAL = 'typeSchemasRefusal';
const REF_HALF = 'libraryRefRefusal';
const BODY = 'typeSchemasRefusalBody';
const REFUSAL_HOME = 'schema/src/validate.ts:typeSchemasRefusal';
const GROUP_APPLY = 'server/src/api/schema-library.ts:POST /api/schema-library/groups/:group/apply';

/** The planners a save reaches besides the commit's own callers: each asks the refusal itself. */
const PLANNERS = Object.freeze([
  'server/src/spaces/meta-update.ts:planSpaceMetaUpdate',
  'server/src/spaces/space-create.ts:planSpaceCreate',
  'server/src/spaces/schema-validate-door.ts:beginSchemaValidate',
  'schema/src/validate.ts:validateSpaceMeta',
]);

/** Callers of the commit that need not ask, each with its reason. */
const EXEMPT = Object.freeze({
  // The type DELETE is not exempt (Q-770, slice 1 review F4): removing a type removes a declaration, and with it the target of every
  // relation that named it, which is a contradiction (`missing`) the save refuses. It asks the refusal as every other door does.
  'server/src/spaces/meta-update.ts:applySpaceMetaUpdate':
    'the layered edit commits the merged meta of a plan planSpaceMetaUpdate made, which asked the refusal on that same merged map',
});

const files = trackedSources(SERVER_CODE_ROOTS, { untracked: true });
const RAW = new Map(files.map(file => [file, readFileSync(join(REPO_ROOT, file), 'utf8')]));
const ROUTES = mountedRoutes();

function indexOf(raw) {
  const index = indexSources(raw, { label: SERVER_CODE_ROOTS.join(', ') });
  for (const r of ROUTES) routeHandlerRoots(index, r);
  return index;
}

/** What the rule finds over one index: `{ callers, findings }`. */
function judge(index) {
  const callers = [];
  const findings = [];
  for (const [key, unit] of index.bodies) {
    // A route's handler is a closure, and the commit is called inside the callback it hands on: both are what this unit's request causes.
    const calls = callsIn(unit.body, { closures: true });
    if (calls.has('commitOwnMetaEdit') && index.resolve(unit.file, 'commitOwnMetaEdit') === COMMIT && key !== COMMIT) {
      callers.push(key);
      if (!calls.has(REFUSAL) && !(key in EXEMPT)) findings.push(`${key} commits a space's own definitions and never asks ${REFUSAL}`);
    }
    if (calls.has(REF_HALF) && key !== REFUSAL_HOME) findings.push(`${key} asks ${REF_HALF} alone: ask ${REFUSAL}, which is that and the label declarations`);
    // Drive DR3: what the refusal found is answered through the one body (`{ error, code, causes }`), never `{ error: refusal.message }`, which
    // drops the code a client words the refusal by. A server unit that asks the refusal and builds its own body is the door that lost it.
    if (calls.has(REFUSAL) && unit.file.startsWith('server/') && !calls.has(BODY)) findings.push(`${key} asks ${REFUSAL} and never answers it through ${BODY}`);
  }
  for (const planner of PLANNERS) {
    const unit = index.bodies.get(planner);
    if (!unit) findings.push(`${planner} is gone: re-anchor the planner list`);
    else if (!callsIn(unit.body, { closures: true }).has(REFUSAL)) findings.push(`${planner} never asks ${REFUSAL}`);
  }
  for (const key of Object.keys(EXEMPT)) if (!callers.includes(key)) findings.push(`the exemption ${key} names no caller of commitOwnMetaEdit any more: remove it`);
  return { callers, findings };
}

describe('every schema save door asks the label-declaration refusal', () => {
  const { callers, findings } = judge(indexOf(RAW));

  it('the commit has the callers the gate is about (a floor, so an index that resolves nothing cannot pass)', () => {
    assert.ok(callers.length >= 5, `only ${callers.length} callers of commitOwnMetaEdit resolved: ${callers.join(', ')}`);
    assert.ok(callers.includes(GROUP_APPLY), `the group apply is not among the callers: ${callers.join(', ')}`);
  });

  it('every caller asks it or is exempt with its reason, every planner asks it, and nothing asks the $ref half alone', () => {
    assert.deepEqual(findings, []);
  });

  it('mutation: the group apply without its call is found', () => {
    const src = RAW.get('server/src/api/schema-library.ts');
    assert.ok(src.includes(`${REFUSAL}(`), 'the group apply file holds no call to mutate');
    const mutated = new Map(RAW);
    // Same length, so every route offset taken from the real file still points at its registration.
    mutated.set('server/src/api/schema-library.ts', src.replaceAll(`${REFUSAL}(`, `${REFUSAL.slice(0, -1)}X(`));
    const out = judge(indexOf(mutated));
    assert.ok(out.findings.some(f => f.startsWith(GROUP_APPLY)), `the mutated group apply was not found: ${out.findings.join('; ')}`);
  });
});

describe('every door that asks the refusal answers it through the one body (drive DR3)', () => {
  const { findings } = judge(indexOf(RAW));

  it('no server unit asks the refusal and builds its own body', () => {
    assert.deepEqual(findings.filter(f => f.includes(BODY)), []);
  });

  it('mutation: the group apply answering with its own `{ error }` is found', () => {
    const file = 'server/src/api/schema-library.ts';
    const src = RAW.get(file);
    assert.ok(src.includes(`${BODY}(`), 'the group apply holds no call of the body to mutate');
    const mutated = new Map(RAW);
    mutated.set(file, src.replaceAll(`${BODY}(`, `${BODY.slice(0, -1)}X(`));
    assert.ok(judge(indexOf(mutated)).findings.some(f => f.startsWith(GROUP_APPLY) && f.includes(BODY)), 'the group apply without the body was not found');
  });
});

/** The save doors at least: both space PUTs, the planner, the dry run, creation, the group apply and the package's own check. */
const RDF_CALL_FLOOR = 7;

/** Each call of the refusal in `raw` (comments blanked, so offsets are the file's), with its argument text and its line. */
function refusalCalls(raw) {
  const calls = [];
  for (const [file, text] of raw) {
    const src = blankComments(text);
    // The declaration is not a call: its name's offset, found by the declaration's own shape.
    const declared = new Set([...src.matchAll(new RegExp(`\\bfunction\\s+(${REFUSAL})\\(`, 'g'))].map(d => d.index + d[0].indexOf(REFUSAL)));
    const re = new RegExp(`\\b${REFUSAL}\\(`, 'g');
    for (let m = re.exec(src); m; m = re.exec(src)) {
      if (declared.has(m.index)) continue;
      let depth = 0, end = m.index + m[0].length - 1;
      for (; end < src.length; end++) {
        if (src[end] === '(') depth++;
        else if (src[end] === ')' && --depth === 0) break;
      }
      calls.push({ at: `${file}:${src.slice(0, m.index).split('\n').length}`, args: src.slice(m.index + m[0].length, end) });
    }
  }
  return calls;
}

describe('every call of the save-door refusal says the RDF switch it judges by', () => {
  const calls = refusalCalls(RAW);

  it('the calls are found (a floor, so a reader that finds none cannot pass)', () => {
    assert.ok(calls.length >= RDF_CALL_FLOOR, `only ${calls.length} calls of ${REFUSAL} found: ${calls.map(c => c.at).join(', ')}`);
  });

  it('each passes rdf', () => {
    assert.deepEqual(calls.filter(c => !/\brdf\s*:/.test(c.args)).map(c => `${c.at} calls ${REFUSAL} without rdf`), []);
  });

  it('mutation: the group apply\'s call without rdf is found', () => {
    const file = 'server/src/api/schema-library.ts';
    const src = RAW.get(file);
    const mutated = new Map(RAW);
    mutated.set(file, src.replace(/(typeSchemasRefusal\([^;]*?)\brdf\s*:/s, '$1rdX:'));
    assert.notEqual(mutated.get(file), src, 'the group apply holds no rdf to remove');
    assert.ok(refusalCalls(mutated).some(c => c.at.startsWith(file) && !/\brdf\s*:/.test(c.args)), 'the call without rdf was not found');
  });
});
