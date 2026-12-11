/**
 * A write guard is judged only on a row that carries every field the guard is a function of, and no reader projects that list by hand
 * (Q-879 review R1: the check that would have caught the live guard stripped by the repair).
 *
 * ## What it prevents
 *
 * `guardFieldNamesItsEdge(field, row)` asks whether the guard a row holds is the key of THAT row. Its answer is only as good as the row it is
 * handed: a holder read without a field the guard keys on derives another key and is judged a phantom (or a live rival). `WRITE_GUARDS[field]
 * .subjectFields` says what each guard keys on, and Q-879 added the period's start and end to it; the three readers that judge a holder
 * (the heal's holder read, the guard-index thinning and the clear's swap) each kept a hand list of the pre-period fields, so a field added to the table
 * reached none of them and the heal stripped a live symmetric guard (R1).
 *
 * ## What holds
 *
 * - `GUARDED_ROW_PROJECTION` (`brain/guard-names-its-edge.ts`), the ONE projection of a row a guard is judged on, names `_id`, every guard field and
 *   every field of every row's `subjectFields`, the table read by code (a field added to a row is in it with no edit here).
 * - Every server source that calls `guardFieldNamesItsEdge` (found by reading the tracked sources, never a list kept here) reads its rows through
 *   that projection, and spells no projection of its own for them.
 *
 * ## Seen red
 *
 * At 9de4d907e `guard-names-its-edge` exports no `GUARDED_ROW_PROJECTION`, and `heal-stale-marker.ts` and `edge-guard-index.ts` each project the
 * pre-period fields by hand.
 *
 * Run: node --test testing/standalone/a-guard-is-judged-on-a-row-carrying-every-field-it-keys.test.js   (after the schema and server builds)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, trackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

const TABLE = 'server/src/brain/guard-names-its-edge.ts';
const SHARED = 'GUARDED_ROW_PROJECTION';

let table;
before(async () => { table = await import('../../server/dist/brain/guard-names-its-edge.js'); });

describe('a guard is judged on a row that carries what it keys on', () => {
  it('the shared projection names _id, every guard field and every subject field of every row of the table', () => {
    const projection = table[SHARED];
    assert.ok(projection && typeof projection === 'object', `guard-names-its-edge exports no ${SHARED}: each reader would project the fields by hand`);
    const wanted = new Set(['_id', ...table.GUARD_FIELDS, ...Object.values(table.WRITE_GUARDS).flatMap(g => g.subjectFields)]);
    const missing = [...wanted].filter(f => projection[f] !== 1);
    assert.deepEqual(missing, [], `the projection a guard is judged on lacks ${missing}: a holder read without it is judged against another key`);
    assert.ok(wanted.has('validFrom') && wanted.has('validUntil'), 'the table no longer names the period: re-anchor this case on the fields the guards key on');
  });

  it('every source that judges a guard reads its rows through the shared projection', () => {
    const judges = [];
    for (const file of trackedSources(SERVER_CODE_ROOTS, { untracked: true })) {
      if (!/\.ts$/.test(file) || file === TABLE) continue;
      const src = stripComments(readFileSync(join(REPO_ROOT, file), 'utf8'));
      if (/\bguardFieldNamesItsEdge\s*\(/.test(src)) judges.push({ file, src });
    }
    assert.ok(judges.length >= 2, `found ${judges.length} source(s) calling guardFieldNamesItsEdge: the derivation lost them`);
    const own = judges.filter(j => !new RegExp(`\\b${SHARED}\\b`).test(j.src)).map(j => j.file);
    assert.deepEqual(own, [], `these judge a guard on a row they project themselves: use ${SHARED} (brain/guard-names-its-edge.ts)`);
  });
});
