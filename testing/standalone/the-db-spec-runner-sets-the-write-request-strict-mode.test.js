/**
 * Every -db spec runs with `YTHRIL_WRITE_REQUEST_STRICT=1`, set by the runner that starts it (Q-961 S15 fix round 4, the third barrier review's R5;
 * `testing/_init/run-standalone.mjs`, `docs/integration-guide/02-hosting.md`).
 *
 * ## The rule
 *
 * A write to a record collection of a space with RDF on, made outside a write request, is refused in strict mode (`server/src/rdf/triple-index/write-request.ts`);
 * the server never sets it, the specs do. The module docblock and the hosting guide said the specs and the checker set it, and nothing did except the one spec
 * that tests the mode itself, so a write path outside every request (R4's detached ingest) ran in every other spec unmarked and unseen.
 *
 * ## The case
 *
 * The environment the runner hands each -db unit holds the variable at `1`. The gate reads the runner's source (comments stripped, as a comment that says the
 * rule would otherwise satisfy it) and finds the `envOf` of its -db units by its braces, not by a character count.
 *
 * Run: node --test testing/standalone/the-db-spec-runner-sets-the-write-request-strict-mode.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const STRICT = 'YTHRIL_WRITE_REQUEST_STRICT';
const RUNNER = 'testing/_init/run-standalone.mjs';

/** `source` without its comments (a line comment's `//` is taken only where no quote is open on the line, so a URL in a string stays). */
function withoutComments(source) {
  const noBlocks = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return noBlocks.split('\n').map((line) => {
    let quote = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quote !== null) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
      if (c === '\'' || c === '"' || c === '`') quote = c;
      else if (c === '/' && line[i + 1] === '/') return line.slice(0, i);
    }
    return line;
  }).join('\n');
}

/** The text of the braces that open at the first `{` at or after `from` in `text`, up to their match. */
function braced(text, from) {
  const open = text.indexOf('{', from);
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(open, i + 1);
  }
  throw new Error('unbalanced braces');
}

describe('the db spec runner sets the write request strict mode', () => {
  it('(1) the environment of every -db unit holds the strict variable at 1', () => {
    const source = withoutComments(fs.readFileSync(RUNNER, 'utf8'));
    const starts = [...source.matchAll(/\benvOf\s*:/g)].map(m => m.index);
    assert.ok(starts.length > 0, `${RUNNER} has no envOf for its units`);
    for (const at of starts) {
      const env = braced(source, at);
      assert.match(env, new RegExp(`${STRICT}\\s*:\\s*'1'`), `a -db unit's environment (${env.replace(/\s+/g, ' ').slice(0, 160)}) does not set ${STRICT}=1: its specs run with writes outside a request unseen`);
    }
  });
});
