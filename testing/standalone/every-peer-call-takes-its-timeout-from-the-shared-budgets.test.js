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
 * file that imports one of those. A module that bounds a peer call by a deadline of its own (the join's schema fetches, which reach
 * `peerSafeFetch` through `space-meta-pull.ts`) is in scope though it never imports the peer fetch module. The chain stops there:
 * further out it reaches every file of the server, and a sidecar's or a model's timeout is not a peer's. In those files, with
 * comments blanked, it refuses:
 *
 * - `AbortSignal.timeout(<number>)`: a literal budget at the call;
 * - a declaration of a `…TIMEOUT…` or `…DEADLINE…` name to a number: a budget kept beside the module that holds them;
 * - a `…_MS` name declared to a number and then passed as a timeout (`AbortSignal.timeout(NAME)`, `timeoutMs: NAME`, `deadlineMs = NAME`):
 *   a budget whose name does not say it is one;
 * - `timeoutMs: <number>` and `timeoutMs = <number>` (and `deadlineMs`): a literal budget handed to a door, or a door's literal default.
 *
 * A second rule is about what `peer-timeouts.ts` says of itself: a budget it documents as "the default budget" is defined as
 * `PEER_TIMEOUT_MS`, never as a number that happens to equal it today.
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
const JOIN_LAYERS = `${SERVER_SOURCE_ROOT}/sync/join-layers.ts`;

const read = (f) => readFileSync(join(REPO_ROOT, f), 'utf8');

/** The shapes of a literal peer budget; built fresh per call, so no shared `lastIndex` under-scans. */
const literalShapes = () => [
  { what: 'a literal AbortSignal.timeout', re: /AbortSignal\.timeout\(\s*[\d(]/g },
  { what: 'a TIMEOUT name declared to a number', re: /\b(?:const|let|var)\s+[A-Z0-9_]*(?:TIMEOUT|DEADLINE)[A-Z0-9_]*\s*(?::\s*\w+\s*)?=\s*[\d(]/g },
  { what: 'a literal timeoutMs', re: /\b(?:timeout|deadline)Ms\s*(?::\s*number\s*)?[:=]\s*[\d(]/g },
];

/** Each `…_MS` name declared to a number in `code`, whatever else its name says. */
const numberMsNames = (code) => [...code.matchAll(/\b(?:const|let|var)\s+([A-Z][A-Z0-9_]*_MS)\s*(?::\s*\w+\s*)?=\s*[\d(]/g)].map(m => m[1]);

/** Each literal budget in `src`, with its line in the original source (comments blanked, lines kept). */
function literalBudgets(src) {
  const code = blankComments(src);
  const lines = src.split('\n');
  const lineOf = (index) => code.slice(0, index).split('\n').length;
  const found = [];
  for (const { what, re } of literalShapes()) {
    for (const m of code.matchAll(re)) {
      const line = lineOf(m.index);
      found.push({ what, line, text: lines[line - 1].trim() });
    }
  }
  for (const name of numberMsNames(code)) {
    const asTimeout = new RegExp(`AbortSignal\\.timeout\\(\\s*${name}\\b|\\b(?:timeout|deadline)Ms\\s*[:=]\\s*${name}\\b`, 'g');
    for (const m of code.matchAll(asTimeout)) {
      const line = lineOf(m.index);
      found.push({ what: `a number "${name}" passed as a timeout`, line, text: lines[line - 1].trim() });
    }
  }
  return found;
}

/**
 * The files that call a peer: the peer fetch module, the files that import it, and the files that import one of those (the second step
 * is where a deadline of its own is written around a call another module makes). Not further: the import chain of a server reaches
 * every file there is, and a sidecar's or a model's timeout is not a peer's.
 */
function peerCallingFiles() {
  const files = trackedSources(SERVER_SOURCE_ROOT, { specs: false });
  const imports = new Map(files.map(f => [f, relativeImports(f)]));
  const importersOf = (modules) => files.filter(f => imports.get(f).some(i => modules.includes(i)));
  const direct = importersOf([PEER_FETCH]);
  const viaDirect = importersOf(direct);
  return [...new Set([PEER_FETCH, ...direct, ...viaDirect])].filter(f => f !== BUDGETS).sort();
}

/** The budgets `peer-timeouts.ts` documents as "the default budget" yet defines as anything but `PEER_TIMEOUT_MS` (which is the default itself). */
function defaultBudgetsNotDefinedAsTheDefault(src) {
  const out = [];
  for (const m of src.matchAll(/\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*export const (\w+)\s*=\s*([^;]+);/g)) {
    const [, doc, name, value] = m;
    if (name !== 'PEER_TIMEOUT_MS' && /default budget/i.test(doc) && value.trim() !== 'PEER_TIMEOUT_MS') out.push(`${name} = ${value.trim()}`);
  }
  return out;
}

describe('every peer call takes its timeout from the shared budgets (Q-318)', () => {
  const scope = peerCallingFiles();

  it('finds the files that call a peer: the peer fetch module, its importers, and the importers of those', () => {
    // A floor: a scope that shrank to nothing would pass the refusal below about nothing.
    assert.ok(scope.length >= 12, `only ${scope.length} peer-calling files found: ${scope.join(', ')}`);
    assert.ok(scope.includes(PEER_FETCH), 'the peer fetch module is in scope');
    assert.ok(scope.includes(JOIN_LAYERS), 'the join-layers deadline bounds peer fetches, so join-layers.ts is in scope');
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

  it('refuses a deadline of its own: a DEADLINE name declared to a number, and a `_MS` number passed as a timeout', () => {
    const plantedTimeout = 'const RETRY_WINDOW_MS = 15_000;\nconst signal = AbortSignal.timeout(RETRY_WINDOW_MS);\n';
    assert.ok(literalBudgets(plantedTimeout).some(x => x.what.includes('"RETRY_WINDOW_MS" passed as a timeout')), 'a _MS number passed to AbortSignal.timeout is refused');
    const plantedDeadline = 'export const WHOLE_STEP_DEADLINE_MS = 15_000;\n';
    assert.ok(literalBudgets(plantedDeadline).some(x => x.what === 'a TIMEOUT name declared to a number'), 'a DEADLINE name declared to a number is refused');
    const plantedDefault = 'const CAP_MS = 9_000;\nfunction f({ deadlineMs = CAP_MS }) { return deadlineMs; }\n';
    assert.ok(literalBudgets(plantedDefault).some(x => x.what.includes('"CAP_MS" passed as a timeout')), 'a _MS number a deadlineMs defaults to is refused');
    const named = 'const CAP_MS = SHARED_MS;\nconst s = AbortSignal.timeout(CAP_MS);\n';
    assert.deepEqual(literalBudgets(named), [], 'a _MS name bound to another name is not a number');
  });

  it('a budget documented as the default budget is defined as PEER_TIMEOUT_MS, not as a number equal to it', () => {
    assert.deepEqual(defaultBudgetsNotDefinedAsTheDefault(read(BUDGETS)), [], `${BUDGETS}: define these as PEER_TIMEOUT_MS`);
    const copy = '/** Redeeming an invite key: given the control plane\'s default budget. */\nexport const COPY_TIMEOUT_MS = 30_000;\n';
    assert.deepEqual(defaultBudgetsNotDefinedAsTheDefault(copy), ['COPY_TIMEOUT_MS = 30_000'], 'a copy of the default as a number is found');
    assert.deepEqual(defaultBudgetsNotDefinedAsTheDefault(copy.replace('30_000', 'PEER_TIMEOUT_MS')), [], 'the default defined by name is not');
  });
});
