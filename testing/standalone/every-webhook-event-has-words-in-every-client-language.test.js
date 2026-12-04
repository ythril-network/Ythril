/**
 * Every event of the webhook catalogue, every group and every kind has its words in every language the client ships (Q-149).
 *
 * ## The defect it prevents
 *
 * The Settings page builds its event picker, its slot strip and their tooltips from the server's catalogue
 * (`GET /api/admin/webhooks/events`), and shows each event by its name and description in the reader's language. The catalogue is the
 * one list of events (Q-147): an event added there reaches the page at once, and without its words the page would show a raw key
 * (`webhooks.eventName.sync.cycle.failed`) or English text in a German or Polish page.
 *
 * ## The rule
 *
 * Derived from the catalogue the server serves and from the language files the client ships, never listed here: for every catalogue
 * row, `webhooks.eventName.<id>` and `webhooks.eventDesc.<id>` are non-empty in every `client/public/assets/i18n/*.json`, and in every
 * language other than English differ from the English text; likewise `webhooks.eventGroup.<group>` for every group and
 * `webhooks.eventKind.<kind>` for every kind a row carries. A language file added later is covered without editing this file.
 *
 * Run: node --test testing/standalone/every-webhook-event-has-words-in-every-client-language.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const I18N = 'client/public/assets/i18n';
const LANGS = readdirSync(I18N).filter(f => /^[a-z]{2}\.json$/.test(f)).map(f => f.slice(0, -'.json'.length));
const dict = Object.fromEntries(LANGS.map(l => [l, JSON.parse(readFileSync(join(I18N, `${l}.json`), 'utf8'))]));

let catalogue, groups;
before(async () => {
  ({ WEBHOOK_EVENT_CATALOGUE: catalogue, WEBHOOK_EVENT_GROUPS: groups } = await import('../../server/dist/webhooks/event-catalogue.js'));
});

/** The keys with no words, or with the English words, in each language other than English, as sentences. */
function gaps(keys) {
  const out = [];
  for (const lang of LANGS) {
    for (const key of keys) {
      const text = dict[lang][key];
      if (typeof text !== 'string' || text.trim() === '') out.push(`${lang}.json has no ${key}`);
      else if (lang !== 'en' && text === dict.en[key]) out.push(`${lang}.json gives ${key} the English text "${text}"`);
    }
  }
  return out;
}

describe('every webhook event has its words in every client language', () => {
  it('reads the client languages and the catalogue', () => {
    assert.ok(LANGS.includes('en') && LANGS.length > 1, `found the languages ${LANGS.join(', ')}: the gate would compare nothing`);
    assert.ok(catalogue.length > 0, 'the catalogue is empty: the gate would pass on nothing');
  });

  it('every catalogue event has a name and a description in every language', () => {
    const keys = catalogue.flatMap(r => [`webhooks.eventName.${r.id}`, `webhooks.eventDesc.${r.id}`]);
    assert.deepEqual(gaps(keys), []);
  });

  it('every group and every kind the catalogue uses has its words in every language', () => {
    const keys = [
      ...groups.map(g => `webhooks.eventGroup.${g.id}`),
      ...[...new Set(catalogue.map(r => r.kind))].map(k => `webhooks.eventKind.${k}`),
    ];
    assert.deepEqual(gaps(keys), []);
  });

  it('flags an event the files lack, and one given the English words', () => {
    const planted = { ...dict };
    try {
      dict.de = { ...dict.de, 'webhooks.eventName.planted.event': dict.en['webhooks.title'] };
      const found = gaps(['webhooks.eventName.planted.event']);
      assert.ok(found.some(s => s.startsWith('en.json has no')), `an event with no English words passed: ${found.join('; ')}`);
      assert.ok(found.some(s => s.startsWith('pl.json has no')), `an event with no Polish words passed: ${found.join('; ')}`);
      dict.en = { ...dict.en, 'webhooks.eventName.planted.event': dict.en['webhooks.title'] };
      assert.ok(gaps(['webhooks.eventName.planted.event']).some(s => s.includes('de.json gives')), 'German words equal to the English passed');
    } finally {
      Object.assign(dict, planted);
    }
  });
});
