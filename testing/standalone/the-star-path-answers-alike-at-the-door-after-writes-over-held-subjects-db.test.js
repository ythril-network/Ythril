/**
 * After writes over subjects and terms the star path's snapshot holds, every case of the door spec answers alike from the snapshot and its
 * overlay of the writes (Q-961, slice S13b1; the cases are `_star-door.mjs`'s, the rule is in
 * `the-star-path-never-changes-an-answer-through-the-door-db.test.js`, which held this case until CI's 30-minute job limit cut the shard
 * that ran its 978 s whole).
 *
 * The one case loads the snapshot, writes over subjects and terms it holds through the store's own apply (a number changed to one the
 * dictionary holds, a label changed to another product's, a feature edge deleted, a statement removed, a statement moved from K to F), then
 * runs every case again: each must be answered by the star path from the snapshot loaded before the writes (still held,
 * `starOverlayAnswers` one higher per query, so a silent reload cannot pass). On 9277ad55b it fails at its first read, `after the writes
 * the star path answers from the snapshot loaded before them` (no `star` phase).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-alike-at-the-door-after-writes-over-held-subjects-db.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { skip, S, sp, ask, openDoorSpace, defineCases, rerunCases } from './_star-door.mjs';
import { RDFS_LABEL } from './_star-evaluator.mjs';
import { setStarPath, answeredByStar, untilSnapshotCurrent, starEngine, recordStatements, applyRecords, rewriteRecord } from './_star-path.mjs';

describe('the star path answers alike after writes over the subjects and terms its snapshot holds', { skip }, () => {
  openDoorSpace('q961-door-held');
  defineCases();

  it('S13b1: after writes over subjects and terms the snapshot holds, every case answers alike from the snapshot and its overlay', async () => {
    const i = sp.iri;
    const LABEL = `I${RDFS_LABEL}`;
    const objectOf = async (id, predicate) => (await recordStatements(sp.d, S, 'entity', id)).find(st => st[1] === `I${predicate}`)?.[2]
      ?? assert.fail(`prod ${id} states ${predicate}`);
    // Before the snapshot loads: one statement stated by a knowledge record and a file record (in K), which a write below moves to F.
    const shared = [`I${sp.at('prod-12')}`, LABEL, await objectOf('prod-13', RDFS_LABEL)];
    await applyRecords(sp.d, S, [{ kind: 'entity', id: 'q961-s13b1-kf', statements: [shared] }, { kind: 'file', id: 'q961-s13b1-kf', statements: [shared] }]);
    setStarPath(sp.d, 'on');
    const base = await untilSnapshotCurrent(sp.d, S, ask);

    // The writes, each one apply: a number changed to one the dictionary holds; a label (the ORDER BY key the rank walk reads) changed to
    // another product's, a tie; a feature edge deleted (its subjects stay); a statement removed; the shared statement moved from K to F.
    const value = await objectOf('prod-50', i.num1);
    assert.notEqual(await objectOf('prod-3', i.num1), value, 'the number changes');
    await rewriteRecord(sp.d, S, 'entity', 'prod-3', sts => sts.map(st => (st[1] === `I${i.num1}` ? [st[0], st[1], value] : st)));
    const label = await objectOf('prod-8', RDFS_LABEL);
    await rewriteRecord(sp.d, S, 'entity', 'prod-7', sts => sts.map(st => (st[1] === LABEL && st[0] === `I${sp.at('prod-7')}` ? [st[0], st[1], label] : st)));
    const edge = await sp.d.col(`${S}_rdf_records`).findOne({ _id: /^edge:pf-2-/ });
    assert.ok(edge, 'prod-2 has a feature edge');
    await applyRecords(sp.d, S, [{ kind: 'edge', id: edge._id.slice('edge:'.length), statements: [] }]);
    await rewriteRecord(sp.d, S, 'entity', 'prod-11', sts => sts.filter(st => st[1] !== `I${i.textual1}`));
    await applyRecords(sp.d, S, [{ kind: 'entity', id: 'q961-s13b1-kf', statements: [] }]);

    const first = await sp.d.sparqlPost(sp.readKey, S, `SELECT ?p ?v WHERE { ?p <${i.num1}> ?v }`);
    assert.ok(answeredByStar(first), `after the writes the star path answers from the snapshot loaded before them: ${first.headers['server-timing']}`);
    await rerunCases(base, 'after the S13b1 writes');
    const { heldStarSnapshot } = await starEngine();
    assert.equal(heldStarSnapshot(S) === base, true, 'no load ran while the cases were answered again');
  });
});
