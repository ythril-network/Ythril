/**
 * Every outbound peer request takes its timeout from `server/src/sync/peer-timeouts.ts`, the one module of named peer budgets (Q-318).
 *
 * ## The defect it prevents
 *
 * `peer-timeouts.ts` called itself "the budgets every outbound sync request is given" while the peer fetch module declared its own
 * default and transfer budgets, the join handshake and the invite redemption wrote `AbortSignal.timeout(15_000)` and `(30_000)` at the
 * call, and the member notices and the schema snapshot each kept a module-level literal. One budget could then change without the
 * others, and nobody reading the module that claims to hold them would see it.
 *
 * ## What it refuses, in which files
 *
 * The scope is derived, never listed: every tracked server file that imports the peer fetch module (`sync/peer-fetch.ts`), and every
 * file that imports a module of that first set which exports a function taking a `timeoutMs` (a door that sends to a peer on its
 * caller's budget, such as the member-notice sender). In those files, with comments blanked, it refuses:
 *
 * - `AbortSignal.timeout(<number>)`: a literal budget at the call;
 * - a declaration of a `…TIMEOUT…` name to a number: a budget kept beside the module that holds them;
 * - `timeoutMs: <number>` and `timeoutMs = <number>`: a literal budget handed to a door, or a door's literal default.
 *
 * `peer-timeouts.ts` is the one place such a declaration belongs, and it is outside the scope by construction (it imports nothing).
 *
 * Run: node --test testing/standalone/every-peer-call-takes-its-timeout-from-the-shared-budgets.test.js
 * (requires a prior `npm run build:server`: the plant reads the budgets' values from the built module)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, SERVER_SOURCE_ROOT, trackedSources } from './_sources.mjs';
import { relativeImports } from './_import-closure.mjs';
import { blankComments } from './_strip-comments.mjs';

const PEER_FETCH = `${SERVER_SOURCE_ROOT}/sync/peer-fetch.ts`;
const BUDGETS = `${SERVER_SOURCE_ROOT}/sync/peer-timeouts.ts`;

const read = (f) => readFileSync(join(REPO_ROOT, f), 'utf8');

/** The shapes of a literal peer budget; built fresh per call, so no shared `lastIndex` under-scans. */
const literalShapes = () => [
  { what: 'a literal AbortSignal.timeout', re: /AbortSignal\.timeout\(\s*[\d(]/g },
  { what: 'a TIMEOUT name declared to a number', re: /\b(?:const|let|var)\s+[A-Z0-9_]*TIMEOUT[A-Z0-9_]*\s*(?::\s*\w+\s*)?=\s*[\d(]/g },
  { what: 'a literal timeoutMs', re: /\btimeoutMs\s*(?::\s*number\s*)?[:=]\s*[\d(]/g },
];

/** Each literal budget in `src`, with its line in the original source (comments blanked, lines kept). */
function literalBudgets(src) {
  const code = blankComments(src);
  const lines = src.split('\n');
  const found = [];
  for (const { what, re } of literalShapes()) {
    for (const m of code.matchAll(re)) {
      const line = code.slice(0, m.index).split('\n').length;
      found.push({ what, line, text: lines[line - 1].trim() });
    }
  }
  return found;
}

/** The files that call a peer: importers of the peer fetch module, and importers of a door among them that takes a `timeoutMs`. */
function peerCallingFiles() {
  const files = trackedSources(SERVER_SOURCE_ROOT, { specs: false });
  const imports = new Map(files.map(f => [f, relativeImports(f)]));
  const direct = files.filter(f => f !== PEER_FETCH && imports.get(f).includes(PEER_FETCH));
  const doors = direct.filter(f => /\bexport\s+(?:async\s+)?function\s+\w+\s*\([^)]*\btimeoutMs\b/.test(blankComments(read(f))));
  const viaDoor = files.filter(f => imports.get(f).some(i => doors.includes(i)));
  return { scope: [...new Set([PEER_FETCH, ...direct, ...viaDoor])].filter(f => f !== BUDGETS).sort(), doors };
}

describe('every peer call takes its timeout from the shared budgets (Q-318)', () => {
  const { scope, doors } = peerCallingFiles();

  it('finds the files that call a peer: the peer fetch module, its importers, and the importers of a timeout-taking door', () => {
    // A floor: a scope that shrank to nothing would pass the refusal below about nothing.
    assert.ok(scope.length >= 12, `only ${scope.length} peer-calling files found: ${scope.join(', ')}`);
    assert.ok(scope.includes(PEER_FETCH), 'the peer fetch module is in scope');
    assert.ok(doors.length >= 1, 'no module exporting a function that sends to a peer with a timeoutMs was found');
  });

  it('no file that calls a peer writes its own literal budget', () => {
    const findings = scope.flatMap(f => literalBudgets(read(f)).map(x => `${f}:${x.line} ${x.what}: ${x.text}`));
    assert.deepEqual(findings, [], `every peer budget is a named export of ${BUDGETS}; move these there:\n${findings.join('\n')}`);
  });

  it('refuses a planted literal: a scope file with one budget name replaced by its value, and a budget declaration copied in', async () => {
    const budgets = await import('../../server/dist/sync/peer-timeouts.js');
    const names = Object.keys(budgets).filter(n => typeof budgets[n] === 'number');
    const passes = (f, n) => blankComments(read(f)).includes(`timeout(${n})`);
    const user = scope.find(f => names.some(n => passes(f, n)));
    assert.ok(user, 'no scope file passes a shared budget to AbortSignal.timeout, so the plant has nothing to replace');
    const name = names.find(n => passes(user, n));
    const src = read(user);
    const planted = src.replace(`timeout(${name})`, `timeout(${budgets[name]})`);
    assert.notEqual(planted, src, 'the plant changed the file');
    assert.ok(literalBudgets(planted).some(x => x.what === 'a literal AbortSignal.timeout'), `${user} with ${name} replaced by its value is refused`);

    const declaration = read(BUDGETS).split('\n').find(l => /^export const [A-Z0-9_]*TIMEOUT[A-Z0-9_]* = \d/.test(l));
    assert.ok(declaration, `${BUDGETS} declares at least one TIMEOUT budget to copy`);
    const copied = `${src}\n${declaration.replace(/^export /, '')}\n`;
    assert.ok(literalBudgets(copied).some(x => x.what === 'a TIMEOUT name declared to a number'), `a copy of "${declaration}" in ${user} is refused`);
  });
});
