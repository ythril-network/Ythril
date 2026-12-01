/**
 * A source file that asks a write classifier for its verdict also asks whether the write is blocked (Q-995, bundle-389 review suspicion:
 * "the door gate checks that a door reaches `applyValidation`, not that it refuses on `.blocked`").
 *
 * ## What it prevents
 *
 * `every-properties-writer-validates-companions.test.js` proves every door reaches the verdict. A door that classifies the record and never
 * reads `.blocked` (or hands the check to `assertUpdateAllowed` / throws it) stores what the verdict refuses, in every mode, and every
 * door test of the family would have to be run to see it. Here the shape is found where it is written: a file that calls
 * `classify{Entity,Fact,Edge,Chrono}UpsertAgainst`, `classifyMergedEntity` or `classifyUpdateViolations` must read `.blocked` or call
 * `assertUpdateAllowed`, or sit in `every-classifier-verdict-is-asked-whether-it-blocks.allow.json` with its reason and a review date (the conversion
 * run judges by "no violation at all", a stricter question than `blocked`). The home file and the arrival recorder (which records, never refuses) are
 * not callers of the question. Comments are stripped first, so the sentence that explains a gate is not read as the gate.
 *
 * Seen red in memory: a synthetic file that calls a classifier and never asks is found; the same file asking `.blocked`, or calling
 * `assertUpdateAllowed`, is not.
 *
 * Run: node --test testing/standalone/every-classifier-verdict-is-asked-whether-it-blocks.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { trackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const HOME = 'server/src/brain/write-validation.ts';
const ARRIVAL = 'server/src/sync/arrival-recording.ts';
const ALLOW = JSON.parse(readFileSync(new URL('./every-classifier-verdict-is-asked-whether-it-blocks.allow.json', import.meta.url), 'utf8')).entries;

const CALLS = /\b(?:classify(?:Entity|Fact|Edge|Chrono)UpsertAgainst|classifyMergedEntity|classifyUpdateViolations)\s*\(/;
const ASKS = /\.blocked\b|\bassertUpdateAllowed\s*\(/;

/** Whether this source calls a classifier and never asks whether the write is blocked. */
const asksNothing = (text) => { const src = stripComments(text); return CALLS.test(src) && !ASKS.test(src); };

const files = trackedSources(SERVER_CODE_ROOTS, { floor: 500, specs: false });

describe('a file that classifies a write reads whether it is blocked', () => {
  it('on the real tree, but for the allowlist, the home and the arrival recorder', () => {
    const allowed = new Set(ALLOW.map(e => e.file));
    const found = files.filter(f => f !== HOME && f !== ARRIVAL && !allowed.has(f)).filter(f => asksNothing(readFileSync(resolve(ROOT, f), 'utf8')));
    assert.deepEqual(found, [], 'read `.blocked` (or call assertUpdateAllowed) on the verdict, as every door does');
  });

  it('every allowlist entry has a reason, a review date not past, and still classifies without asking (stale otherwise)', () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const e of ALLOW) {
      assert.ok(typeof e.reason === 'string' && e.reason.length > 20, `${e.file}: no reason`);
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(e.reviewBy ?? '') && e.reviewBy >= today, `${e.file}: past its review date`);
      assert.ok(asksNothing(readFileSync(resolve(ROOT, e.file), 'utf8')), `${e.file}: asks whether the verdict blocks, or classifies nothing; remove the entry`);
    }
  });

  it('finds a planted classifier call that never asks, and not one that asks or hands the check on', () => {
    assert.equal(asksNothing("const check = classifyFactUpsertAgainst(meta, existing, after);\nawait store(after);"), true);
    assert.equal(asksNothing("const check = classifyMergedEntity(m, s, p, b, a);\nreturn check;"), true);
    assert.equal(asksNothing("const check = classifyEntityUpsertAgainst(m, e, a);\nif (check.blocked) throw new SchemaViolationError(check);"), false);
    assert.equal(asksNothing("const c = classifyEdgeUpsertAgainst(m, e, a, ends);\nassertUpdateAllowed(c);"), false);
    assert.equal(asksNothing("// classifyFactUpsertAgainst(meta, e, a) is asked by the door\nawait store();"), false);
  });
});
