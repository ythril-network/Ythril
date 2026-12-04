/**
 * The RDF switch is held to the refusal it still has wherever `enabled` changes at a door, whatever path set it (Q-769, slice 1 review F2;
 * Q-1069).
 *
 * ## What it prevents
 *
 * Switching RDF on is refused at a door while the space has its own `sameAs` or `differentFrom` definition (the label would get a second
 * meaning). That refusal was asked where the settings write carries a `meta`. **An accepted offer** (a networked `rdf.rebase` to a base a
 * peer offers) takes `meta` out of the write, so the own-definition check was never asked, and the space switched on beside it (F2).
 *
 * Switching off is no refusal any longer (Q-1069): an accepted offer that switches off is applied with the `rdf_switched_off` warning
 * (`switching-rdf-off-keeps-relations-and-edges-and-warns-db.test.js`), and a network's layer switches at once in both directions
 * (`a-network-layer-switches-rdf-at-once-db.test.js`).
 *
 * ## What holds
 *
 * - An accepted offer that switches on beside an own `sameAs` is refused 422 naming it, and the space, its base and its recorded offer stay
 *   as they were.
 * - An own switch-off that a layer outranks is shown as an own value the space does not run on (S5).
 *
 * Run: node --test testing/standalone/a-switch-of-rdf-is-asked-wherever-enabled-changes-db.test.js   (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { P1 } from './_vote-round-sites.mjs';

const dir = tempInstanceDir('ythril-rdf-switch-paths-');
const skip = await mongoSkipReason();
const OLD = Object.freeze({ enabled: true, base: 'https://old.example.org/ld/notes/', vocab: 'https://old.example.org/ld/notes/vocab/', baseEpoch: 0 });
const OFF = Object.freeze({ ...OLD, enabled: false });
const NEW = 'https://new.example.org/ld/notes/';
const OWN_SAME_AS = Object.freeze({ edge: { sameAs: { description: 'own' } } });
const conflict = (held) => ({ held: { base: held.base, vocab: held.vocab, epoch: 0 },
  offered: [{ networkId: 'net', memberId: P1, base: NEW, vocab: `${NEW}vocab/`, epoch: 1 }] });
const SPACES = { 'accept-on-own-same-as': { rdf: OFF, typeSchemas: OWN_SAME_AS } };

describe('the RDF switch-on is held to its refusal on an accepted offer', { skip }, () => {
  let inst;
  before(async () => {
    await openTestMongo('rdf_switch_paths');
    inst = await bootSchemaInstance(dir, {
      spaces: Object.entries(SPACES).map(([id, meta]) => ({ id, label: id, folders: [], meta: structuredClone(meta) })),
      networks: [{
        id: 'net', label: 'Net', type: 'closed', origin: 'created', syncSchedule: '', spaces: Object.keys(SPACES), votingDeadlineHours: 24,
        createdAt: '2026-01-01T00:00:00.000Z', pendingRounds: [],
        members: [{ instanceId: P1, label: 'Peer', url: 'https://a1.example', tokenHash: 'h', direction: 'both' }],
        rdfBaseConflicts: { 'accept-on-own-same-as': conflict(SPACES['accept-on-own-same-as'].rdf) },
      }],
    });
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  const cfg = () => inst.loader.getConfig();
  const space = (id) => cfg().spaces.find(s => s.id === id);
  const offered = (id) => cfg().networks.find(n => n.id === 'net').rdfBaseConflicts?.[id]?.offered ?? [];

  it('switching on beside an own sameAs is refused 422, naming it, and nothing moves', async () => {
    const out = await inst.doors['space-patch']('accept-on-own-same-as', { rdf: { enabled: true, base: NEW, rebase: true } });
    assert.equal(out.status, 422, `the accept answered ${out.status}: ${out.text}`);
    assert.match(out.text, /sameAs/);
    assert.match(out.text, /fixed definition/);
    assert.deepEqual(space('accept-on-own-same-as').meta.rdf, OFF, 'the accept switched RDF on');
    assert.ok(offered('accept-on-own-same-as').length > 0);
  });

  it('S5: an own switch-off that a layer outranks is shown as an own value the space does not run on (hidden), never silent', async () => {
    const { ownAgainstEffective } = await import('../../server/dist/sync/replicated-meta.js');
    const row = ownAgainstEffective({ rdf: OFF }, [{ networkId: 'net', meta: { rdf: OLD } }]).find(r => r.field === 'rdf');
    assert.ok(row, 'the rdf place is not listed');
    assert.equal(row.hidden, true);
    assert.equal(row.winner, 'net');
    assert.equal(row.effective.enabled, true);
  });
});
