/**
 * `saveFact`'s description agrees with `saveFact`'s code about whether an `id` updates anything.
 *
 * ## The defect
 *
 * The tool description said, in its second paragraph:
 *
 * > "Always an INSERT. **There is no id to update** and nothing deduplicates …"
 *
 * The schema sitting directly beside it declared `id: uuidSchema('UUID v4 of an EXISTING record to
 * update…')`, and `brain/fact.ts` has the branch to match — a supplied id that already names a record
 * CONVERGES, unioning tags and shallow-merging properties exactly as `upsertEntity` does. That branch is the
 * retry-safety contract: it is what makes a repeated call after a timeout safe.
 *
 * So one tool told a caller two opposite things about the same parameter, and the wrong half was the prose —
 * which is what a client shows first. A caller who believed it would retry a timed-out write by issuing a
 * fresh insert, and get two records where the feature exists to give them one.
 *
 * Found while rewriting the thin parameter descriptions, not by looking for it. Same shape as the chrono
 * `status` paragraph in the release before: a sentence that was authoritative, prominent, and false.
 *
 * ## Why this asserts against the code
 *
 * A gate that pins the corrected sentence is a spelling check — it goes green the moment somebody rephrases
 * the same wrong claim. The branch is read from `brain/fact.ts`, and the description is held to it.
 *
 * Run: node --test testing/standalone/save-fact-describes-its-idempotent-path.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripComments } from './_strip-comments.mjs';
import { blockAfter, bodyOf } from './_structural-window.mjs';

let ALL_TOOLS;
before(async () => {
  ({ ALL_TOOLS } = await import('../../server/dist/mcp/tools/index.js'));
});

const STUB = {
  requiredSpace: { type: 'string', description: 'Space ID to operate on.' },
  optionalSpace: { type: 'string', description: 'Optional space ID.' },
};
const saveFact = () => ALL_TOOLS.find(t => t.name === 'save_fact');

describe('the code really does converge on a supplied id', () => {
  /*
   * Q-99 part 3: `saveFact` is a DOOR now — it hands its input to `planFact` through `planAndCommitOne` — and the
   * branch the description is held to lives in the planner. So the gate reads both: that the door plans through
   * `planFact`, and that `planFact` has the converging branch. Reading only the planner would hold the
   * description to code `save_fact` might no longer reach.
   */
  const read = (p) => stripComments(readFileSync(p, 'utf8'));

  it('there is an existing-record branch, and it merges rather than replacing', () => {
    const door = bodyOf(read('server/src/brain/fact.ts'), 'saveFact', 'the saveFact door');
    assert.match(door, /planAndCommitOne\([^;]*planFact\(/, 'saveFact no longer plans through planFact — re-anchor to where it writes');
    const s = bodyOf(read('server/src/brain/write-plan/plan-fact.ts'), 'planFact', 'the fact planner');
    const at = s.indexOf('if (existing)');
    assert.ok(at > 0, 'the idempotent branch was not found — the scanner is wrong, not the code');
    // Bounded by the branch's own closing brace, not by a character count.
    const branch = blockAfter(s, at, 'the idempotent branch');
    // The merge is decided once, before the branch, as what the converge STATES (`foldRemovals` applies the removals to it); the branch writes it.
    const stated = s.slice(s.indexOf('foldRemovals('), at);
    assert.match(stated, /mergeTags\(existing\.tags, tags\)/, 'tags are unioned');
    assert.match(stated, /mergeProperties\(existing\.properties, properties, factType\)/, 'properties are shallow-merged');
    assert.match(branch, /\.\.\.folded\.data/, 'and the branch stores what that merge left, not a replacement of it');
  });

  it('and `saveFact` accepts an id at all', () => {
    const schema = saveFact().inputSchema(STUB);
    assert.ok(schema.properties.id, 'the parameter the description denied the existence of');
    assert.ok(!schema.required.includes('id'), 'but it is optional — without one every call inserts');
  });
});

describe('the description agrees with it', () => {
  it('does NOT claim there is no id to update', () => {
    // The exact sentence that was there, refused case-insensitively — the paragraph it lived in was
    // capitalised, and a case-sensitive pattern let a restored copy through on the chrono gate.
    const text = saveFact().description ?? '';
    assert.doesNotMatch(text, /there is no id to update/i,
      'the `id` parameter is right beside this sentence, and the branch it denies is the retry contract');
    assert.doesNotMatch(text, /^always an insert/im,
      'unqualified, that reads as covering the id case too — say "without `id`"');
  });

  it('says what an id DOES, and that convergence merges', () => {
    const text = saveFact().description ?? '';
    assert.match(text, /converge/i, 'a caller retrying a timed-out write needs to know it is safe');
    assert.match(text, /merge[sd]?/i, 'and that a partial payload will not erase the rest');
  });

  it('and still says the no-id case inserts and does not deduplicate', () => {
    // The half that was TRUE must survive the correction. Storing the same fact twice really does store it
    // twice, and that was worth warning about.
    const text = saveFact().description ?? '';
    assert.match(text, /insert/i);
    assert.match(text, /deduplicat/i);
  });

  it('the pattern really matches the sentence it exists to refuse', () => {
    // Mutation-proof for the regex itself: a gate that misses its own subject reports clean, which is worse
    // than no gate because the wrong sentence then looks reviewed.
    const ORIGINAL = 'Always an INSERT. There is no id to update and nothing deduplicates: remembering the '
      + 'same fact twice stores it twice.';
    assert.match(ORIGINAL, /there is no id to update/i);
    assert.match(ORIGINAL, /^always an insert/im);
    const CORRECTED = 'WITHOUT `id` IT IS ALWAYS AN INSERT, and nothing deduplicates by content. WITH an '
      + '`id` that already names a record it CONVERGES instead of duplicating.';
    assert.doesNotMatch(CORRECTED, /there is no id to update/i);
    assert.doesNotMatch(CORRECTED, /^always an insert/im);
  });
});
