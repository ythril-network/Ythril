/**
 * Two members that meet the same pair of divergent copies, one of them through a member that strips `sourceAddresses`, keep the same parent (Q-967,
 * the second review's finding F1).
 *
 * ## The defect it prevents
 *
 * R splits at seq 5; A writes X with `sourceAddresses [P]`, B writes Y with `[Q]`. A member on the release before the field (C) strips the key and
 * relays X to D without it. A holds X+[P] and meets Y+[Q]: neither lacks the key, so the tie is the full hashes. D holds Y+[Q] and meets X (stripped):
 * a copy lacks the key, so the tie was the hashes WITHOUT it. Two orders over two projections of one pair: about half of all pairs gave A the parent X
 * and D the parent Y, and the members kept different parents for ever. The tie is the pair (the hash without the kept key, the full hash) on every
 * member, so the key never decides before the body does.
 *
 * ## What this spec holds, for every family that forks
 *
 * - For each of many pairs of bodies, A's parent (arriving Y+[Q] over stored X+[P]) is D's parent (arriving X, stripped, over stored Y+[Q]).
 * - The same holds when the stripped copy is the stored one and the stating copy arrives.
 * - Two copies of ONE body that state different lists still order (the full hash breaks the tie the body leaves), and one order serves both members.
 *
 * Run: node --test testing/standalone/the-tie-of-copies-with-and-without-a-source-address-picks-one-parent-on-every-member.test.js (requires a prior server build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { base, MAIN_FIELD } from './_fork-body-fixtures.mjs';

const P = ['http://source.example.org/p'];
const Q = ['http://source.example.org/q'];
const PAIRS = 40;
let plan; let leaf;
before(async () => {
  plan = await import('../../server/dist/sync/upsert-plan.js');
  leaf = await import('../../server/dist/sync/authored-content.js');
});

const without = (doc) => { const { sourceAddresses, ...rest } = doc; return rest; };
const stored = (family, doc) => ({ seq: doc.seq, bodyHash: leaf.authoredContentHash(family, doc), row: { ...doc } });
/** Does `arriving` take the parent slot over `held` (a swap that names the loser fork)? */
const arrivingWins = (family, arriving, held) => plan.planArrivals([arriving], {
  kind: family, door: 'push', stored: new Map([[held._id, stored(family, held)]]), tombstones: new Map(), deliveredBy: undefined,
}).swaps.some(s => typeof s.loserForkId === 'string');
const body = (family, text, sourceAddresses) => base(family, { [MAIN_FIELD[family]]: text, ...(sourceAddresses ? { sourceAddresses } : {}) });

describe('the tie of copies with and without a source address picks one parent on every member', () => {
  it('the member that holds the stating copies and the member the stripped copy reaches keep the same parent, for every pair of bodies', () => {
    for (const family of plan.FORKING_FAMILIES) {
      const wrong = [];
      for (let i = 0; i < PAIRS; i++) {
        const xp = body(family, `body x ${i}`, P);
        const yq = body(family, `body y ${i}`, Q);
        const x = without(xp);
        const parentAtA = arrivingWins(family, yq, xp) ? 'y' : 'x';
        const parentAtD = arrivingWins(family, x, yq) ? 'x' : 'y';
        if (parentAtA !== parentAtD) wrong.push(i);
      }
      assert.deepEqual(wrong, [], `${family}: A and D kept different parents for the pairs ${wrong.join(', ')}`);
    }
  });

  it('the same when the stripped copy is the stored one and the stating copy arrives', () => {
    for (const family of plan.FORKING_FAMILIES) {
      const wrong = [];
      for (let i = 0; i < PAIRS; i++) {
        const xp = body(family, `body x ${i}`, P);
        const yq = body(family, `body y ${i}`, Q);
        const x = without(xp);
        const parentAtA = arrivingWins(family, xp, yq) ? 'x' : 'y';
        const parentAtD = arrivingWins(family, yq, x) ? 'y' : 'x';
        if (parentAtA !== parentAtD) wrong.push(i);
      }
      assert.deepEqual(wrong, [], `${family}: the members kept different parents for the pairs ${wrong.join(', ')}`);
    }
  });

  it('two copies of one body that state different lists still order, and one order serves both members', () => {
    for (const family of plan.FORKING_FAMILIES) {
      const one = body(family, 'one body', P);
      const other = body(family, 'one body', Q);
      assert.notEqual(arrivingWins(family, one, other), arrivingWins(family, other, one), `${family}: both or neither of the two copies took the parent slot`);
    }
  });
});
