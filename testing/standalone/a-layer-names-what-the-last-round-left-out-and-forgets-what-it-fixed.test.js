/**
 * The names a network layer lists as unread follow the rounds stored on it: a round's own names are never cut for the held ones, and a name a round
 * has fixed is dropped (`Q-765`, `Q-775`; bundle-276 fix round 6, K4).
 *
 * ## The rule
 *
 * `layerUnreadAfter` replaces the layer's whole list at every store. It put the held names first and cut at `MAX_UNKNOWN_NAMES`, so
 *
 * - with a full list, a round that brought a contradiction had its name cut: the layer left the declaration out and did not say so;
 * - a later round that fixed a declaration (re-declared the type clean) left the name in until the next pull: a stale line.
 *
 * Now the round's own names come first, a held name whose type the round carries again (and does not name again) is dropped, then the list is cut.
 *
 * ## The rows
 *
 * - FULL LIST: fifty held names and a round that brings a contradiction: the round's name is in the list.
 * - FIXED: a held `edge:knows.symmetric`, and a round that re-declares `knows` clean: the list no longer names it.
 * - STILL BAD: a round that re-declares `knows` with the contradiction again names it once.
 * - KEPT: a held name of a type the round does not carry stays, and so does a held top-level key this release does not know.
 * - The list is still cut at the bound.
 *
 * Run: node --test testing/standalone/a-layer-names-what-the-last-round-left-out-and-forgets-what-it-fixed.test.js   (after `npm run build --workspace=server`)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let parseMetaRound, layerUnreadAfter, MAX_UNKNOWN_NAMES;

const round = (edge) => ({ pendingMeta: { typeSchemas: { edge } }, metaChangedFields: ['typeSchemas'], baseMetaVersion: 3, metaBase: {} });
const CONTRADICTING = round({ knows: { inverseOf: 'known', symmetric: true } });
const CLEAN = round({ knows: { inverseOf: 'known' } });
const NAMED = 'edge:knows.symmetric';

function unreadAfter(held, r, base = { version: 3 }) {
  const parsed = parseMetaRound(base, r);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return layerUnreadAfter(held, parsed, r);
}

describe('a layer names what the last round left out and forgets what that round fixed', () => {
  before(async () => {
    ({ parseMetaRound, layerUnreadAfter } = await import('../../server/dist/sync/meta-round-merge.js'));
    ({ MAX_UNKNOWN_NAMES } = await import('../../server/dist/spaces/meta-fields.js'));
  });

  it('a full list keeps the name of the contradiction the round brings', () => {
    const held = Array.from({ length: MAX_UNKNOWN_NAMES }, (_, i) => `typeSchemas.entity.T${i}.zz`);
    const out = unreadAfter(held, CONTRADICTING);
    assert.ok(out.includes(NAMED), `the round's own name was cut for held ones: ${JSON.stringify(out.slice(0, 5))}...`);
    assert.equal(out.length, MAX_UNKNOWN_NAMES, 'the list is not cut at the bound');
  });

  it('a held name the round now carries clean is dropped', () => {
    const out = unreadAfter([NAMED, 'zzTopLevelKey'], CLEAN);
    assert.deepEqual(out, ['zzTopLevelKey'], `a name the round fixed stayed: ${JSON.stringify(out)}`);
  });

  it('a held unknown key inside a type the round re-declares is dropped as well', () => {
    const out = unreadAfter(['typeSchemas.edge.knows.zzFuture'], CLEAN);
    assert.deepEqual(out, [], JSON.stringify(out));
  });

  it('a round that still contradicts names it once', () => {
    const out = unreadAfter([NAMED], CONTRADICTING);
    assert.deepEqual(out, [NAMED]);
  });

  it('a held name of a type the round does not carry stays', () => {
    const out = unreadAfter([NAMED, 'edge:other.symmetric', 'typeSchemas.entity.Person.zz'], round({ likes: {} }));
    assert.deepEqual(out, [NAMED, 'edge:other.symmetric', 'typeSchemas.entity.Person.zz']);
  });
});
