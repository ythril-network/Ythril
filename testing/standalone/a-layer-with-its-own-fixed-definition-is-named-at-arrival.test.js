/**
 * A network layer that brings its own `sameAs` or `differentFrom` to a member with RDF on is kept as that member's own definition, and the
 * arrival says so by name (Q-769, slice 1 review S1, carried as H1).
 *
 * ## What it prevents
 *
 * RDF fixes the two labels while it is on, and a definition of a space's own is never overwritten by the fixed one (the design). So a layer's
 * `sameAs` is kept silently, and the label then reads as the layer says it, not as RDF fixes it: a change of meaning nobody was told of. The
 * arrival names the label and the layer's source in one warning line. A layer without an own fixed definition says nothing of the kind, and a
 * member with RDF off, which fixes nothing, says nothing either.
 *
 * Mutation: the warning removed from `takeNetworkLayer` (`server/src/sync/space-meta-pull.ts`) turns the first row red.
 *
 * Run: node --test testing/standalone/a-layer-with-its-own-fixed-definition-is-named-at-arrival.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { P1 } from './_vote-round-sites.mjs';

const dir = tempInstanceDir('ythril-layer-own-fixed-');
const NET = '77777777-7777-4777-8777-777777777777';
const BASE = 'https://zoo.example/data/';
const meta = (rdf) => ({ validationMode: 'strict', ...(rdf ? { rdf: { enabled: true, base: BASE } } : {}), typeSchemas: { entity: { Animal: {} } } });

let inst, pull, log;
before(async () => {
  inst = await bootSchemaInstance(dir, { spaces: [
    { id: 'general', label: 'General', builtIn: true, folders: [] },
    { id: 'zoo', label: 'Zoo', folders: [], meta: meta(true) },
    { id: 'plain', label: 'Plain', folders: [], meta: meta(false) },
  ] });
  pull = await import('../../server/dist/sync/space-meta-pull.js');
  ({ log } = await import('../../server/dist/util/log.js'));
});
after(() => inst?.close());

/** The warnings `takeNetworkLayer` says while it takes `layer` for `spaceId`. */
function warningsOf(spaceId, layer) {
  inst.reset();
  const cfg = inst.loader.getConfig();
  cfg.networks.splice(0, cfg.networks.length, {
    id: NET, label: 'Net', type: 'closed', origin: 'joined', syncSchedule: '', spaces: [spaceId], votingDeadlineHours: 24,
    createdAt: '2026-01-01T00:00:00.000Z', pendingRounds: [],
    members: [{ instanceId: P1, label: 'peer', url: 'https://peer.example', tokenHash: 'h', direction: 'both' }],
  });
  const lines = [];
  const was = log.warn;
  log.warn = (...a) => { lines.push(a.join(' ')); };
  try {
    const taken = pull.takeNetworkLayer(NET, spaceId, structuredClone(layer), 'the peer');
    assert.equal(taken.refused, false, taken.why);
  } finally { log.warn = was; }
  return lines;
}

const OWN = { typeSchemas: { entity: { Animal: {} }, edge: { sameAs: { description: 'the layer\'s own sameAs' } } } };

describe('a layer\'s own fixed definition is named at arrival', () => {
  it('a layer bringing its own sameAs to a member with RDF on gives the named warning line', () => {
    const lines = warningsOf('zoo', OWN).filter(l => l.includes('sameAs'));
    assert.equal(lines.length, 1, `the arrival said: ${JSON.stringify(lines)}`);
    assert.match(lines[0], /Schema for 'zoo' from the peer: defines sameAs of its own/);
    assert.match(lines[0], /kept as the space's own/);
  });

  it('a layer without an own fixed definition says nothing of the kind', () => {
    const lines = warningsOf('zoo', { typeSchemas: { entity: { Animal: {}, Cat: {} } } }).filter(l => l.includes('of its own'));
    assert.deepEqual(lines, []);
  });

  it('a member with RDF off fixes nothing, so it says nothing', () => {
    const lines = warningsOf('plain', OWN).filter(l => l.includes('of its own'));
    assert.deepEqual(lines, []);
  });
});
