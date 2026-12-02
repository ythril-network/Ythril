/**
 * What the sync guide says about the backfill, the tombstone door and the suppression mark is what the code does (Q-273, findings 1, 2, 7).
 *
 * ## What it prevents
 *
 * The 5.6.2 audit found three sentences a reader acted on and the code did not bear out:
 *
 *  1. **"Run `POST /api/spaces/:id/reembed` once per synced space after upgrading."** One call queues at most `REEMBED_DEFAULT_LIMIT` records
 *     (a space with more says `truncated: true`), reads the records in `_id` order, and a second call made before the worker has drained
 *     what the first queued finds the same first records again (they still have no vector), so it never reaches the rest. An operator who
 *     ran it once per space was left with the rest of the space unembedded; one who ran it twice at once re-queued the same page.
 *  2. **The tombstone door's refusal of a seq the counter cannot carry** was one clause long. The rule (`seqRefusal`, `sync/arrivals.ts`) is
 *     a non-negative integer below the protocol ceiling: a negative or fractional seq is refused as much as one near the ceiling.
 *  3. **"`suppressEmbeddings` replicates on all four types"** when the mark is declared on five of the six `Incoming*` schemas.
 *
 * ## The rules, each against the code
 *
 *  - A paragraph of the docs that names the backfill (`/reembed`, `space_reembed`) may not say "once per" unless it also names
 *    `truncated`, the field the code answers with when one call was not enough (`ReembedResult.truncated`).
 *  - The tombstone door's section in the sync API page carries the two phrases of `seqRefusal`'s messages, read from the code.
 *  - A sentence about the suppression mark's replication states no number of types that differs from the number of `Incoming*` schemas
 *    declaring `suppressEmbeddings` (counted in `sync/incoming-schemas.ts`); the number itself is better left out, and is.
 *
 * Finding 4 (the counter sentence omits refused documents) and finding 9 are prose about arithmetic and about a wait that no machine can read
 * back without restating them; they are held by the integration tests of the push answer, not here.
 *
 * Run: node --test testing/standalone/a-doc-says-what-the-backfill-and-the-tombstone-door-do.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTrackedSources, REPO_ROOT } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

const read = (rel) => readFileSync(join(REPO_ROOT, rel), 'utf8');
const pages = readTrackedSources('docs', { ext: ['.md'], floor: 30 });
const SYNC_API = 'docs/integration-guide/09-sync-api.md';
const NUMBER_WORDS = new Map([['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5], ['six', 6], ['seven', 7], ['eight', 8], ['nine', 9], ['ten', 10]]);

/** Paragraphs of a page: text between blank lines, with its first line. */
function paragraphs(text) {
  const out = [];
  let line = 1;
  for (const block of text.split(/\r?\n\s*\r?\n/)) {
    out.push({ line, text: block });
    line += block.split(/\r?\n/).length + 1;
  }
  return out;
}

describe('a doc that sends the operator to the backfill says it may take more than one call', () => {
  const code = stripComments(read('server/src/brain/reembed.ts'));

  it('the backfill is still bounded per call and still says so in its answer', () => {
    assert.match(code, /export const REEMBED_DEFAULT_LIMIT = [\d_]+;/, 'the per-call limit is gone: the rule below has nothing to stand on');
    assert.match(code, /\btruncated: boolean;/, 'the answer no longer carries `truncated`');
  });

  it('no paragraph names the backfill and says "once per" without `truncated`', () => {
    const named = pages.flatMap(p => paragraphs(p.text).filter(q => /\/reembed\b|space_reembed/.test(q.text)).map(q => ({ file: p.file, ...q })));
    assert.ok(named.length >= 5, `only ${named.length} paragraph(s) name the backfill; the scan broke`);
    const offenders = named.filter(q => /\bonce per\b/i.test(q.text) && !/`truncated`/.test(q.text)).map(q => `${q.file}:${q.line}`);
    assert.deepEqual(offenders, [], 'one call queues a bounded number of records: say "until `truncated` is false", and that a call made before the worker has drained the last one reaches the same first records');
  });

  it('the check fails on the sentence it was written from', () => {
    const planted = 'queues every record of a space that has none; run it once per synced space after upgrading. `POST /api/spaces/:id/reembed`';
    assert.ok(/\/reembed\b/.test(planted) && /\bonce per\b/i.test(planted) && !/`truncated`/.test(planted));
  });
});

describe('the tombstone door section says which seq it refuses, as the code does', () => {
  const arrivals = read('server/src/sync/arrivals.ts');
  // The two clauses of `seqRefusal`'s messages: "is not a <kind>" and "too close to the <where>".
  const kind = /is not a ([a-z-]+ integer)/.exec(arrivals)?.[1];
  const where = /too close to the ([a-z ]+?) and was refused/.exec(arrivals)?.[1];

  it('reads the two clauses from the code', () => {
    assert.equal(kind, 'non-negative integer');
    assert.equal(where, 'protocol ceiling');
  });

  it('names both in the section that describes POST /api/sync/tombstones', () => {
    const text = pages.find(p => p.file === SYNC_API).text.replace(/\r\n/g, '\n');
    const start = text.indexOf('- `POST /api/sync/tombstones` accepts');
    assert.ok(start > 0, 'the tombstone door bullet moved: find it again');
    const end = text.indexOf('\n\n', start);
    const section = text.slice(start, end > 0 ? end : undefined).replace(/\s+/g, ' ');
    assert.ok(section.includes(kind), `the section does not say a seq must be a ${kind}: a negative or fractional seq is refused alone, as is one too close to the ceiling`);
    assert.ok(section.includes(where), `the section does not say a seq too close to the ${where} is refused`);
  });
});

describe('the sync guide states no number of record kinds that carry the suppression mark except the code\'s', () => {
  const schemas = stripComments(read('server/src/sync/incoming-schemas.ts'));
  const declared = [...schemas.matchAll(/suppressEmbeddings: z\.boolean\(\)\.optional\(\)/g)].length;

  it('counts the schemas that declare it', () => {
    assert.equal(declared, 5, 'the families carrying the mark changed: read incoming-schemas.ts and the sentence in 09-sync-api.md again');
  });

  it('every number the replication sentence gives equals that count', () => {
    const text = pages.find(p => p.file === SYNC_API).text.replace(/\s+/g, ' ');
    const sentences = [...text.matchAll(/`suppressEmbeddings` replicates[^.]*\./g)].map(m => m[0]);
    assert.ok(sentences.length >= 1, 'the sentence that says the mark replicates is gone or reworded');
    const said = sentences.flatMap(s => [...s.matchAll(/\b(one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b/gi)].map(m => NUMBER_WORDS.get(m[1].toLowerCase()) ?? Number(m[1])));
    assert.deepEqual(said.filter(n => n !== declared), [], `a number of kinds is stated that is not ${declared}: name the kinds, or none`);
  });
});
