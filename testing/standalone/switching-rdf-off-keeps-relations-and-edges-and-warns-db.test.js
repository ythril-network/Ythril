/**
 * Switching a space's RDF off is accepted on every door while it declares type relations or stores `sameAs`/`differentFrom` edges, and the
 * answer warns what RDF stops reading (Q-1069, owner 2026-12-04: a warning, not a block).
 *
 * ## What it prevents
 *
 * Bundle-275 refused the switch-off (`422`) while the space used RDF, so a user had to delete their relations and identity edges to switch it
 * off. The owner's rule is that they stay, as plain data: the switch applies, nothing is deleted or rewritten, and the answer says what RDF
 * stops reading in one `warnings` row (`rdf_switched_off`) that names the declarations and counts the stored fixed edges. Every door that
 * moves the switch carries the same row, so a door that forgot it would leave a user switching off blind.
 *
 * ## What holds, on every door (REST PATCH, MCP `schema_update`, an accepted offer, and the 202 of a voted network)
 *
 * - 200 (202 where the network votes), RDF off after the write (or the round open), the declarations and the edges byte-identical;
 * - `warnings` has one `rdf_switched_off` row: the declarations, `storedEdges` per label, `counted: true`, and an English `message`.
 * - A space with an edge allowlist says so (`edgeAllowlist: true`): a new `sameAs` breaks it as any undeclared label does while off (Q6).
 *
 * MCP `update_space` takes no `rdf` (its arguments are label, purpose, the face width and `unknownWriteFields`), so it moves no switch.
 *
 * Run: node --test testing/standalone/switching-rdf-off-keeps-relations-and-edges-and-warns-db.test.js   (after the schema and server builds,
 * with the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { P1 } from './_vote-round-sites.mjs';

const dir = tempInstanceDir('ythril-rdf-switch-off-warns-');
const skip = await mongoSkipReason();
const OLD = Object.freeze({ enabled: true, base: 'https://old.example.org/ld/notes/', vocab: 'https://old.example.org/ld/notes/vocab/', baseEpoch: 0 });
const NEW = 'https://new.example.org/ld/notes/';
const RELATED = Object.freeze({ entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } } });
const ALLOWLISTED = Object.freeze({ ...RELATED, edge: { knows: {} } });
const SPACES = {
  'patch-off': { rdf: { enabled: true }, typeSchemas: RELATED },
  'mcp-off': { rdf: { enabled: true }, typeSchemas: ALLOWLISTED },
  'accept-off': { rdf: OLD, typeSchemas: RELATED },
  'voted-off': { rdf: OLD, typeSchemas: RELATED },
};
const EDGES = [['sameAs', 1], ['sameAs', 2], ['differentFrom', 3], ['knows', 4]];

describe('switching RDF off keeps the relations and the edges, and warns, on every door', { skip }, () => {
  let inst, edgesOf;
  before(async () => {
    await openTestMongo('rdf_switch_off_warns');
    inst = await bootSchemaInstance(dir, {
      spaces: Object.entries(SPACES).map(([id, meta]) => ({ id, label: id, folders: [], meta: structuredClone(meta) })),
      networks: [{
        id: 'net', label: 'Net', type: 'closed', origin: 'created', syncSchedule: '', spaces: ['accept-off', 'voted-off'], votingDeadlineHours: 24,
        createdAt: '2026-01-01T00:00:00.000Z', pendingRounds: [],
        members: [{ instanceId: P1, label: 'Peer', url: 'https://a1.example', tokenHash: 'h', direction: 'both' }],
        rdfBaseConflicts: { 'accept-off': { held: { base: OLD.base, vocab: OLD.vocab, epoch: 0 },
          offered: [{ networkId: 'net', memberId: P1, base: NEW, vocab: `${NEW}vocab/`, epoch: 1 }] } },
      }],
    });
    const { col } = await import('../../server/dist/db/mongo.js');
    const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
    edgesOf = (id) => col(spaceCollection(id, 'edges'));
    for (const id of Object.keys(SPACES)) {
      await edgesOf(id).insertMany(EDGES.map(([label, n], i) => ({ _id: `e${i}-${n}`, from: `a${i}`, to: `b${i}`, label })));
    }
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  const stored = async (id) => (await edgesOf(id).find({}).sort({ _id: 1 }).toArray());
  const switchedOff = (body) => (body?.warnings ?? []).filter(w => w?.code === 'rdf_switched_off');

  /** The row every door's answer carries, and the state it leaves: asserted the same way for each. */
  async function holds(id, out, { status = 200, off = true, edgeAllowlist = false } = {}) {
    assert.equal(out.status, status, `${id}: ${out.text.slice(0, 400)}`);
    const rows = switchedOff(out.body);
    assert.equal(rows.length, 1, `${id}: the answer carries no rdf_switched_off warning: ${out.text.slice(0, 400)}`);
    const [row] = rows;
    assert.deepEqual(row.declarations, ['entity:Cat.subTypeOf'], `${id}: the declarations are not named`);
    assert.deepEqual(row.storedEdges, { sameAs: 2, differentFrom: 1 }, `${id}: the stored fixed edges are not counted per label`);
    assert.equal(row.counted, true);
    assert.equal(row.edgeAllowlist === true, edgeAllowlist, `${id}: edgeAllowlist is ${row.edgeAllowlist}`);
    assert.equal(typeof row.message, 'string');
    assert.match(row.message, /nothing is deleted/i);
    if (off) assert.equal(inst.heldMeta(id).rdf?.enabled, false, `${id}: RDF is still on`);
    assert.deepEqual(inst.heldMeta(id).typeSchemas.entity, RELATED.entity, `${id}: the declarations were changed`);
  }

  it('REST PATCH: applied, with the warning, and the edges untouched', async () => {
    const before_ = await stored('patch-off');
    await holds('patch-off', await inst.doors['space-patch']('patch-off', { rdf: { enabled: false } }));
    assert.deepEqual(await stored('patch-off'), before_, 'the switch-off rewrote the stored edges');
  });

  it('MCP schema_update: applied, with the warning, and the allowlist named', async () => {
    const before_ = await stored('mcp-off');
    const out = await inst.doors['mcp-schema-update']('mcp-off', { rdf: { enabled: false } });
    await holds('mcp-off', out, { edgeAllowlist: true });
    assert.match(out.text, /Warning: .*nothing is deleted/i, 'the tool\'s text does not say the warning');
    assert.deepEqual(await stored('mcp-off'), before_);
  });

  it('an accepted offer that switches off: applied at the offered base, with the warning', async () => {
    const out = await inst.doors['space-patch']('accept-off', { rdf: { enabled: false, base: NEW, rebase: true } });
    await holds('accept-off', out);
    assert.equal(inst.heldMeta('accept-off').rdf?.base, NEW, 'the offer was not taken');
  });

  it('the 202 of a voted network: the round is open, and its answer already carries the warning', async () => {
    const out = await inst.doors['space-patch']('voted-off', { rdf: { enabled: false } });
    await holds('voted-off', out, { status: 202, off: false });
    assert.equal(out.body?.status, 'vote_pending', out.text.slice(0, 300));
  });
});
