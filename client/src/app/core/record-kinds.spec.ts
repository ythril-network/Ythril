/**
 * The one list of record kinds (bundle-443, design D-F5): the four kinds the cloud, the relations and the Data model scene all name, in the
 * server's `REF_KINDS` order, and the i18n key of each kind's word. The list grew from `record-relations.ts`'s private `END_KINDS`; every surface
 * reads it from here, so a fifth kind or a renamed word is one edit.
 *
 * Each case is a clause of the contract's kinds module: the four kinds in order, an entity's word key `brain.tab.entities` (the Brain tab's own
 * word, not "Types", which is the entity-type menu), every kind's key a word the three languages hold, and the relations' end kind reading the
 * same list.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RECORD_KINDS, kindWordKey } from './graph-cloud/record-kinds';
import { relationEndKind } from './record-relations';

/** The i18n files, flat `key: text` objects, read relative to the working directory `client/` as `graph-cloud-palette.spec.ts` reads `styles.scss`. */
const LANGUAGES = ['en', 'de', 'pl'] as const;
const words = (language: string): Record<string, string> => JSON.parse(readFileSync(`public/assets/i18n/${language}.json`, 'utf8')) as Record<string, string>;

describe('the record kinds', () => {
  it('are the four kinds the server names, in its order: entity, fact, chrono, file', () => {
    expect([...RECORD_KINDS]).toEqual(['entity', 'fact', 'chrono', 'file']);
  });

  it('give an entity the Brain tab\'s word, brain.tab.entities', () => {
    expect(kindWordKey('entity')).toBe('brain.tab.entities');
  });

  it('give every kind its own key, and every key is a word that English, German and Polish all hold', () => {
    const keys = RECORD_KINDS.map((k) => kindWordKey(k));
    expect(new Set(keys).size, 'one key per kind').toBe(RECORD_KINDS.length);
    for (const language of LANGUAGES) {
      const text = words(language);
      for (const key of keys) {
        expect(typeof text[key], `${language} has a word for ${key}`).toBe('string');
        expect(text[key].trim(), `${language}: ${key} is not empty`).not.toBe('');
      }
    }
  });

  it('are the kinds a relation\'s end can name: each is read back as itself, and anything else as an entity', () => {
    for (const kind of RECORD_KINDS) expect(relationEndKind(kind), kind).toBe(kind);
    expect(relationEndKind('memory')).toBe('entity');
    expect(relationEndKind(undefined)).toBe('entity');
  });
});
