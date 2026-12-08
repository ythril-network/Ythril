/**
 * The sweep of retired RDF switch offers judges each network by what it changed itself (bundle-276 final review, L3.5).
 *
 * ## What it prevents
 *
 * `sweepRetiredRdfSwitchOffers` kept ONE `changed` flag for the whole config, and dropped a network's empty `rdfBaseConflicts` once `changed`
 * was set. A network swept before it, which changed, then led the sweep to delete the empty map of a later network it had not touched.
 *
 * Run: node --test testing/standalone/a-sweep-of-retired-switch-offers-judges-each-network-alone.test.js   (after the server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const offer = (extra = {}) => ({ networkId: 'n', base: 'https://x.example/', vocab: 'https://x.example/v/', epoch: 0, ...extra });
const held = { base: 'https://x.example/', vocab: 'https://x.example/v/', epoch: 0 };

describe('the sweep of retired switch offers', () => {
  it('a network it did not change keeps its (empty) map, whatever an earlier network lost', async () => {
    const { sweepRetiredRdfSwitchOffers } = await import('../../server/dist/config/retired-rdf-switch-offers.js');
    const config = { networks: [
      { rdfBaseConflicts: { a: { held, offered: [offer({ enabled: false })] } } },
      { rdfBaseConflicts: {} },
    ] };
    assert.equal(sweepRetiredRdfSwitchOffers(config), true);
    assert.equal(config.networks[0].rdfBaseConflicts, undefined, 'the swept network is left with an empty map');
    assert.deepEqual(config.networks[1].rdfBaseConflicts, {}, 'a network the sweep did not touch lost its map');
  });
});
