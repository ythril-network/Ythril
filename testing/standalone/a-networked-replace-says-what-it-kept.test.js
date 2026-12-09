/**
 * A schema replace on a networked space says it was applied as a merge, and names every type it kept (`Q-61`).
 *
 * Owner, 2026-09-26: *"deleting in a network can be problematic (customization, reuse, other networks, ...) - i
 * think updates should be non-destructive"*. So a network round is applied as a merge on every member, the proposer
 * included, and a replace removes nothing. What was wrong was the answer: `PUT /api/spaces/:id/schema` said 200 and
 * the type stayed, on dev and on every subscriber, with nothing to say why. Found removing `Profile` from y-flows.
 *
 * The decision is pure (`typesAReplaceWouldDrop`, `networkMergeNotice`, `metaChangeNote` in
 * `server/src/spaces/meta-update.ts`), so it is tested here; the source gates below hold every door to it.
 *
 * Run: node --test testing/standalone/a-networked-replace-says-what-it-kept.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripComments } from './_strip-comments.mjs';

let M, N;
before(async () => {
  M = await import('../../server/dist/spaces/meta-update.js');
  N = await import('../../server/dist/sync/change-notes.js');
});

const base = { typeSchemas: { entity: { Profile: {}, Project: {} }, chrono: { Work: {} } } };

describe('which types a replace leaves out', () => {
  it('names every type of the base the replacement omits, per kind', () => {
    const incoming = { typeSchemas: { entity: { Project: {} } } };
    assert.deepEqual(M.typesAReplaceWouldDrop(base, incoming, 'replace'), ['chrono:Work', 'entity:Profile']);
  });
  it('a merge drops nothing, and neither does a replace that sends no typeSchemas', () => {
    assert.deepEqual(M.typesAReplaceWouldDrop(base, { typeSchemas: {} }, 'merge'), []);
    assert.deepEqual(M.typesAReplaceWouldDrop(base, { purpose: 'x' }, 'replace'), []);
  });
});

describe('which types an edit changes', () => {
  it('only the types whose definition differs — a replace re-sends every type and most are unchanged', () => {
    const incoming = { typeSchemas: { entity: { Profile: {}, Project: { namingPattern: 'x' } }, chrono: { Work: {} } } };
    assert.deepEqual(M.typesAnEditChanges(base, incoming), ['entity:Project']);
  });
});

describe('what both doors add to the answer', () => {
  it('a networked outcome with kept types carries the flag, the list and one sentence', () => {
    const n = M.networkMergeNotice({ outcome: 'applied', space: {}, keptTypes: ['entity:Profile'] });
    assert.equal(n.appliedAsMerge, true);
    assert.deepEqual(n.keptTypes, ['entity:Profile']);
    assert.match(n.mergeNote, /entity:Profile was left out/);
    assert.match(n.mergeNote, /Where this instance has members below it/, 'never promises a note a club member will not get');
  });
  it('nothing kept, nothing added', () => {
    assert.deepEqual(M.networkMergeNotice({ outcome: 'applied', space: {} }), {});
    assert.deepEqual(M.networkMergeNotice({ outcome: 'not_found' }), {});
  });
});

describe('the change note a network update sends down', () => {
  it('says who changed what, and that the left-out types are kept', () => {
    const text = N.metaChangeNote('ythril-dev', 'ythril dev net', 'y-flows', { fields: ['typeSchemas', 'usageNotes'], changedTypes: ['entity:Project'], keptTypes: ['entity:Profile'] });
    assert.match(text, /ythril-dev updated the schema of 'y-flows' in 'ythril dev net'/);
    assert.match(text, /Types added or changed: entity:Project/);
    assert.match(text, /Also changed: usageNotes/);
    assert.match(text, /KEPT on every member.*entity:Profile/);
  });
});

describe('the same note, written for a voter before the round has passed', () => {
  const change = { fields: ['typeSchemas', 'usageNotes'], changedTypes: ['entity:Project'], keptTypes: ['entity:Profile'] };
  const done = () => N.metaChangeNote('ythril-dev', 'ythril dev net', 'y-flows', change).split('\n');
  const proposed = () => N.metaChangeNote('ythril-dev', 'ythril dev net', 'y-flows', change, { tense: 'proposed' }).split('\n');

  it('rewrites EVERY line, not only the first (a voter reads a proposal, never "updated")', () => {
    const was = done();
    const now = proposed();
    assert.equal(now.length, was.length, 'a line of the note is gone or added');
    now.forEach((line, i) => assert.notEqual(line, was[i], `line ${i + 1} is still the past-tense sentence: ${line}`));
    assert.match(now[0], /propos/i, 'the first line does not say it is a proposal');
    assert.ok(!now.join('\n').includes('updated the schema'), 'a proposal says the schema was updated');
  });

  it('still says who, which space, which network, and every type and field the proposal touches', () => {
    const text = proposed().join('\n');
    for (const part of ['ythril-dev', "'y-flows'", "'ythril dev net'", 'entity:Project', 'usageNotes', 'entity:Profile']) assert.ok(text.includes(part), `the proposal note dropped ${part}`);
    assert.ok(!text.includes('typeSchemas'), 'typeSchemas is the types line, not a field');
  });

  it('the default tense is unchanged (the note a passed round sends down)', () => {
    assert.match(done()[0], /^ythril-dev updated the schema of 'y-flows' in 'ythril dev net'\.$/);
  });

  it('a malformed peer round cannot throw the whole list: a non-list input is left out, in either tense', () => {
    const odd = [
      { fields: 'usageNotes', changedTypes: 'entity:Project', keptTypes: { 0: 'x' } },
      { fields: 7, changedTypes: null, keptTypes: 'abc' },
      { fields: [3, null, 'usageNotes'], changedTypes: [{}], keptTypes: [] },
    ];
    for (const c of odd) {
      for (const tense of [undefined, 'proposed']) {
        let text;
        assert.doesNotThrow(() => { text = N.metaChangeNote('p', 'n', 's', c, tense ? { tense } : undefined); }, `threw for ${JSON.stringify(c)} (${tense ?? 'default'})`);
        assert.equal(typeof text, 'string');
        assert.ok(text.split('\n').length >= 1);
      }
    }
    const bare = N.metaChangeNote('p', 'n', 's', { fields: 'x', changedTypes: 'y', keptTypes: 3 });
    assert.equal(bare.split('\n').length, 1, 'a malformed list was printed as if it were one');
  });
});

describe('every door reports it', () => {
  const read = f => stripComments(readFileSync(f, 'utf8'));
  it('PATCH /api/spaces/:id and every schema route through voteOnSchemaEditIfNetworked', () => {
    // The notice is `networkWriteNotice` since R5-1 (the merge note plus `layers` and the member warnings, one spread for every door): it
    // takes the caller, because a member's label is the networks area's to read.
    // PATCH and the tools take it from the settings write act (Q-754): built once there, spread in both of PATCH's answers.
    assert.equal((read('server/src/spaces/space-meta-write-act.ts').match(/\.\.\.networkWriteNotice\(outcome, caller\.record\)/g) ?? []).length, 1, 'the one notice of the settings write act');
    assert.equal((read('server/src/api/spaces.ts').match(/\.\.\.notice \}\)/g) ?? []).length, 2, 'the 202 and the 200 of PATCH');
    assert.equal((read('server/src/spaces/meta-update.ts').match(/\.\.\.networkWriteNotice\(result, /g) ?? []).length, 2, 'the 202 and the 200 of the schema routes');
  });
  it('MCP schema_update, in the text and the structured half', () => {
    const src = read('server/src/mcp/tools/spaces.ts');
    assert.match(src, /const \{ outcome: result, notice \} = answer;/, 'the one notice both outcomes are answered with, the settings write act\'s');
    assert.equal((src.match(/\.\.\.notice\b/g) ?? []).length, 2, 'the structured half of the 202 and the 200');
    assert.equal((src.match(/noticeText\(notice\)/g) ?? []).length, 2, 'the text of the 202 and the 200');
  });
  it('the note is queued where a round PASSES on the proposer, so a round that passes later sends one too', () => {
    const gov = read('server/src/sync/governance.ts');
    assert.match(gov, /if \(round\.proposedHere\) \{\s*startInBackground\('network-note', plan\.localSpace, \(\) => queueGeneratedNote\(net\.id, metaChangeNote\(/);
    assert.doesNotMatch(read('server/src/spaces/meta-update.ts'), /queueGeneratedNote\(/, 'a second queueing site would send the note twice');
  });
  it('the Verify marker the ticket names is present', () => {
    assert.match(read('server/src/spaces/meta-update.ts'), /appliedAsMerge/);
  });
});
