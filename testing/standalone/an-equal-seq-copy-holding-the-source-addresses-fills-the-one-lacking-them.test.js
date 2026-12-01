/**
 * An arriving copy that HOLDS `sourceAddresses` fills a stored copy of the same version that LACKS them (Q-967, the third fix round's finding 8).
 *
 * ## The defect it prevents
 *
 * An equal-seq copy lacking the key compares equal to one holding it (`bodiesDiffer`, `ABSENT_KEEPS_STORED`), so the pair no longer forks. But the
 * planner then skipped the arriving copy whichever side held the key, and the arrival writer never saw it: the member lacking the addresses kept
 * lacking them, its body and its hash stayed different from the other member's until somebody edited the record. The planner now plans such an
 * arrival as a write at the SAME seq, under the swap guard naming the stored row it read (no loser fork: nothing is displaced), so both members end
 * with the same body and hash, and the member that was filled hands the fill on as any landing is.
 *
 * ## What this spec holds, for every family that forks
 *
 * - Holding meets lacking: `planArrivals` plans one fill (a swap with no loser fork, the verdict an ordinary write has) and no fork.
 * - Not a fill: lacking meets holding (the stored value stays); a stored `[]` met by a copy lacking the key (a stated empty list is not absent);
 *   two stated lists that differ (a divergence, which forks or swaps with a loser fork as before); a copy at another seq; a copy whose stored
 *   row was not read is `BodyNotRead`, never a guess.
 * - An arriving `[]` over a stored copy lacking the key is a fill too (the copy states its list, so the hashes must agree).
 *
 * Run: node --test testing/standalone/an-equal-seq-copy-holding-the-source-addresses-fills-the-one-lacking-them.test.js (requires a prior server build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { base } from './_fork-body-fixtures.mjs';

const P1 = 'http://bsbm.example.org/instances/Product1';
const P2 = 'http://bsbm.example.org/instances/Product2';
let plan; let leaf;
before(async () => {
  plan = await import('../../server/dist/sync/upsert-plan.js');
  leaf = await import('../../server/dist/sync/authored-content.js');
});

const held = (family, doc, { row = true } = {}) => ({ seq: doc.seq, bodyHash: leaf.authoredContentHash(family, doc), ...(row ? { row: { ...doc } } : {}) });
const without = (doc) => { const { sourceAddresses, ...rest } = doc; return rest; };
const planOne = (family, arriving, stored, extra = {}) => plan.planArrivals([arriving], {
  kind: family, door: 'push', stored: new Map([[stored.doc._id, stored.copy]]), tombstones: new Map(), deliveredBy: undefined, ...extra,
});
const storedOf = (family, doc, o) => ({ doc, copy: held(family, doc, o) });

describe('an equal-seq copy holding sourceAddresses fills the stored copy lacking them (every family that forks)', () => {
  it('holding meets lacking: one fill, written at the same seq, no fork, the verdict an ordinary write has', () => {
    for (const family of plan.FORKING_FAMILIES) {
      const holding = base(family, { sourceAddresses: [P1] });
      const lacking = without(holding);
      const p = planOne(family, holding, storedOf(family, lacking));
      assert.equal(p.forks.length, 0, `${family}: a fork was planned`);
      assert.equal(p.swaps.length, 1, `${family}: no fill planned: verdicts ${JSON.stringify(p.verdicts)}`);
      assert.equal(p.swaps[0].loserForkId, undefined, `${family}: the fill names a loser fork`);
      assert.deepEqual(p.swaps[0].stored, lacking, `${family}: the guard is not the row that was read`);
      assert.equal(p.verdicts[0], family === 'facts' ? 'updated' : 'upserted', `${family}: ${JSON.stringify(p.verdicts)}`);
    }
  });

  it('an arriving stated empty list over a stored copy lacking the key is a fill too', () => {
    for (const family of plan.FORKING_FAMILIES) {
      const lacking = without(base(family, { sourceAddresses: [P1] }));
      const p = planOne(family, base(family, { sourceAddresses: [] }), storedOf(family, lacking));
      assert.deepEqual([p.swaps.length, p.forks.length], [1, 0], `${family}: ${JSON.stringify(p.verdicts)}`);
    }
  });

  it('not a fill: lacking meets holding, and a stored empty list met by a copy lacking the key', () => {
    for (const family of plan.FORKING_FAMILIES) {
      const holding = base(family, { sourceAddresses: [P1] });
      const empty = base(family, { sourceAddresses: [] });
      for (const [arriving, stored, way] of [[without(holding), holding, 'lacking meets holding'], [without(empty), empty, 'lacking meets a stated empty list']]) {
        const p = planOne(family, arriving, storedOf(family, stored));
        assert.deepEqual([p.verdicts[0], p.swaps.length, p.forks.length], ['skipped', 0, 0], `${family}, ${way}: ${JSON.stringify(p.verdicts)}`);
      }
    }
  });

  it('not a fill: two stated lists that differ are a divergence, whose swap names a loser fork, and another seq is no equal-seq write', () => {
    for (const family of plan.FORKING_FAMILIES) {
      const one = base(family, { sourceAddresses: [P1] });
      const other = base(family, { sourceAddresses: [P2] });
      const p = planOne(family, other, storedOf(family, one));
      assert.equal(p.verdicts[0], 'forked', `${family}: ${JSON.stringify(p.verdicts)}`);
      assert.ok(p.swaps.every(s => typeof s.loserForkId === 'string'), `${family}: a divergence was planned as a fill`);
      const newer = planOne(family, { ...base(family, { sourceAddresses: [P1] }), seq: 6 }, storedOf(family, without(one)));
      assert.equal(newer.swaps.length, 0, `${family}: a newer copy is an ordinary accept, not a swap`);
    }
  });

  it('a stored copy whose row was not read is BodyNotRead, never a guess', () => {
    for (const family of plan.FORKING_FAMILIES) {
      const holding = base(family, { sourceAddresses: [P1] });
      assert.throws(() => planOne(family, holding, storedOf(family, without(holding), { row: false })), /body hash|row|BodyNotRead|body/, `${family}`);
    }
  });

  it('the page decides alike when the copy is repeated: the second copy is skipped, not filled twice', () => {
    for (const family of plan.FORKING_FAMILIES) {
      const holding = base(family, { sourceAddresses: [P1] });
      const stored = storedOf(family, without(holding));
      const p = plan.planArrivals([holding, { ...holding }], {
        kind: family, door: 'pull', stored: new Map([[holding._id, stored.copy]]), tombstones: new Map(), deliveredBy: undefined,
      });
      assert.equal(p.swaps.length, 1, `${family}: ${JSON.stringify(p.verdicts)}`);
      assert.equal(p.verdicts[1], 'skipped', `${family}: ${JSON.stringify(p.verdicts)}`);
    }
  });
});
