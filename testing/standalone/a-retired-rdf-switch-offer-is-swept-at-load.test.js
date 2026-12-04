/**
 * An RDF switch offer bundle-275 recorded (an offer carrying `enabled` in `rdfBaseConflicts`) is swept from the config at load, and a base
 * conflict beside it is kept (Q-1069, design Q2 (a)).
 *
 * ## What it prevents
 *
 * Bundle-275 was never released, but an instance that ran its main holds switch offers. Q-1069 applies a layer's switch at once and reads no
 * switch offer, so such an offer would read as a BASE conflict at the base the space holds, and every RDF door would answer
 * `409 rdf_base_conflict` for a conflict nobody can see or resolve. The load migration drops each offer carrying `enabled` (and the conflict
 * when none is left), saves the config once, and leaves a real base offer standing.
 *
 * Run: node --test testing/standalone/a-retired-rdf-switch-offer-is-swept-at-load.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tempInstanceDir, bootInstance, removeInstanceDir } from './_vote-round-instance.mjs';
import { P1 } from './_vote-round-sites.mjs';

const dir = tempInstanceDir('ythril-rdf-retired-offer-');
const OLD = Object.freeze({ enabled: true, base: 'https://old.example.org/ld/notes/', vocab: 'https://old.example.org/ld/notes/vocab/', baseEpoch: 0 });
const NEW = 'https://new.example.org/ld/notes/';
const held = { base: OLD.base, vocab: OLD.vocab, epoch: 0 };
const switchOffer = { networkId: 'net', base: OLD.base, vocab: OLD.vocab, epoch: 0, enabled: false };
const baseOffer = { networkId: 'net', memberId: P1, base: NEW, vocab: `${NEW}vocab/`, epoch: 1 };

describe('a retired RDF switch offer is swept at load', () => {
  let loader;
  before(async () => {
    loader = await bootInstance(dir, {
      instanceId: 'aaaaaaaa-0000-4000-8000-000000001069',
      spaces: ['mixed', 'only-switch'].map(id => ({ id, label: id, folders: [], meta: { rdf: OLD } })),
      networks: [{
        id: 'net', label: 'Net', type: 'closed', origin: 'created', syncSchedule: '', spaces: ['mixed', 'only-switch'], votingDeadlineHours: 24,
        createdAt: '2026-01-01T00:00:00.000Z', pendingRounds: [],
        members: [{ instanceId: P1, label: 'Peer', url: 'https://a1.example', tokenHash: 'h', direction: 'both' }],
        rdfBaseConflicts: {
          mixed: { held, offered: [switchOffer, baseOffer] },
          'only-switch': { held, offered: [switchOffer] },
        },
      }],
    });
    await loader.flushConfig();
  });
  after(() => removeInstanceDir(dir));

  const conflicts = () => loader.getConfig().networks.find(n => n.id === 'net').rdfBaseConflicts ?? {};

  it('the offer carrying enabled is gone, and the base offer beside it stays', () => {
    assert.deepEqual(conflicts().mixed?.offered, [baseOffer], `the conflict is ${JSON.stringify(conflicts().mixed)}`);
  });

  it('a conflict left with no offer is dropped, so no RDF door is refused for it', async () => {
    assert.equal(conflicts()['only-switch'], undefined, `the conflict is ${JSON.stringify(conflicts()['only-switch'])}`);
    const { rdfBaseConflictOf } = await import('../../server/dist/spaces/rdf-settle.js');
    assert.equal(rdfBaseConflictOf(loader.getConfig(), 'only-switch'), undefined);
    assert.ok(rdfBaseConflictOf(loader.getConfig(), 'mixed'), 'the base conflict beside the swept offer is not reported');
  });

  it('the sweep is saved, so the file on disk holds no switch offer', () => {
    const onDisk = JSON.parse(fs.readFileSync(process.env['CONFIG_PATH'], 'utf8'));
    const offered = Object.values(onDisk.networks[0].rdfBaseConflicts ?? {}).flatMap(c => c.offered);
    assert.deepEqual(offered.filter(o => 'enabled' in o), [], 'the saved config still holds a switch offer');
  });
});
