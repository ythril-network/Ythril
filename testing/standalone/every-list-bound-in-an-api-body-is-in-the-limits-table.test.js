/**
 * Every list a request body of `server/src/api` bounds with a named count draws that count from `util/request-bounds.ts`, and the
 * limits table of the integration guide names the field beside the number (Q-148, the check the webhook `networks` bound would have been
 * caught by).
 *
 * ## What it prevents
 *
 * A webhook's `networks` list was capped by a constant of its own in `api/webhooks.ts` (`MAX_NETWORK_IDS = 1_000`) while its sibling `spaces`
 * took `MAX_SPACE_IDS` from `request-bounds.ts`, and the table in `docs/integration-guide/03-auth-and-limits.md` listed only the sibling:
 * a caller reading the table was told a webhook's spaces were capped and nothing of its networks. A bound declared where it is used is
 * a bound the table, the MCP schema and the next door cannot read.
 *
 * ## The rule
 *
 * For each `field: z.array(...).max(NAME)` line under `server/src/api` where `NAME` is a bare identifier:
 *
 * - `NAME` declared in that file (`const NAME = <number>`) is a problem: the bound belongs in `util/request-bounds.ts`;
 * - `NAME` imported from `util/request-bounds` must have a row in the "Request bounds" table that names the field (`` `field` ``) and the
 *   number (spaced in thousands or not).
 *
 * A bound from another module (a protocol's own limit) and a bound that is a literal or an expression are not read: only the shared module
 * is a place the docs can be held to. The sites it leaves unread are named in the return of the change that built this rule.
 *
 * ## Seen red
 *
 * On cd00d941f the real tree fails it: `api/webhooks.ts` declares `MAX_NETWORK_IDS` itself and the table has no `networks`. The rule also runs
 * on planted sources (a local declaration, an imported bound with no row, a row without the field).
 *
 * Run: node --test testing/standalone/every-list-bound-in-an-api-body-is-in-the-limits-table.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, readTrackedSources } from './_sources.mjs';

const BOUNDS_FILE = 'server/src/util/request-bounds.ts';
const LIMITS_DOC = 'docs/integration-guide/03-auth-and-limits.md';

/** The `export const NAME = <number>` constants of the shared module, as `name -> value`; an expression of two factors (`1024 * 1024`) is multiplied. */
export function sharedBounds(text) {
  const out = new Map();
  for (const m of text.matchAll(/^export const (\w+)\s*=\s*([\d_]+(?:\s*\*\s*[\d_]+)*)\s*;/gm)) {
    out.set(m[1], m[2].split('*').map(f => Number(f.replace(/_/g, '').trim())).reduce((a, b) => a * b, 1));
  }
  return out;
}

/** The rows of the "Request bounds" table, each with its digits joined (`1 000` and `1,000` read `1000`). */
export function limitsRows(doc) {
  const start = doc.indexOf('### Request bounds');
  assert.ok(start >= 0, `${LIMITS_DOC} has no "Request bounds" section`);
  const end = doc.indexOf('**Left open on purpose', start);
  assert.ok(end > start, `${LIMITS_DOC}'s "Request bounds" section has no "Left open on purpose" paragraph after its table`);
  return doc.slice(start, end).split('\n').filter(l => l.startsWith('|'))
    .map(l => l.replace(/(?<=\d)[ \xa0\u{202f},](?=\d{3}\b)/gu, ''));
}

/**
 * The problems of `files` (`{ file, text }` under `server/src/api`) against the shared `bounds` and the table's `rows`, as sentences.
 *
 * @returns {string[]}
 */
export function listBoundProblems(files, bounds, rows) {
  const problems = [];
  for (const { file, text } of files) {
    const lines = text.split('\n');
    lines.forEach((raw, i) => {
      if (/^\s*(\*|\/\/|\/\*)/.test(raw)) return;
      const m = /^\s*['"]?([\w-]+)['"]?:\s*z\.array\(.*\)\.max\((\w+)\)/.exec(raw);
      if (!m) return;
      const [, field, name] = m;
      const where = `${file}:${i + 1}`;
      if (new RegExp(`^(?:export )?const ${name}\\s*=\\s*[\\d_]+`, 'm').test(text)) {
        problems.push(`${where}: the bound of \`${field}\` (${name}) is declared in this file; put it in ${BOUNDS_FILE}, where the table and the other doors read it`);
        return;
      }
      if (!new RegExp(`import[^;]*\\b${name}\\b[^;]*from '[^']*util/request-bounds\\.js'`).test(text)) return; // another module's own limit
      const value = bounds.get(name);
      if (value === undefined) {
        problems.push(`${where}: ${name} is imported from request-bounds but ${BOUNDS_FILE} declares no numeric ${name}`);
        return;
      }
      if (!rows.some(r => r.includes(`\`${field}\``) && new RegExp(`(?<![\\d.])${value}(?![\\d.])`).test(r))) {
        problems.push(`${where}: \`${field}\` may hold at most ${value} (${name}) and no row of the "Request bounds" table in ${LIMITS_DOC} names both the field and ${value}`);
      }
    });
  }
  return problems;
}

describe('every list bound in an api body is in the limits table', () => {
  /** Table rows as a guide's section holds them, read the way the real table is. */
  const table = (...rows) => limitsRows(['### Request bounds', ...rows, '**Left open on purpose**'].join('\n'));
  const ROWS = table(
    '| a list of space ids | 1 000 | a network\'s `spaces`, a webhook\'s `spaces` |',
    '| `ids` in a conflict bulk-resolve | 2 000 | `POST /api/conflicts/bulk-resolve` |',
  );
  const BOUNDS = sharedBounds('export const MAX_SPACE_IDS = 1_000;\nexport const MAX_NETWORK_IDS = 1_000;\nexport const NOTIFY_RING_MAX_BYTES = 1024 * 1024;\n');
  const IMPORT = "import { MAX_SPACE_IDS, MAX_NETWORK_IDS } from '../util/request-bounds.js';\n";
  const file = (text) => [{ file: 'server/src/api/planted.ts', text }];

  it('reads the shared module\'s constants, underscores and products included', () => {
    assert.deepEqual([...BOUNDS], [['MAX_SPACE_IDS', 1000], ['MAX_NETWORK_IDS', 1000], ['NOTIFY_RING_MAX_BYTES', 1048576]]);
  });

  it('accepts a bound imported from the shared module whose row names the field and the number', () => {
    assert.deepEqual(listBoundProblems(file(`${IMPORT}  spaces: z.array(z.string()).max(MAX_SPACE_IDS).optional(),`), BOUNDS, ROWS), []);
  });

  it('refuses a bound declared in the api file itself', () => {
    const problems = listBoundProblems(file("const MAX_NETWORK_IDS = 1_000;\n  networks: z.array(z.string()).max(MAX_NETWORK_IDS).optional(),"), BOUNDS, ROWS);
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0], /declared in this file/);
  });

  it('refuses an imported bound whose table row does not name the field', () => {
    const problems = listBoundProblems(file(`${IMPORT}  networks: z.array(z.string()).max(MAX_NETWORK_IDS).optional(),`), BOUNDS, ROWS);
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0], /`networks`.*1000/);
  });

  it('refuses an imported bound whose row names the field with another number, and leaves a literal, an expression and another module\'s limit unread', () => {
    const stale = table('| a list of space ids | 500 | a webhook\'s `spaces` |');
    assert.equal(listBoundProblems(file(`${IMPORT}  spaces: z.array(z.string()).max(MAX_SPACE_IDS),`), BOUNDS, stale).length, 1);
    const unread = [
      '  leaveOut: z.array(z.string()).max(1000).optional(),',
      '  events: z.array(z.string()).max(ALL_WEBHOOK_EVENTS.size).optional(),',
      "  tombstones: z.array(z.unknown()).max(MAX_TOMBSTONES_PER_REQUEST).default([]),",
    ].join('\n');
    assert.deepEqual(listBoundProblems(file(`import { MAX_TOMBSTONES_PER_REQUEST } from '../sync/limits.js';\n${unread}`), BOUNDS, ROWS), []);
  });

  it('holds on the real api sources, the shared module and the guide\'s table', () => {
    const files = readTrackedSources('server/src/api', { floor: 20 });
    assert.ok(files.some(f => f.file === 'server/src/api/webhooks.ts'), 'the scan did not reach api/webhooks.ts');
    const bounds = sharedBounds(readFileSync(join(REPO_ROOT, BOUNDS_FILE), 'utf8'));
    assert.ok(bounds.has('MAX_SPACE_IDS'), 'the shared module read has no MAX_SPACE_IDS');
    const rows = limitsRows(readFileSync(join(REPO_ROOT, LIMITS_DOC), 'utf8'));
    assert.ok(rows.length >= 10, `the "Request bounds" table read has ${rows.length} rows`);
    assert.deepEqual(listBoundProblems(files, bounds, rows), []);
  });
});
