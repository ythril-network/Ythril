/**
 * Drive finding DR3: the refusals of type relations at save (`type_relation_refused`) are worded from their causes, in en, de and pl.
 *
 * ## What it prevents
 *
 * The server's English with ids on a screen in German or Polish. The owner's rule for these refusals is that they are always capable and
 * expected: a cycle, a disjointness the hierarchy contradicts, a dangling target or a target of another kind says WHICH type and WHICH
 * other type, in the reader's language, and never a raw id (`entity:Cat.subTypeOf`) nor the field's own name.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rdfRefusalText, isRdfRefusal } from './rdf-refusal';

/** The shipped words of one language, as the translation service gives them (`{{param}}` filled in). */
function wordsOf(lang: string) {
  const dict = JSON.parse(readFileSync(join(process.cwd(), 'public', 'assets', 'i18n', `${lang}.json`), 'utf8')) as Record<string, string>;
  return { translate: (k: string, p: Record<string, unknown> = {}) => (dict[k] ?? `MISSING:${k}`).replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, n: string) => String(p[n] ?? `UNFILLED:${n}`)) };
}

const SERVER_ENGLISH = 'entity "Cat" is on a subTypeOf cycle with "Animal": types that are each other\'s subtypes are one type, so declare equivalentTo instead.';
const refused = (relations: unknown) => ({ status: 422, error: { error: SERVER_ENGLISH, code: 'type_relation_refused', causes: { relations } } });
const FIELD_NAMES = /subTypeOf|equivalentTo|disjointWith|propertySchemas/;
const RAW_PLACE = /\b(?:entity|fact|chrono|edge):\w+\.\w+/;

/** One cause per reason the server gives: the type, its field, the other type; a property conflict names the property in the field. */
const CAUSES: ReadonlyArray<{ reason: string; field: string; kind?: string; withOther?: boolean }> = [
  { reason: 'edge-scoped', field: 'subTypeOf', kind: 'edge', withOther: false },
  { reason: 'rdf-off', field: 'equivalentTo', withOther: false },
  // A type naming itself has no other type: the sentence is about the one.
  { reason: 'self', field: 'subTypeOf', withOther: false },
  { reason: 'missing', field: 'subTypeOf' },
  { reason: 'other-kind', field: 'equivalentTo' },
  { reason: 'cycle', field: 'subTypeOf' },
  { reason: 'disjoint-with-equivalent', field: 'disjointWith' },
  { reason: 'disjoint-with-related', field: 'disjointWith' },
  { reason: 'shared-subtype', field: 'disjointWith' },
  { reason: 'redefined-type', field: 'propertySchemas.legs' },
  { reason: 'redefined-pattern', field: 'propertySchemas.legs' },
  { reason: 'redefined-carries', field: 'propertySchemas.legs' },
  { reason: 'enum-widens', field: 'propertySchemas.legs' },
  { reason: 'enum-empty', field: 'propertySchemas.legs' },
  { reason: 'parents-disagree', field: 'propertySchemas.legs' },
  // Q-1256: about all types of a kind, so it names the one it stands at and no other.
  { reason: 'hierarchy-too-large', field: 'subTypeOf', withOther: false },
];

describe('the type-relation refusal (type_relation_refused) is worded from its causes, in en, de and pl (drive DR3)', () => {
  it('is an RDF-family refusal, so the settings save words it in that family', () => {
    expect(isRdfRefusal(refused([]))).toBe(true);
  });

  it.each(['en', 'de', 'pl'])('%s: each reason names its type and the other type, with no raw id, no field name and no server prose', (lang) => {
    for (const c of CAUSES) {
      const cause = { kind: c.kind ?? 'entity', type: 'Cat', field: c.field, reason: c.reason, ...(c.withOther === false ? {} : { other: 'Animal' }) };
      const shown = rdfRefusalText(wordsOf(lang), refused([cause]));
      const at = `${lang} ${c.reason}: ${shown}`;
      expect(shown, at).toContain('Cat');
      if (c.withOther !== false) expect(shown, at).toContain('Animal');
      if (c.field.startsWith('propertySchemas.')) expect(shown, at).toContain('legs');
      expect(shown, at).not.toMatch(RAW_PLACE);
      expect(shown, at).not.toMatch(FIELD_NAMES);
      expect(shown, at).not.toContain(SERVER_ENGLISH.slice(0, 30));
      expect(shown, at).not.toMatch(/MISSING:|UNFILLED:/);
    }
  });

  it('a cycle is said once per type on it, with the headline of the family first, and the sentences differ by language', () => {
    const ring = [
      { kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'cycle', other: 'Animal' },
      { kind: 'entity', type: 'Animal', field: 'subTypeOf', reason: 'cycle', other: 'Cat' },
    ];
    const [en, de, pl] = ['en', 'de', 'pl'].map(l => rdfRefusalText(wordsOf(l), refused(ring)));
    expect(en.startsWith(wordsOf('en').translate('rdf.refusal.type_relation_refused'))).toBe(true);
    expect(new Set([en, de, pl]).size).toBe(3);
    for (const shown of [en, de, pl]) {
      expect(shown).toContain('Cat');
      expect(shown).toContain('Animal');
      expect(shown).not.toMatch(/MISSING:|UNFILLED:/);
    }
  });

  it('a body with no causes, or a malformed one, still gives the family headline and never throws or prints a raw id', () => {
    for (const relations of [undefined, null, 'x', 7, [], {}, [3, null, 'nodot'], [{ reason: 'unheard-of', type: 'Cat', field: 'subTypeOf' }], [{ reason: 'cycle' }]]) {
      const shown = rdfRefusalText(wordsOf('en'), refused(relations));
      expect(shown).toContain(wordsOf('en').translate('rdf.refusal.type_relation_refused'));
      expect(shown).not.toMatch(/MISSING:|UNFILLED:/);
      expect(shown).not.toMatch(RAW_PLACE);
    }
  });
});
