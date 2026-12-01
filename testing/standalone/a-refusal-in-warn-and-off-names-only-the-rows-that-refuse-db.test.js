/**
 * A refusal in `warn` or `off` names only the rows that refuse, in every list, on every door (Q-993, bundle-389 review F4).
 *
 * ## What it prevents
 *
 * In `warn` and `off` only a companion key that breaks the naming rule refuses a write (the every-mode class). The refusal's `introduced`
 * was cut to those rows, but `preExisting` and `violations` still held every row the validator found, so an `off` refusal for
 * `label@english` also named `type@properties.weight`: a wrong type the space deliberately does not judge. The merge door filtered all
 * three lists; the record doors did not. One renderer (`SchemaViolationError.toStructured`) now cuts all three, so no door can differ.
 *
 * The codes are the schema package's every-mode class, written out here on purpose: a list derived from the server would agree with the
 * server whatever it did.
 *
 * Run: node --test testing/standalone/a-refusal-in-warn-and-off-names-only-the-rows-that-refuse-db.test.js   (needs a harness database and a build of schema/ and server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { BUILDERS, openCompanionKeyDoors } from './_companion-key-doors.mjs';

const skip = await mongoSkipReason();
const EVERY_MODE = new Set(['language_tag_invalid', 'companion_kind_mismatch', 'language_repeated', 'unit_unknown', 'unit_not_convertible']);
const NOT_EVERY_MODE = ['weight'];
const MODES = ['warn', 'off'];
// The single-record doors: their body carries the three lists (a bulk row's drops `violations`, and is derived from the same renderer).
const SINGLE = Object.entries(BUILDERS).filter(([name]) => !name.includes('bulk'));

let d;
before(async () => { if (!skip) d = await openCompanionKeyDoors({ suite: 'refusalrows' }); });
after(async () => { await d?.close(); });
// A stored wrong-typed `weight`: the space does not judge it (warn reports it, off says nothing), and it is not what refuses.
beforeEach(async () => { if (!skip) for (const mode of MODES) await d.fresh(mode, { note: 'n', weight: 'heavy' }); });

describe('a refusal in warn and off lists only every-mode rows in introduced, preExisting and violations', { skip }, () => {
  for (const [name, door] of SINGLE) {
    for (const mode of MODES) {
      it(`${name} ${mode}`, async () => {
        const sent = door.verb === 'update' ? { 'label@english': 'e' } : { 'label@english': 'e', weight: 'heavy' };
        const a = await door.send(d, mode, sent, `${name}-${mode}-rows`);
        assert.equal(a.refused, true, a.text.slice(0, 300));
        assert.ok(a.body && Array.isArray(a.body.introduced), a.text.slice(0, 300));
        for (const list of ['introduced', 'preExisting', 'violations']) {
          const rows = a.body[list] ?? [];
          for (const row of rows) {
            assert.ok(EVERY_MODE.has(row.code), `${list} names ${row.code} on ${row.field}, a row ${mode} does not refuse for: ${a.text.slice(0, 400)}`);
            assert.ok(!NOT_EVERY_MODE.some(p => row.field === `properties.${p}`), `${list} names ${row.field}`);
          }
        }
        assert.ok(a.body.introduced.some(r => r.code === 'language_tag_invalid'), JSON.stringify(a.body.introduced));
        // The sentence says the same: it names the refusing row and not the wrong-typed one.
        assert.doesNotMatch(String(a.body.message), /weight/);
      });
    }
  }
});
