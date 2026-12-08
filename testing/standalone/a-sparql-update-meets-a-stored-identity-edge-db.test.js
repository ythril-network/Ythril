/**
 * A SPARQL Update that writes a relation into a record holding a stored `sameAs` or `differentFrom` edge is planned and judged, never answered
 * 500 (bundle-276, Q-774 C2 fix round; D-75 row C2).
 *
 * ## The rules
 *
 * 1. **One Update swaps the two identity labels** between the same two records (delete the `sameAs` edge by its address, state `differentFrom`
 *    between its ends, and the mirror) and both are stored: the edge deleted is gone, the edge stated is stored, on REST and on MCP.
 * 2. **A plain `INSERT DATA` of an identity edge beside a stored one of another pair** is stored (it is planned and judged like every other
 *    write, and nothing contradicts it).
 * 3. **A contradiction through SPARQL is refused** `identity_contradiction`, on REST and on MCP: an Update that states `differentFrom` between
 *    two records a stored `sameAs` still joins (and the mirror), and nothing is stored.
 * 4. **No other label meets the 500**: a plain `INSERT DATA` of a `likes` edge beside a stored `likes` edge of the same two records
 *    converges onto it and answers 200.
 *
 * ## Seen red
 *
 * Every row that states an edge beside a stored edge of the same two records answers `500 internal` (REST) / `Internal server error` (MCP):
 * `TypeError: quads-to-ops: no id was minted for an edge without details (its triplet key)`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-sparql-update-meets-a-stored-identity-edge-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta, baseOf } from './_sparql-doors.mjs';
import { logLinesDuring } from './_log-lines.mjs';

const skip = await mongoSkipReason();
const DOORS = ['rest', 'mcp'];
const S = 'sp-ident';
const STAMP = '2026-03-04T05:06:07.000Z';
const at = (kind, id) => `${baseOf(S)}${kind}/${id}`;
const label = (name) => `${baseOf(S)}vocab/edge/${name}`;
const entity = (id, name) => ({ _id: id, spaceId: S, name, type: 'person', properties: {}, seq: 1, createdAt: STAMP, updatedAt: STAMP });
const edgeDoc = (id, from, to, lab) => ({ _id: id, spaceId: S, from, to, label: lab, seq: 1, createdAt: STAMP, updatedAt: STAMP });
const fmt = (a) => `${a.door} ${a.status} ${a.code} ${(a.text ?? '').slice(0, 600)}`;

let d;
const tokens = {};
const edges = () => d.col(d.spaceCollection(S, 'edges'));

async function seed(...stored) {
  for (const k of ['entities', 'edges', 'tombstones']) await d.col(d.spaceCollection(S, k)).deleteMany({});
  await d.seed(S, 'entity', [entity('e1', 'Ada'), entity('e2', 'Bob'), entity('e3', 'Cy')]);
  await d.seed(S, 'edge', stored);
}
const labelsOf = async () => (await edges().find({}).toArray()).map(e => `${e.from} ${e.label} ${e.to}`).sort();

describe('a SPARQL Update meets a stored identity edge', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'b276-sparql-identity', spaces: [{ id: S, meta: rdfMeta(S, { typeSchemas: { entity: { person: {} }, edge: { likes: {} } }, validationMode: 'strict' }) }] });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: S }]);
    for (const door of DOORS) tokens[door] = await d.mint(`sp-ident-admin-${door}`, {}, { admin: true });
  });
  after(async () => { await d?.close(); });

  for (const door of DOORS) {
    describe(`on the ${door} door`, () => {
      const run = (update) => d.sparqlUpdate(door, tokens[door].key, S, update);

      for (const [from, to] of [['sameAs', 'differentFrom'], ['differentFrom', 'sameAs']]) {
        it(`one Update deletes the ${from} edge and states ${to} between its ends: ${to} is stored`, async () => {
          await seed(edgeDoc('k1', 'e1', 'e2', from));
          const a = await run(`DELETE WHERE { <${at('edge', 'k1')}> ?p ?o } ; INSERT DATA { <${at('entity', 'e1')}> <${label(to)}> <${at('entity', 'e2')}> }`);
          assert.equal(a.status, 200, fmt(a));
          assert.deepEqual(await labelsOf(), [`e1 ${to} e2`], `the edges stored are not the one the Update states: ${fmt(a)}`);
        });
      }

      it('a plain INSERT DATA of differentFrom beside a stored sameAs of another pair is stored', async () => {
        await seed(edgeDoc('k1', 'e1', 'e2', 'sameAs'));
        const a = await run(`INSERT DATA { <${at('entity', 'e1')}> <${label('differentFrom')}> <${at('entity', 'e3')}> }`);
        assert.equal(a.status, 200, fmt(a));
        assert.deepEqual(await labelsOf(), ['e1 differentFrom e3', 'e1 sameAs e2'], fmt(a));
      });

      for (const [stored, stated] of [['sameAs', 'differentFrom'], ['differentFrom', 'sameAs']]) {
        it(`an Update that states ${stated} between two records a stored ${stored} still joins is refused identity_contradiction`, async () => {
          await seed(edgeDoc('k1', 'e1', 'e2', stored));
          const a = await run(`INSERT DATA { <${at('entity', 'e1')}> <${label(stated)}> <${at('entity', 'e2')}> }`);
          assert.notEqual(a.status, 200, `a contradiction was stored: ${fmt(a)}`);
          const codes = (a.body?.refusals ?? []).flatMap(r => [...(r.violation?.refusing ?? []), ...(r.violation?.introduced ?? []), ...(r.violation?.violations ?? [])].map(v => v.code));
          assert.ok(codes.includes('identity_contradiction'), `no refusal row is identity_contradiction (rows: ${codes.join(', ')}): ${fmt(a)}`);
          assert.deepEqual(await labelsOf(), [`e1 ${stored} e2`], 'an edge was stored or removed by the refused Update');
        });
      }

      it('another label meets no 500 either: a plain INSERT DATA of a likes edge into a record holding a stored edge of another pair', async () => {
        await seed(edgeDoc('k1', 'e1', 'e2', 'likes'));
        const a = await run(`INSERT DATA { <${at('entity', 'e1')}> <${label('likes')}> <${at('entity', 'e3')}> }`);
        assert.equal(a.status, 200, fmt(a));
        assert.deepEqual(await labelsOf(), ['e1 likes e2', 'e1 likes e3'], fmt(a));
      });

      it('another label meets no 500: a plain INSERT DATA of an edge beside a stored edge of the same two records converges onto it', async () => {
        await seed(edgeDoc('k1', 'e1', 'e2', 'likes'));
        const a = await run(`INSERT DATA { <${at('entity', 'e1')}> <${label('likes')}> <${at('entity', 'e2')}> }`);
        assert.equal(a.status, 200, fmt(a));
        assert.deepEqual(await labelsOf(), ['e1 likes e2'], fmt(a));
      });
    });
  }

  // Ga (bundle-276 SPARQL fix round): a stale read in the Update's dry plan, after the schema was saved, is the write conflict, never a 500.
  // K3 (fix round 6): a miss with NO schema change is the planner's own defect, never a lost race: 500, with a log line.
  const UPDATE = `INSERT DATA { <${at('entity', 'e1')}> <${label('sameAs')}> <${at('entity', 'e3')}> }`;
  /** Run `update` with the plan's identity read dropped (the miss), and the schema saved between the Update's read and its plan when `saveSchema`. */
  async function missing(door, saveSchema) {
    const { ReadSet } = await import('../../server/dist/brain/write-plan/read-set.js');
    const planModule = await import('../../server/dist/rdf/sparql-update-plan.js');
    const { getConfig } = await import('../../server/dist/config/loader.js');
    const space = getConfig().spaces.find(s => s.id === S);
    const savedMeta = space.meta;
    const load = ReadSet.prototype.load;
    let saves = 0;
    // The want was built without its identity edge, as a schema save between the read and the plan leaves it: no identity edge is loaded.
    ReadSet.prototype.load = function loadWithoutIdentity(want, ...rest) { const { identity: _identity, ...others } = want; return load.call(this, others, ...rest); };
    if (saveSchema) {
      planModule.setPlanChangeSetKnobsForTest({ betweenReads: async () => {
        space.meta = { ...space.meta, typeSchemas: { ...space.meta.typeSchemas, edge: { ...space.meta.typeSchemas.edge, [`saved${saves++}`]: {} } } };
      } });
    }
    try {
      return await logLinesDuring(() => d.sparqlUpdate(door, tokens[door].key, S, UPDATE));
    } finally {
      ReadSet.prototype.load = load;
      planModule.setPlanChangeSetKnobsForTest(null);
      space.meta = savedMeta;
    }
  }

  for (const door of DOORS) {
    it(`on the ${door} door: an identity edge the plan's read never covered after a schema save is answered 409 sparql_update_conflict and nothing is stored`, async () => {
      await seed(edgeDoc('k1', 'e1', 'e2', 'likes'));
      const { result: a } = await missing(door, true);
      assert.equal(a.status === 'refused' ? 409 : a.status, 409, fmt(a));
      assert.equal(a.code, 'sparql_update_conflict', fmt(a));
      assert.deepEqual(await labelsOf(), ['e1 likes e2'], 'an edge was stored by the Update that was answered a conflict');
    });

    it(`on the ${door} door: the same miss with no schema change is the planner's defect, answered 500 with a log line (K3), never a conflict`, async () => {
      await seed(edgeDoc('k1', 'e1', 'e2', 'likes'));
      const { result: a, lines } = await missing(door, false);
      assert.notEqual(a.code, 'sparql_update_conflict', `a planner defect was reported as a lost race: ${fmt(a)}`);
      assert.equal(a.status === 'refused' ? 500 : a.status, 500, fmt(a));
      assert.ok(lines.some(l => /never loaded/.test(l)), `no log line names the miss: ${lines.join(' | ').slice(0, 500)}`);
      assert.deepEqual(await labelsOf(), ['e1 likes e2'], 'an edge was stored by the Update that was answered 500');
    });
  }
});
