/**
 * The warning of an RDF switch tells a caller who may not read the space's records nothing of what the records hold (Q-1069 review, La).
 *
 * ## What it prevents
 *
 * `nameEdges: false` left the count out of the row, but the row itself still told: it was not sent at all when the space used nothing of RDF
 * (no declaration, no fixed edge), so its presence said that edges are stored, and its sentence said "the edges stored under the fixed labels
 * are kept". A caller below the records area then read from the answer whether `sameAs` / `differentFrom` edges exist. For that caller the
 * answer is the same whatever the store holds: the switch's effect in general words ("any edges"), and the row always.
 *
 * ## What holds
 *
 * - With `nameEdges: false`, a store with fixed edges and one with none answer the same row, field by field and word by word.
 * - With `nameEdges` true or absent, a space that uses nothing of RDF is still no row, and a count is still named.
 *
 * Run: node --test testing/standalone/a-switch-warning-tells-a-caller-who-may-not-read-records-nothing-of-them.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let schema;
before(async () => { schema = await import('../../schema/dist/internal.js'); });

const NONE = { sameAs: 0, differentFrom: 0 };
const SOME = { sameAs: 2, differentFrom: 1 };

describe('a caller who may not read records is told nothing of them by the switch warning', () => {
  for (const direction of ['off', 'on']) {
    for (const declarations of [[], ['entity:Cat.subTypeOf']]) {
      it(`${direction}, ${declarations.length} declaration(s): the row is the same with edges stored and with none`, () => {
        const row = (use) => schema.rdfSwitchWarning(direction, { declarations, nameEdges: false, edgeAllowlist: false, ...use }, 'zoo');
        const withEdges = row({ storedEdges: SOME, counted: true });
        const withNone = row({ storedEdges: NONE, counted: true });
        assert.notEqual(withEdges, null, 'no row for a space that stores edges');
        assert.notEqual(withNone, null, 'no row for a space that stores none: the row\'s presence tells');
        assert.deepEqual(withNone, withEdges, 'the row differs with what the store holds');
        assert.equal(withEdges.storedEdges, undefined, 'a count was named');
        assert.doesNotMatch(withEdges.message, /\d+ (sameAs|differentFrom) edge/);
      });
    }
  }

  it('the switch-off sentence says what happens to edges under the fixed labels in general words, never that there are some', () => {
    const { message } = schema.rdfSwitchWarning('off', { declarations: [], storedEdges: NONE, counted: true, nameEdges: false }, 'zoo');
    assert.match(message, /any edges/);
    assert.doesNotMatch(message, /the edges stored/);
  });

  it('a caller who may read records is unchanged: no row for a space that uses nothing of RDF, and the count is named', () => {
    assert.equal(schema.rdfSwitchWarning('off', { declarations: [], storedEdges: NONE, counted: true }, 'zoo'), null);
    assert.deepEqual(schema.rdfSwitchWarning('off', { declarations: [], storedEdges: SOME, counted: true }, 'zoo').storedEdges, SOME);
  });
});
