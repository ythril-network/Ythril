/**
 * A `lang` read gives one language under the plain key, falls back as stated, and says which it gave (Q-998): the pure half.
 *
 * ## The defect it closes
 *
 * A property marked `carries: { kind: 'languages' }` stores each language under a companion key (`label@de`). A reader wanting German had
 * to pick those keys apart itself, with its own idea of how `de-AT` falls back to `de` and what to answer when German is missing.
 *
 * ## What this pins
 *
 *  - `lookupLanguage`: RFC 4647 section 3.4 lookup over canonical tags: `de-AT` falls back to `de`, never widens (`de` does not pick
 *    `de-CH`), passes a singleton with its subtag (`de-x-foo` gives `de`), ignores a stored direction for matching.
 *  - `inLanguage`: the five cases of the fallback (asked language, plain value, first tag in canonical order, plain only), the direction
 *    reported in `languages`, an unmarked property's `@` keys and a quantity's `@unit` left as stored, `languages: {}` on a record of no
 *    marked property, and the record itself (the same object) when no language is asked.
 *  - `readLangAsk`: `*` and an invalid tag are refused with the tag reader's sentence.
 *  - `projectionForLanguageRead`: the store read takes `properties` whole and the type key, and the finish applies the caller's projection
 *    after the choice, so `{"properties.label": 1}` still answers German.
 *  - `languages` is refused as a write field by name, with the sentence that says how to write a language.
 *
 * Run: npm run build:server && node --test testing/standalone/a-lang-read-answers-in-one-language.test.js
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

const META = { typeSchemas: { entity: { Thing: { propertySchemas: {
  label: { type: 'string', carries: { kind: 'languages' } },
  weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } },
} } } } };

let lr, retired;
/** A module this change adds, or a stand-in whose every export fails naming the missing module, so the other cases still run. */
const added = (path) => import(path).catch(err => new Proxy({}, { get: (_, k) => k === 'then' ? undefined : () => assert.fail(`${path} has no ${String(k)}: ${err.message}`) }));
before(async () => {
  lr = await added('../../server/dist/brain/language-read.js');
  retired = await import('../../server/dist/brain/retired-write-fields.js');
});

const thing = (properties) => ({ _id: 'x', type: 'Thing', name: 'x', properties });
const ask = (tag) => { const r = lr.readLangAsk({ lang: tag }); assert.ok(!('error' in r), r.error); return r.ask; };

describe('RFC 4647 lookup over the stored tags', () => {
  it('falls back by truncation, never widens, passes a singleton, and reads a tag in any case', () => {
    assert.equal(lr.lookupLanguage(ask('de-AT'), ['de', 'fr']), 'de');
    assert.equal(lr.lookupLanguage(ask('de'), ['de-CH', 'fr']), undefined);
    assert.equal(lr.lookupLanguage(ask('de-x-foo'), ['de']), 'de');
    assert.equal(lr.lookupLanguage(ask('DE-at'), ['de-AT']), 'de-AT');
  });
});

describe('inLanguage chooses one language per marked property', () => {
  it('the asked language is answered under the plain key, the other companions removed, languages names it', () => {
    const r = lr.inLanguage(thing({ label: 'Chair', 'label@de': 'Stuhl', 'label@fr': 'Chaise' }), 'entity', META, ask('de'));
    assert.deepEqual(r.properties, { label: 'Stuhl' });
    assert.deepEqual(r.languages, { label: 'de' });
  });
  it('de-AT falls back to de', () => {
    assert.equal(lr.inLanguage(thing({ label: 'Chair', 'label@de': 'Stuhl' }), 'entity', META, ask('de-AT')).properties.label, 'Stuhl');
  });
  it('a language not stored answers the plain value and null', () => {
    const r = lr.inLanguage(thing({ label: 'Chair', 'label@fr': 'Chaise' }), 'entity', META, ask('de'));
    assert.deepEqual(r.properties, { label: 'Chair' });
    assert.deepEqual(r.languages, { label: null });
  });
  it('no plain value: the first tag in canonical order', () => {
    const r = lr.inLanguage(thing({ 'label@fr': 'Chaise', 'label@en-gb': 'Chair' }), 'entity', META, ask('de'));
    assert.deepEqual(r.properties, { label: 'Chair' });
    assert.deepEqual(r.languages, { label: 'en-GB' });
  });
  it('only the plain value: the plain value and null', () => {
    assert.deepEqual(lr.inLanguage(thing({ label: 'Chair' }), 'entity', META, ask('de')).languages, { label: null });
  });
  it('de asked with only de-CH stored answers the plain value: lookup does not widen', () => {
    const r = lr.inLanguage(thing({ label: 'Chair', 'label@de-CH': 'Stuehl' }), 'entity', META, ask('de'));
    assert.deepEqual(r.properties, { label: 'Chair' });
    assert.deepEqual(r.languages, { label: null });
  });
  it('a stored direction matches its language and is reported', () => {
    const r = lr.inLanguage(thing({ label: 'Chair', 'label@ar--rtl': 'كرسي' }), 'entity', META, ask('ar'));
    assert.equal(r.properties.label, 'كرسي');
    assert.deepEqual(r.languages, { label: 'ar--rtl' });
  });
  it('an unmarked property\'s @ keys and a quantity\'s unit stay as stored', () => {
    const r = lr.inLanguage(thing({ label: 'Chair', 'note@de': 'Notiz', weight: 3, 'weight@unit': 'g' }), 'entity', META, ask('de'));
    assert.deepEqual(r.properties, { label: 'Chair', 'note@de': 'Notiz', weight: 3, 'weight@unit': 'g' });
  });
  it('a record of no marked property carries languages: {}', () => {
    assert.deepEqual(lr.inLanguage({ _id: 'y', type: 'Other', properties: { a: 1 } }, 'entity', META, ask('de')).languages, {});
  });
  it('two marked properties each answer for themselves, and no spelling of a language of either is left', () => {
    const marked = { type: 'string', carries: { kind: 'languages' } };
    const meta = { typeSchemas: { entity: { Thing: { propertySchemas: { label: marked, note: marked } } } } };
    const r = lr.inLanguage(thing({ label: 'Chair', 'label@DE': 'Stuhl', 'label@de--ltr': 'Sessel', note: 'old', 'note@fr': 'vieux' }), 'entity', meta, ask('de'));
    assert.deepEqual(r.properties, { label: 'Stuhl', note: 'old' });
    assert.deepEqual(r.languages, { label: 'de', note: null });
  });
  it('reads no stored key again for a further marked property', () => {
    /** How often the type's declarations are read to answer one record of 60 languages when its type marks `count` properties. */
    const readsWith = (count) => {
      const marked = Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${i}`, { type: 'string', carries: { kind: 'languages' } }]));
      const type = { reads: 0, get propertySchemas() { this.reads += 1; return marked; } };
      const stored = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`p0@de-x-l${i}`, 'v']));
      const r = lr.inLanguage(thing(stored), 'entity', { typeSchemas: { entity: { Thing: type } } }, ask('de-x-l7'));
      assert.deepEqual(r.properties, { p0: 'v' });
      assert.ok(type.reads >= 60, 'the type was not asked about each key, so this case proves nothing');
      return type.reads;
    };
    const [one, twenty] = [readsWith(1), readsWith(20)];
    assert.ok(twenty < 2 * one, `${twenty} reads with 20 marked properties, ${one} with one`);
  });
  it('without an ask the record is returned itself', () => {
    const rec = thing({ label: 'Chair', 'label@de': 'Stuhl' });
    assert.equal(lr.inLanguage(rec, 'entity', META, undefined), rec);
  });
});

describe('the ask and the projection', () => {
  it('* and an invalid tag are refused with the tag reader\'s sentence; no lang is no ask', () => {
    for (const bad of ['*', 'xx-invalid-tag-!!']) {
      const r = lr.readLangAsk({ lang: bad });
      assert.ok('error' in r, `${bad} was read`);
      assert.match(r.error, /language tag/i);
    }
    assert.deepEqual(lr.readLangAsk({}), {});
  });
  it('the store read takes properties whole and the type key; the finish projects after the choice', () => {
    const p = lr.projectionForLanguageRead({ 'properties.label': 1 }, 'entity');
    assert.equal(p.read.properties, 1);
    assert.equal(p.read.type, 1);
    const stored = { _id: 'x', type: 'Thing', name: 'x', properties: { label: 'Chair', 'label@de': 'Stuhl', other: 1 } };
    const out = p.finish(stored, META, ask('de'));
    assert.deepEqual(out, { _id: 'x', properties: { label: 'Stuhl' }, languages: { label: 'de' } });
  });
});

describe('languages is a reply field, never written', () => {
  it('a write body with a top-level languages is refused by name, the sentence naming how to write a language', () => {
    const msg = retired.retiredWriteFieldError({ name: 'x', languages: { label: 'de' } });
    assert.ok(msg, 'a body carrying languages was accepted');
    assert.match(msg, /`languages`/);
    assert.match(msg, /<property>@<tag>/);
    assert.equal(retired.retiredWriteFieldHint('languages'), msg);
  });
});
