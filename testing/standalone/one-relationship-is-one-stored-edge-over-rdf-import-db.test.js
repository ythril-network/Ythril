/**
 * An RDF import reads a relationship under any of its spellings as the one stored edge (D-75, bundle-274 pre-ship finding R5).
 *
 * ## The rule
 *
 * `owns` declares `inverseOf: 'ownedBy'` and `marriedTo` is symmetric, so `<Fluffy> ownedBy <Mia>` and `<Mia> owns <Fluffy>` state ONE
 * relationship, and so do the two directions of `marriedTo`. The import planner stores the declared edge (an inverse-name statement lands on it),
 * but its dry run and its converge count looked the stored edge up by the statement's own spelling, so a statement in another spelling was
 * counted as a new edge and the report disagreed with what the commit wrote.
 *
 * ## What holds
 *
 * A document stating the inverse-name relation of a stored edge, or the reverse of a stored symmetric edge, or the declared relation: a dry run
 * and a real import both count one edge converged and unchanged, none inserted, and one edge per relationship is stored after it.
 *
 * The SPARQL Update's half is `one-relationship-is-one-stored-edge-over-sparql-update-db.test.js` (two harnesses cannot share a process).
 *
 * Seen red at 00eb5afa4: see the commit message of the test commit.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/one-relationship-is-one-stored-edge-over-rdf-import-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, rdfMeta, baseOf } from './_rdf-import-doors.mjs';

const skip = await mongoSkipReason();
const IM = 'orimport';
const STAMP = '2026-03-04T05:06:07.000Z';
const SCHEMAS = { entity: { person: {}, pet: {} }, edge: { owns: { inverseOf: 'ownedBy' }, marriedTo: { symmetric: true } } };
const at = (kind, id) => `${baseOf(IM)}${kind}/${id}`;
const vocab = (rest) => `${baseOf(IM)}vocab/${rest}`;
const entity = (id, name, type) => ({ _id: id, spaceId: IM, name, type, properties: {}, seq: 1, createdAt: STAMP, updatedAt: STAMP });
const edgeDoc = (id, from, to, label) => ({ _id: id, spaceId: IM, from, to, label, seq: 1, createdAt: STAMP, updatedAt: STAMP });

describe('an RDF import meets a stored edge under every spelling of its relationship (R5)', { skip, timeout: 300_000 }, () => {
  let d, writer;
  before(async () => {
    d = await openRdfImportDoors({ suite: 'or-import', spaces: [{ id: IM, meta: rdfMeta(IM, { typeSchemas: SCHEMAS, validationMode: 'warn' }) }] });
    writer = await d.mint('or-import-writer', { [IM]: d.row({ knowledge: 'write', schema: 'admin' }) });
    await d.col(d.spaceCollection(IM, 'entities')).insertMany([entity('mia', 'Mia', 'person'), entity('fluffy', 'Fluffy', 'pet'), entity('bob', 'Bob', 'person')]);
    await d.col(d.spaceCollection(IM, 'edges')).insertMany([edgeDoc('k-owns', 'mia', 'fluffy', 'owns'), edgeDoc('k-wed', 'mia', 'bob', 'marriedTo')]);
  });
  after(async () => { await d?.close(); });

  const line = (s, label, o) => `<${at('entity', s)}> <${vocab(`edge/${label}`)}> <${at('entity', o)}> .\n`;
  const edges = () => d.col(d.spaceCollection(IM, 'edges'));

  for (const [name, s, label, o] of [
    ['the declared statement of a stored edge (the pinned control)', 'mia', 'owns', 'fluffy'],
    ['an inverse-name statement of a stored edge', 'fluffy', 'ownedBy', 'mia'],
    ['the reversed statement of a stored symmetric edge', 'bob', 'marriedTo', 'mia'],
  ]) {
    for (const dryRun of [true, false]) {
      it(`${dryRun ? 'a dry run of' : 'an import of'} ${name} converges: no edge is inserted, one is counted unchanged`, async () => {
        const r = await d.importRest(writer.key, IM, line(s, label, o), { format: 'nquads', params: dryRun ? { dryRun: true } : {} });
        assert.equal(r.status, 200, r.text.slice(0, 400));
        assert.equal(r.body?.kinds?.edge?.inserted, 0, `the statement was counted as a new edge: ${r.text.slice(0, 500)}`);
        assert.equal(r.body?.unchanged?.edge, 1, `the stored edge was not counted unchanged: ${r.text.slice(0, 500)}`);
        assert.equal(await edges().countDocuments({}), 2, 'the import stored a second edge for a relationship the space holds');
      });
    }
  }
});
