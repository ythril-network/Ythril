/**
 * Two copies of one record at one version, one holding `sourceAddresses` and one lacking the key, are one copy: they never fork (Q-967, the
 * review's finding 1).
 *
 * ## The defect it prevents
 *
 * The arrival writer reads an absent `sourceAddresses` as "keep the stored list" (`ABSENT_KEEPS_STORED`, `sync/arrivals.ts`), but the fork rule
 * read it as a different body: member A imported R (`[P1]`, seq 1); member C, upgraded, got R through an older member B that strips the key (or from
 * a backup made before the field). A and C meet at seq 1 and forked over a field nobody edited, the tie swapped a mix of both copies into the
 * parent, and the resolution replicated without the key, so the members stayed different. One rule now: a key the arriving copy lacks is "keep
 * stored" in the comparison as well as in the writer.
 *
 * ## What this spec holds, for every family that forks
 *
 * - `divergesFrom` is false whichever side lacks the key; `planArrivals` plans no fork either way, skips a copy lacking the key, and fills the absent field of a stored copy lacking it from one holding it (the swap with no loser fork).
 * - The control: a copy that STATES the key (an empty list too) against one stating another list does diverge; a copy lacking the key that differs
 *   in another field diverges; and the two hashes the tie orders a pair by are the same two whichever side is asked first.
 *
 * Run: node --test testing/standalone/an-equal-seq-copy-lacking-the-source-addresses-meets-one-holding-them-without-a-fork.test.js
 * (requires a prior server build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { base, MAIN_FIELD } from './_fork-body-fixtures.mjs';

const P1 = 'http://bsbm.example.org/instances/Product1';
const P2 = 'http://bsbm.example.org/instances/Product2';
let plan; let leaf;
before(async () => {
  plan = await import('../../server/dist/sync/upsert-plan.js');
  leaf = await import('../../server/dist/sync/authored-content.js');
});

const held = (family, doc) => ({ seq: doc.seq, bodyHash: leaf.authoredContentHash(family, doc), row: { ...doc } });
const without = (doc) => { const { sourceAddresses, ...rest } = doc; return rest; };
const planOne = (family, arriving, stored) => plan.planArrivals([arriving], {
  kind: family, door: 'push', stored: new Map([[stored._id, held(family, stored)]]), tombstones: new Map(), deliveredBy: undefined,
});

describe('an equal-seq copy lacking sourceAddresses meets one holding them (every family that forks)', () => {
  it('the planner states the families under test', () => {
    assert.ok(plan.FORKING_FAMILIES.length >= 4, `forking families: ${plan.FORKING_FAMILIES}`);
  });

  it('divergesFrom is false both ways, and the planner forks neither way: a copy lacking the key is skipped, a copy holding it fills', () => {
    for (const family of plan.FORKING_FAMILIES) {
      const holding = base(family, { sourceAddresses: [P1] });
      const lacking = without(holding);
      assert.equal(plan.divergesFrom(family, lacking, held(family, holding)), false, `${family}: a copy lacking the key diverges from the one holding it`);
      assert.equal(plan.divergesFrom(family, holding, held(family, lacking)), false, `${family}: a copy holding the key diverges from the one lacking it`);
      // A copy lacking the key over one holding it is skipped; the other way is a fill of the absent field, never a fork (`an-equal-seq-copy-holding-the-source-addresses-fills-the-one-lacking-them`).
      const p = planOne(family, lacking, holding);
      assert.deepEqual([p.verdicts[0], p.forks.length, p.swaps?.length ?? 0], ['skipped', 0, 0], `${family}, lacking meets holding: ${JSON.stringify(p.verdicts)} forks ${p.forks.length}`);
      const filled = planOne(family, holding, lacking);
      assert.deepEqual([filled.forks.length, filled.swaps.every(s => s.loserForkId === undefined)], [0, true], `${family}, holding meets lacking: ${JSON.stringify(filled.verdicts)} forks ${filled.forks.length}`);
    }
  });

  it('control: a stated list against another stated list, or against a stated empty one, diverges', () => {
    for (const family of plan.FORKING_FAMILIES) {
      const one = base(family, { sourceAddresses: [P1] });
      assert.equal(plan.divergesFrom(family, base(family, { sourceAddresses: [P2] }), held(family, one)), true, `${family}: two stated lists`);
      assert.equal(plan.divergesFrom(family, base(family, { sourceAddresses: [] }), held(family, one)), true, `${family}: a stated empty list is a removal, not an absence`);
    }
  });

  it('control: a copy lacking the key that differs in another field still diverges, and the tie reads the same two hashes whichever side asks', () => {
    for (const family of plan.FORKING_FAMILIES) {
      const holding = base(family, { sourceAddresses: [P1] });
      const other = base(family, { [MAIN_FIELD[family]]: 'something else entirely' });
      assert.equal(plan.divergesFrom(family, without(other), held(family, holding)), true, `${family}: another field differs`);
      const a = leaf.authoredContentHash(family, holding);
      const b = leaf.authoredContentHash(family, other);
      const [x, y] = leaf.tieHashes(a, b);
      const [y2, x2] = leaf.tieHashes(b, a);
      assert.deepEqual([x, y], [x2, y2], `${family}: the two members order one pair by different hashes`);
      assert.equal(leaf.bodiesDiffer(a, b), true);
    }
  });
});
