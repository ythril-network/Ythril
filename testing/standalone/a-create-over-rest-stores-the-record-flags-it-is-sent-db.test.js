/**
 * A create over REST stores `suppressEmbeddings` and `superseded` on the new record, for a fact, an entity, a chrono entry and an edge,
 * as an edit of the same record stores them (bundle-434, Q-1064).
 *
 * ## Why this is held
 *
 * Both flags are accepted keys of the create (the accepted set is the paired MCP tool's own schema), so the route answers success
 * whatever it does with them. A create that read the key and stored nothing is a caller who believes a record is retired from search, or
 * marked as no longer true, and it is neither: no refusal, no warning, and the first sign is a stale claim ranking in a recall.
 *
 * Each case sends one flag on a create, then reads the STORED document (not the answer's echo). `EMBED_SPACE` is used because its own
 * tier is open, so a stored `true` is the record's own statement and not the space's.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-create-over-rest-stores-the-record-flags-it-is-sent-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, EMBED_SPACE, uniq, door, http_, openUnknownFieldDoors, closeUnknownFieldDoors } from './_unknown-field-doors.mjs';

const base = `/api/brain/spaces/${EMBED_SPACE}`;

/** What each record type's create needs to be well-formed, and where its documents are stored. */
const KINDS = {
  fact: { route: 'facts', coll: 'facts', body: () => ({ fact: uniq('flagged fact') }) },
  entity: { route: 'entities', coll: 'entities', body: () => ({ name: uniq('flagged entity'), type: 'thing' }) },
  chrono: { route: 'chrono', coll: 'chrono', body: () => ({ title: uniq('flagged chrono'), type: 'event', startsAt: '2026-01-01T00:00:00.000Z' }) },
  edge: {
    route: 'edges',
    coll: 'edges',
    body: async () => {
      const mk = async () => (await http_('POST', `${base}/entities`, { name: uniq('end'), type: 'thing' })).body._id;
      return { from: await mk(), to: await mk(), label: uniq('rel').replace(/\s+/g, '-') };
    },
  },
};

describe('a create over REST stores the record flags it is sent (Q-1064)', { skip }, () => {
  before(() => openUnknownFieldDoors('b434-create-flags'));
  after(closeUnknownFieldDoors);

  for (const [kind, k] of Object.entries(KINDS)) {
    for (const flag of ['suppressEmbeddings', 'superseded']) {
      it(`POST ${k.route} with ${flag}: true stores ${flag}: true on the new ${kind}`, async () => {
        const made = await http_('POST', `${base}/${k.route}`, { ...(await k.body()), [flag]: true });
        assert.equal(made.status, 201, `the create answered ${made.status}: ${made.text}`);
        const stored = await door.mongo.col(`${EMBED_SPACE}_${k.coll}`).findOne({ _id: made.body._id });
        assert.ok(stored, 'the created record is not stored');
        assert.equal(stored[flag], true, `the create answered 201 and stored ${flag}=${JSON.stringify(stored[flag])}`);
      });

      it(`POST ${k.route} with ${flag}: false does not store a true ${flag} on the new ${kind}`, async () => {
        const made = await http_('POST', `${base}/${k.route}`, { ...(await k.body()), [flag]: false });
        assert.equal(made.status, 201, `the create answered ${made.status}: ${made.text}`);
        const stored = await door.mongo.col(`${EMBED_SPACE}_${k.coll}`).findOne({ _id: made.body._id });
        assert.notEqual(stored[flag], true);
      });
    }
  }
});
