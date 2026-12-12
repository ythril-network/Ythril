/**
 * After a load that writes landed under, the refusals and the BSBM draws answer alike from the load and its overlay (Q-961, slice S13c,
 * design e3; the cases are `_star-door.mjs`'s, the rule is in `the-star-path-never-changes-an-answer-through-the-door-db.test.js`, which
 * held this case until CI's 30-minute job limit cut the shard that ran its 978 s whole).
 *
 * The snapshot is dropped and loaded again while writes land (numbers changed, new typed products, feature edges deleted), then the
 * refusal case and the Q1 and Q5 draws run again from that load and its overlay. On 5d355e083 it fails at `no snapshot loaded while writes
 * landed answered: held none, 1167 writes, star false`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-alike-after-a-load-under-writes-db.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { skip, S, sp, ask, openDoorSpace, defineCases, rerunCases } from './_star-door.mjs';
import { RDF_TYPE, RDFS_LABEL } from './_star-evaluator.mjs';
import { setStarPath, starEngine, recordStatements, applyRecords, rewriteRecord } from './_star-path.mjs';

describe('the star path answers alike after a load that writes landed under', { skip }, () => {
  openDoorSpace('q961-door-load');
  defineCases();

  it('S13c: after a load that writes landed under, the refusals and the BSBM draws answer alike from the load and its overlay', async () => {
    const { reloadWhileWriting } = await import('./_star-path.mjs');
    const i = sp.iri;
    const num1 = `I${i.num1}`;
    const values = [];
    for (let n = 0; n < 10; n++) values.push((await recordStatements(sp.d, S, 'entity', `prod-${30 + n}`)).find(st => st[1] === num1)[2]);
    // The writes, back to back: a number changed to another product's; a new product with a type, a label and a number (new subject, new
    // terms); a feature edge deleted.
    const edges = (await sp.d.col(`${S}_rdf_records`).find({ _id: /^edge:pf-/ }, { projection: { _id: 1 } }).limit(40).toArray()).map(e => e._id.slice('edge:'.length));
    const write = (n) => {
      if (n % 3 === 0) return rewriteRecord(sp.d, S, 'entity', `prod-${30 + ((n / 3) % 10)}`, sts => sts.map(st => (st[1] === num1 ? [st[0], st[1], values[(n * 7 + 1) % values.length]] : st)));
      const s = `I${sp.at('prod-0').replace(/prod-0$/, `q961-s13c-${n}`)}`;
      if (n % 3 === 1) {
        return applyRecords(sp.d, S, [{ kind: 'entity', id: `q961-s13c-${n}`, statements: [[s, `I${RDF_TYPE}`, `I${i.types[n % 3]}`],
          [s, `I${RDFS_LABEL}`, `L${JSON.stringify([`q961 s13c product ${n}`, '', ''])}`], [s, num1, values[n % values.length]]] }]);
      }
      const edge = edges[Math.floor(n / 3) % edges.length];
      return applyRecords(sp.d, S, [{ kind: 'edge', id: edge, statements: [] }]);
    };
    setStarPath(sp.d, 'on');
    const got = await reloadWhileWriting(sp.d, S, ask, write);
    assert.ok(got.writes >= 2, `writes landed while the snapshot was loaded again (${got.writes})`);
    // One write after the load too, so the index stands past the load's counter as `current` asks.
    await write(3 * got.writes + 4);
    await rerunCases(got.snapshot, 'after the S13c load under writes', n => n.startsWith('a row cap') || n.startsWith('Q1:') || n.startsWith('Q5:'));
    const { heldStarSnapshot } = await starEngine();
    assert.equal(heldStarSnapshot(S) === got.snapshot, true, 'no load ran while the cases were answered again');
  });
});
