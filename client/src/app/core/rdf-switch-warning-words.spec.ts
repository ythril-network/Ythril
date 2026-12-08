/**
 * Q-1069: the RDF switch warnings are worded in en, de and pl, from the row's ids, as an expected answer.
 *
 * Switching RDF off is a warning, not a refusal (owner 2026-12-04): the relations and the `sameAs`/`differentFrom` edges stay as plain data,
 * and switching on again warns that what was written while off was not checked. Each sentence is the client's, never the server's English
 * with its ids, and none tells the reader to remove or delete anything first (that was bundle-275's refusal, which is gone).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { switchWarningParts, RDF_SWITCHED_OFF, RDF_SWITCHED_ON } from './rdf-switch-warning-words';

const LANGS = ['en', 'de', 'pl'] as const;
const dictOf = (lang: string) =>
  JSON.parse(readFileSync(join(process.cwd(), 'public', 'assets', 'i18n', `${lang}.json`), 'utf8')) as Record<string, string>;
/** The shipped words of one language, as the translation service gives them (`{{param}}` filled in). */
const wordsOf = (lang: string) => {
  const dict = dictOf(lang);
  return (k: string, p: Record<string, unknown> = {}) =>
    (dict[k] ?? `MISSING:${k}`).replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, n: string) => String(p[n] ?? `UNFILLED:${n}`));
};
const ROW = { declarations: ['entity:Cat.subTypeOf', 'entity:Felis.equivalentTo', 'entity:Cat.disjointWith'], storedEdges: { sameAs: 14, differentFrom: 3 } };
const TARGETS = (_kind: string, type: string, field: string) => (type === 'Cat' && field === 'subTypeOf' ? ['Animal'] : undefined);

describe('the RDF switch warnings, in en, de and pl', () => {
  it('every switchWarning key is in all three languages, and the retired switch-off refusal keys are gone', () => {
    const keys = LANGS.map(l => Object.keys(dictOf(l)).filter(k => k.startsWith('rdf.switchWarning.')).sort());
    expect(keys[0]!.length, 'no switchWarning key in en').toBeGreaterThan(0);
    expect(keys[1]).toEqual(keys[0]);
    expect(keys[2]).toEqual(keys[0]);
    for (const l of LANGS) expect(Object.keys(dictOf(l)).filter(k => k.startsWith('rdf.refusal.switchOff')), l).toEqual([]);
  });

  it.each(LANGS)('%s: the switch-off warning says each relation in words, the edges by count, and never "remove first"', (lang) => {
    const t = wordsOf(lang);
    const parts = switchWarningParts(t, lang, RDF_SWITCHED_OFF, ROW, TARGETS);
    const text = parts.join(' ');
    expect(text).not.toMatch(/MISSING|UNFILLED/);
    expect(text).toContain(t('rdf.switchWarning.off.headline'));
    expect(text).toContain(t('rdf.switchWarning.relation.subTypeOf', { type: 'Cat', targets: 'Animal' }));
    expect(text).toContain(t('rdf.switchWarning.relation.equivalentTo', { type: 'Felis', targets: t('rdf.switchWarning.anotherType') }));
    expect(text).toContain('14');
    expect(text).toContain('sameAs');
    expect(text).not.toContain('entity:Cat.subTypeOf');
    const dict = dictOf(lang);
    const sentences = Object.entries(dict).filter(([k]) => k.startsWith('rdf.switchWarning.')).map(([, v]) => v).join(' ');
    const first = { en: /\bfirst\b/i, de: /\bzuerst\b/i, pl: /\bnajpierw\b/i }[lang];
    expect(sentences, `${lang} still says to clear something first`).not.toMatch(first);
  });

  it.each(LANGS)('%s: the switch-on warning says what was not checked; a row with no count names no edges', (lang) => {
    const t = wordsOf(lang);
    const parts = switchWarningParts(t, lang, RDF_SWITCHED_ON, { declarations: ['entity:Cat.subTypeOf'] });
    expect(parts.join(' ')).toContain(t('rdf.switchWarning.on.headline'));
    expect(parts.join(' ')).not.toContain('sameAs');
    expect(t('rdf.switchWarning.on.check')).not.toMatch(/MISSING/);
  });

  it('a row in a shape the client does not know says the headline alone, and never throws', () => {
    const t = wordsOf('en');
    expect(switchWarningParts(t, 'en', RDF_SWITCHED_OFF, { declarations: [42, 'nonsense'], storedEdges: { sameAs: 'x' } })).toEqual([t('rdf.switchWarning.off.headline')]);
    expect(switchWarningParts(t, 'en', RDF_SWITCHED_OFF, null)).toEqual([t('rdf.switchWarning.off.headline')]);
  });
});

describe('the Polish switch-off headline (Q-1069 review, Lc)', () => {
  it('names RDF as the one that reads, in plain Polish: not the subject-less "przestaje to odczytywać"', () => {
    const headline = wordsOf('pl')('rdf.switchWarning.off.headline');
    expect(headline).not.toContain('przestaje to odczytywać');
    expect(headline).toContain('RDF nie odczytuje');
    expect(headline).toContain('Nic nie zostaje usunięte.');
  });
});
