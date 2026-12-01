/**
 * A space's RDF export of text in several languages and of quantities in two units imports back, through REST and MCP, into a space with the
 * same marks and into a fresh space with the schema inferred from the data, and every format states its version on HEAD and on GET (Q-1000,
 * Q-1001, bundle-391: review of afe7834ce findings 1 and 2; sweep a test gap 3).
 *
 * ## The defect this prevents
 *
 * The import's usual unit was the first UCUM code read (`g`) while a Ythril export states each value's number in the usual unit (`kg`), so a
 * space of grams and kilograms did not import into a fresh space: every record whose number was not in the first unit read failed
 * `quantity-echo-disagrees`. And a re-import over stored language values was refused `language_repeated`. No test drove an export through
 * the doors into an import, N-Quads included, nor read the version the Content-Type states for a space with a mark.
 *
 * ## What it holds
 *
 * - TriG and N-Quads of a space (reification form, so the text direction needs `VERSION "1.2-basic"`), imported over REST into a space with the
 *   same marks and over MCP into another, give every record's properties as stored.
 * - The same export imported into a fresh strict space with `schema: generate` from the data (REST and MCP) lands every record with the
 *   properties as stored: the inferred usual unit is the one the echo is in (kg).
 * - Importing the export again into the space that holds the records converges onto them and refuses nothing (stored `label@ar`, stated `ar--rtl`).
 * - HEAD and GET state the same Content-Type: `version=1.2-basic` in the reification form, `version=1.2` in the default form, none in JSON-LD.
 *
 * Run: node --test testing/standalone/an-export-of-languages-and-units-imports-back-through-both-doors-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportSchemaDoors, spaceWith } from './_rdf-import-schema-doors.mjs';
import { reasonCodes } from './_rdf-import-doors.mjs';

const skip = await mongoSkipReason();
const SRC = 'rtlsrc';
const MARKED_REST = 'rtlmarkedr';
const MARKED_MCP = 'rtlmarkedm';
const FRESH_REST = 'rtlfreshr';
const FRESH_MCP = 'rtlfreshm';
const ENTITY = { propertySchemas: { label: { type: 'string', carries: { kind: 'languages' } }, weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } } } };
const MARKED = { entity: { Product: ENTITY } };
const STRICT = { validationMode: 'strict' };

const PRODUCTS = [
  { _id: 'p1', name: 'Chair', type: 'Product', properties: { label: 'Chair', 'label@de': 'Stuhl', 'label@ar--rtl': 'kursi', 'label@en-GB': 'Seat', weight: 600, 'weight@unit': 'g' } },
  { _id: 'p2', name: 'Table', type: 'Product', properties: { label: 'Table', 'label@de': 'Tisch', weight: 2, 'weight@unit': 'kg' } },
  { _id: 'p3', name: 'Stool', type: 'Product', properties: { label: 'Stool', 'label@nl': 'Kruk', weight: 3 } },
];

describe('an export of languages and units imports back through both doors (real routes, real MongoDB)', { skip, timeout: 600_000 }, () => {
  let d, writer;
  before(async () => {
    d = await openRdfImportSchemaDoors({
      suite: 'rdf_export_import_marks',
      spaces: [spaceWith(SRC, MARKED, STRICT), spaceWith(MARKED_REST, MARKED, STRICT), spaceWith(MARKED_MCP, MARKED, STRICT), spaceWith(FRESH_REST, undefined, STRICT), spaceWith(FRESH_MCP, undefined, STRICT)],
    });
    await d.seed(SRC, 'entity', PRODUCTS);
    writer = await d.mint('rdf-export-import-marks-writer', Object.fromEntries([SRC, MARKED_REST, MARKED_MCP, FRESH_REST, FRESH_MCP].map(s => [s, d.row({ knowledge: 'write', schema: 'write' })])));
  });
  after(async () => { await d?.close(); });

  const propertiesOf = async (space) => Object.fromEntries((await d.records(space, 'entities')).map(r => [r.name, r.properties ?? {}]));
  const WANT = Object.fromEntries(PRODUCTS.map(p => [p.name, p.properties]));
  const exported = async (format) => {
    const r = await d.exportRest(writer.key, SRC, { format, edgeDetails: 'reification' });
    assert.equal(r.status, 200, r.text.slice(0, 300));
    return r.text;
  };

  for (const format of ['trig', 'nquads']) {
    it(`${format}: imported into a space with the same marks over REST and over MCP, every record as stored`, async () => {
      const text = await exported(format);
      assert.match(text, /@ar--rtl/, 'the export states the text direction');
      const { rest, mcp } = await d.importBoth(writer.key, [MARKED_REST, MARKED_MCP], text, {}, { format });
      assert.equal(rest.status, 200, rest.text.slice(0, 600));
      assert.equal(mcp.status, 200, mcp.text.slice(0, 600));
      assert.deepEqual(reasonCodes(rest.body), []);
      assert.deepEqual(reasonCodes(mcp.body), []);
      assert.deepEqual(await propertiesOf(MARKED_REST), WANT);
      assert.deepEqual(await propertiesOf(MARKED_MCP), WANT);
      for (const space of [MARKED_REST, MARKED_MCP]) await d.col(d.spaceCollection(space, 'entities')).deleteMany({});
    });
  }

  it('trig: imported into a fresh strict space with the schema inferred from the data, every record as stored (g and kg)', async () => {
    const text = await exported('trig');
    const params = { schema: 'generate', from: ['data'] };
    const { rest, mcp } = await d.importBoth(writer.key, [FRESH_REST, FRESH_MCP], text, params, { format: 'trig' });
    assert.equal(rest.status, 200, rest.text.slice(0, 800));
    assert.equal(mcp.status, 200, mcp.text.slice(0, 800));
    assert.deepEqual(reasonCodes(rest.body), []);
    assert.deepEqual(await propertiesOf(FRESH_REST), WANT);
    assert.deepEqual(await propertiesOf(FRESH_MCP), WANT);
    const weight = d.heldTypes(FRESH_REST).entity?.Product?.propertySchemas?.weight;
    assert.deepEqual(weight?.carries, { kind: 'quantity', unit: 'kg' }, 'the unit the echo is in');
  });

  it('the export imported again into the space that holds the records converges and refuses nothing, a stored label@ar replaced by a stated ar--rtl', async () => {
    const text = await exported('nquads');
    const chair = (await d.records(SRC, 'entities')).find(r => r.name === 'Chair');
    await d.col(d.spaceCollection(SRC, 'entities')).updateOne({ _id: chair._id }, { $set: { 'properties.label@ar': 'old', 'properties.label@de': 'alt' }, $unset: { 'properties.label@ar--rtl': '' } });
    const again = await d.importRest(writer.key, SRC, text, { format: 'nquads' });
    assert.equal(again.status, 200, again.text.slice(0, 600));
    assert.deepEqual(reasonCodes(again.body), []);
    assert.equal(again.body.kinds.entity.inserted, 0);
    const now = (await d.records(SRC, 'entities')).find(r => r.name === 'Chair');
    assert.equal(now.properties['label@ar--rtl'], 'kursi', JSON.stringify(now.properties));
    assert.equal(now.properties['label@ar'], undefined, 'one key of the language');
    assert.equal(now.properties['label@de'], 'Stuhl');
  });

  describe('the version HEAD and GET state', () => {
    const head = async (format, edgeDetails) => {
      const q = new URLSearchParams({ format, ...(edgeDetails ? { edgeDetails } : {}) });
      const r = await fetch(`${d.server.url}/api/brain/spaces/${SRC}/export/rdf?${q}`, { method: 'HEAD', headers: { Authorization: `Bearer ${writer.key}` } });
      return r.headers.get('content-type');
    };
    for (const [format, edgeDetails, version] of [['turtle', 'reification', '1.2-basic'], ['nquads', 'reification', '1.2-basic'], ['turtle', 'rdf12', '1.2'], ['jsonld', undefined, null]]) {
      it(`${format} ${edgeDetails ?? ''}: ${version === null ? 'no version' : `version=${version}`} on HEAD and on GET`, async () => {
        const get = await d.exportRest(writer.key, SRC, { format, ...(edgeDetails ? { edgeDetails } : {}) });
        assert.equal(get.status, 200, get.text.slice(0, 200));
        const stated = (type) => /;\s*version=([\w.-]+)/.exec(type ?? '')?.[1] ?? null;
        assert.equal(stated(get.headers['content-type']), version, get.headers['content-type']);
        assert.equal(await head(format, edgeDetails), get.headers['content-type'], 'HEAD states what GET states');
      });
    }
  });
});
