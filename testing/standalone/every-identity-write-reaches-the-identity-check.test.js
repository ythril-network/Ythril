/**
 * Every door that judges an identity edge reaches the identity check (bundle-276 final review S3; design.md 3.3).
 *
 * ## What it prevents
 *
 * With RDF on, `sameAs` and `differentFrom` are checked against each other and against the types (Q-774) at four places, none of which a
 * caller can see from outside: the read set's want (`edgeWant` asks the walk to load the ends), the write's judgement (`resolveEdgeEndsForWrite`
 * asks the loaded set), the dry run's page (`resolveEdgeEndsOfPage`) and the merge. A planner change that drops the call at one of them
 * leaves every door that reaches it storing a contradiction with no refusal and no warning, and no existing test names the door that went quiet.
 *
 * ## The rule
 *
 * Over the call graph of the server's sources (`_call-graph.mjs`, `path:name` units): `edgeWant` and `resolveEdgeEndsOfPage` reach
 * `identityWantIn`, the dry run's page judgement reaches `identityOfPage`, and the merge reaches `identityOfMerge`. The one hop the graph
 * cannot see, a method on the read set (`view.identityOf`, which calls `identityOfAsked`), is read from the two bodies. The mutation is run in
 * memory over the real sources: the call removed from the planner is found.
 *
 * Run: node --test testing/standalone/every-identity-write-reaches-the-identity-check.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { moduleIndex, indexSources, reachableFrom } from './_call-graph.mjs';

const PLAN = 'server/src/brain/write-plan/plan-edge.ts';
const IDENTITY = 'server/src/brain/write-plan/identity-checks.ts';
const READ_SET = 'server/src/brain/write-plan/read-set.ts';

/** `[from, what it must reach]`: each a `path:name` unit. */
const MUST_REACH = [
  [`${PLAN}:edgeWant`, `${IDENTITY}:identityWantIn`],
  [`${PLAN}:resolveEdgeEndsOfPage`, `${IDENTITY}:identityWantIn`],
  ['server/src/spaces/validate-stored-edges.ts:judgeEdgeGroup', `${IDENTITY}:identityOfPage`],
  ['server/src/brain/merge.ts:mergeEntities', `${IDENTITY}:identityOfMerge`],
];
/** `[file, call]`: the hop through a method of the read set, which the graph does not follow. */
const MUST_NAME = [[PLAN, /\bview\.identityOf\(/], [READ_SET, /\bidentityOfAsked\(this\.identityHeld/]];

/** The pairs of `MUST_REACH` that `index` does not hold: `from does not reach to`. */
function unreached(index) {
  const named = MUST_NAME.filter(([file, call]) => !call.test(index.sources.get(file) ?? '')).map(([file, call]) => `${file} does not call ${call}`);
  return [...MUST_REACH.filter(([from, to]) => !index.bodies.has(from) || !reachableFrom(index, [from]).has(to)).map(([from, to]) => `${from} does not reach ${to}`), ...named];
}

describe('every door that judges an identity edge reaches the identity check', () => {
  const index = moduleIndex(SERVER_CODE_ROOTS);

  it('the planner, the read set, the dry run and the merge each reach the check', () => {
    assert.deepEqual(unreached(index), [], 'an edge door that no longer reaches the identity check stores a contradiction unnoticed');
  });

  it('the units the rule names exist (floor): a rename re-anchors the rule, it never empties it', () => {
    for (const [from, to] of MUST_REACH) {
      assert.ok(index.bodies.has(from), `${from} is not a function of the index`);
      assert.ok(index.bodies.has(to), `${to} is not a function of the index`);
    }
    for (const [file] of MUST_NAME) assert.ok(index.sources.has(file), `${file} is not a source of the index`);
  });

  it('red for a planner that stops asking: the call removed from edgeWant (in memory, no source edited)', () => {
    const sources = new Map(readTrackedSources(SERVER_CODE_ROOTS).map(f => [f.file, f.text]));
    const text = sources.get(PLAN);
    const call = /\.\.\.identityWantIn\(meta, label, from, to\),?/;
    assert.ok(call.test(text), 'the call the mutation removes is not where this gate looks for it');
    sources.set(PLAN, text.replace(call, ''));
    const mutated = indexSources(sources, { functionFloor: 500, label: 'the sources with the identity want removed' });
    assert.deepEqual(unreached(mutated), [`${PLAN}:edgeWant does not reach ${IDENTITY}:identityWantIn`]);
  });
});
