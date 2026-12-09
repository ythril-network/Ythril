/**
 * A triple index form key is made once per meta object and UCUM table (Q-961, slice S13i, change 1; `server/src/rdf/triple-index/store.ts`
 * `formKeyOf`).
 *
 * ## The rule
 *
 * `formKeyOf(meta)` is a canonical hash of the whole meta (0.7 ms on a BSBM-shaped one), asked by every index verdict, the star path's
 * verdict mirror and the follower. It is made once per meta object and table version and handed back after:
 *
 *  1. ten asks of one object make one key;
 *  2. a new object of the same content makes it again and gives the same key; a changed object gives another key;
 *  3. another UCUM table gives another key for the same object, and the default table's key is still the default's after it.
 *
 * ## Seen red
 *
 * On 7007b6bb2: `store.js` exports no `formKeyStats` (nothing counts the keys made). Mutation once it does: the memo not keyed by the
 * table (rule 3: the default's key is handed back for another table).
 *
 * Run: node --test testing/standalone/a-form-key-is-made-once-per-meta-object.test.js (a prior `npm run build:server`).
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { loadDistModule, needModule } from './_load-dist-module.mjs';

let store;
const meta = () => ({ rdf: { enabled: true, base: 'https://s13i.example.org/form/' }, typeSchemas: { entity: { Person: { propertySchemas: { age: { type: 'number' } } } } } });

describe('a form key is made once per meta object', () => {
  before(async () => {
    store = needModule(await loadDistModule('../../server/dist/rdf/triple-index/store.js', import.meta.url), ['formKeyOf', 'formKeyStats'], 'the form key memo');
  });

  it('ten asks of one object make one key; a new object makes it again, equal content the same key, changed content another', () => {
    const m = meta();
    const was = store.formKeyStats().made;
    const first = store.formKeyOf(m);
    for (let i = 0; i < 9; i++) assert.equal(store.formKeyOf(m), first);
    assert.equal(store.formKeyStats().made - was, 1, 'ten asks of one meta object made one key');
    assert.equal(store.formKeyOf(meta()), first, 'equal content, equal key');
    assert.equal(store.formKeyStats().made - was, 2, 'a new meta object is hashed again');
    const changed = { ...meta(), typeSchemas: { entity: { Person: {} } } };
    assert.notEqual(store.formKeyOf(changed), first, 'changed content, another key');
  });

  it('another UCUM table gives another key for the same object, and the default table keeps its own', () => {
    const m = meta();
    const ours = store.formKeyOf(m);
    const other = store.formKeyOf(m, 's13i-other-table');
    assert.notEqual(other, ours, 'another table gave the default table\'s key');
    assert.equal(store.formKeyOf(m), ours, 'the default table\'s key after another table was asked');
    assert.equal(store.formKeyOf(m, 's13i-other-table'), other);
  });
});
