/**
 * A fact saved onto a stored fact by its id, with no `type`, is merged under the stored fact's type (Q-994, bundle-389 review F2).
 *
 * ## What it prevents
 *
 * `planFact` read the type schema from the INPUT's `type` only, so a converge that named an id and no type merged with no type rule: a
 * write of `label@DE` beside a stored `label@de` stored both keys (the classifier judged with the stored type and passed, even in `strict`,
 * and the stored record then broke `language_repeated`). The type the record is LEFT with is the input's, else the stored one's.
 *
 * The other planners are not affected: the type of an entity (`EntityInput.type`) and of a chrono entry (`ChronoFields.type`) is required in
 * their input and an edge's schema key is its label, so none of them can be left with a type only the stored record names.
 *
 * Run: node --test testing/standalone/a-fact-save-without-a-type-reads-the-stored-type-db.test.js   (needs a harness database and a build of schema/ and server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { MODES, spaceOf, IDS, openCompanionKeyDoors } from './_companion-key-doors.mjs';

const skip = await mongoSkipReason();

let d;
before(async () => { if (!skip) d = await openCompanionKeyDoors({ suite: 'factnotype' }); });
after(async () => { await d?.close(); });
beforeEach(async () => { if (!skip) for (const mode of MODES) await d.fresh(mode, { note: 'n', 'label@de': 'alt', 'label@fr': 'chaise' }); });

const DOORS = {
  'MCP save_fact': (mode, properties) => d.mcp('save_fact', { space: spaceOf(mode), id: IDS.fact, fact: 'Seeded spec', properties, checkDuplicates: false }),
  'MCP save_bulk': (mode, properties) => d.mcp('save_bulk', { space: spaceOf(mode), facts: [{ id: IDS.fact, fact: 'Seeded spec', properties }] }),
  'REST bulk': (mode, properties) => d.rest('POST', `/api/brain/spaces/${spaceOf(mode)}/bulk`, { facts: [{ id: IDS.fact, fact: 'Seeded spec', properties }] }),
};

describe('a converge with no type merges under the stored fact\'s type', { skip }, () => {
  for (const [name, save] of Object.entries(DOORS)) {
    for (const mode of MODES) {
      it(`${name} ${mode}: label@DE replaces the stored label@de`, async () => {
        const a = await save(mode, { 'label@DE': 'neu' });
        const rec = await d.stored(mode, 'fact');
        assert.equal(rec.properties['label@de'], 'neu', `${a.text.slice(0, 300)} / ${JSON.stringify(rec.properties)}`);
        assert.equal(Object.hasOwn(rec.properties, 'label@DE'), false, `two spellings of one language: ${JSON.stringify(rec.properties)}`);
        assert.equal(rec.properties['label@fr'], 'chaise');
      });
    }
  }
});
