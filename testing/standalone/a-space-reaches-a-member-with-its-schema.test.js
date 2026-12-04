/**
 * A space added to a network reaches its members with its schema and posture, and a proposer sees its own change
 * (`Q-60`).
 *
 * Found 2026-09-26: y-tickets and its siblings, created on dev with their schema and then added to a network, were
 * adopted on home EMPTY (no types, no validation mode) until an unrelated schema change opened a round. Three causes:
 *
 *   1. a schema-library `$ref` left the sender as-is, and a member without that entry refused the WHOLE schema
 *      (the meta pull) or stored a reference to nothing (a passed round);
 *   2. a voted network (club, closed, democratic) has no meta pull, and a `space_addition` round carried no schema;
 *   3. the proposer of a club round wrote its change into its own definitions while every other member wrote it
 *      into the network's layer — and the layer outranks own definitions, so the proposer went on seeing the old
 *      value. Seen on ythril-home's `y-flows-feedback` usage notes.
 *
 * Source gates: each fix lives at the one door its data leaves or arrives by, and these hold the doors to it.
 *
 * Run: node --test testing/standalone/a-space-reaches-a-member-with-its-schema.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripComments } from './_strip-comments.mjs';

const read = f => stripComments(readFileSync(f, 'utf8'));
const body = (src, head) => {
  const at = src.indexOf(head);
  assert.ok(at > -1, `${head} is gone — re-anchor this gate`);
  return src.slice(at, src.indexOf('\nexport ', at + head.length));
};

describe('a library reference travels resolved', () => {
  it('both doors a meta leaves by inline the references this instance can resolve', () => {
    assert.match(read('server/src/api/sync/meta.ts'), /inlineResolvableRefs\(replicatedMetaOf\(/);
    assert.match(body(read('server/src/networks/round-local-state.ts'), 'export function roundForPeer'), /inlineResolvableRefs\(copy\.pendingMeta[,)]/);
  });
  it('an arriving layer leaves out only the types it cannot resolve, not the whole schema', () => {
    // acceptNetworkLayer answers takeNetworkLayer's `changed`; the one read-and-store of a layer is takeNetworkLayer.
    const accept = body(read('server/src/sync/space-meta-pull.ts'), 'export function takeNetworkLayer');
    assert.match(accept, /withoutBrokenLibraryRefs\(/);
    assert.doesNotMatch(accept, /refused whole: it references/, 'the whole-schema refusal for a missing entry is back');
  });
});

describe('a voted network carries the schema on the round', () => {
  it('adding a space puts its schema on the space_addition round', () => {
    const add = body(read('server/src/networks/network-acts.ts'), 'export async function addNetworkSpaceAct');
    assert.match(add, /layerOnAdd/);
    assert.match(add, /pendingMeta: layerOnAdd/);
  });
  it('a member that adds the space from a passed round keeps that schema as the layer, through the one accept', () => {
    const apply = body(read('server/src/networks/network-spaces.ts'), 'export function applySpaceAdditionRound');
    assert.match(apply, /acceptNetworkLayer\(net\.id, entry\.localId, round\.pendingMeta/);
  });
});

describe('a space that waits as pending keeps the schema its round carried', () => {
  it('the round path holds the schema on the pending entry, and an accept applies it', () => {
    assert.match(body(read('server/src/networks/network-spaces.ts'), 'export function applySpaceAdditionRound'), /meta: round\.pendingMeta/);
    const accept = body(read('server/src/networks/network-acts.ts'), 'export async function resolvePendingSpaceAct');
    assert.match(accept, /acceptNetworkLayer\(netAfter\.id, localId, entry\.meta/);
  });
});

describe('the proposer sees its own passed change', () => {
  it('a proposer holding a layer for the network updates it too', () => {
    // Since Q-216 the passed round is PLANNED (every store it writes is parsed first, so it is applied whole or not at all) and then
    // written: the plan names the layer for a proposer that holds one, and the application writes the own definitions and that layer.
    const gov = read('server/src/sync/governance.ts');
    const plan = gov.indexOf('export function planPassedMetaChange');
    assert.ok(plan > -1, 'the passed-round plan is gone — re-anchor this gate');
    const planned = gov.slice(plan, gov.indexOf('\nexport ', plan + 1));
    assert.match(planned, /const ownEdit = round\.proposedHere === true && round\.proposesLayer !== true;/, 'the proposer branch is gone — re-anchor this gate');
    assert.match(planned, /const layer = !ownEdit \|\| layerBase \? parseMetaRound\(layerBase \?\? \{\}, proposal\) : undefined;/,
      'a proposer holding a layer for the network no longer plans an update of it');
    const at = gov.indexOf('apply(net: NetworkConfig, round: VoteRound): void {');
    assert.ok(at > -1, 'the application of a passed round is gone — re-anchor this gate');
    const branch = gov.slice(at, gov.indexOf('\n  },', at));
    // The network's own edit, not a door's: `applyDecidedOwnMetaEdit` writes the same own definitions past the import's schema gate (second review F3).
    assert.match(branch, /applyDecidedOwnMetaEdit\(plan\.localSpace, \(\) => plan\.own!\)/);
    // What the layer leaves unread (its unknown keys and its contradictions, beside what an earlier pull left) is a REQUIRED argument: a store without it erases
    // the layer's list (fix round 3, H1, H4). The pattern has no optional group, and a call with the argument dropped is not matched by it.
    const stores = /storeNetworkLayer\(net\.id, plan\.localSpace, plan\.layer, plan\.layerUnread\)/;
    assert.match(branch, stores);
    assert.ok(!stores.test(branch.replace(', plan.layerUnread)', ')')), 'the pin accepts a store of the layer without its unread names');
  });
});
