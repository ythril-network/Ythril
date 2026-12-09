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
import { switchOffWarning, RDF_SWITCHED_ON_HEADLINE, type SwitchOffWarning } from './rdf-switch-warning-words';

/** Every sentence of a warning, in the order the card draws them. */
const textOf = (w: SwitchOffWarning): string => [
  w.headline, w.keeps,
  ...(w.declarations ? [w.declarations.heading, w.declarations.what, ...w.declarations.items.flatMap(d => [d.lead, d.targets]), w.declarations.kept] : []),
  w.edgeState,
  ...(w.edges ? [w.edges.heading, w.edges.what, ...w.edges.items.map(e => e.text), w.edges.kept] : []),
].filter(Boolean).join(' ');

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
    const text = textOf(switchOffWarning(t, lang, ROW, TARGETS));
    expect(text).not.toMatch(/MISSING|UNFILLED/);
    expect(text).toContain(t('rdf.switchWarning.off.headline'));
    expect(text).toContain(`${t('rdf.switchWarning.relation.subTypeOf', { type: 'Cat' })} Animal`);
    expect(text).toContain(`${t('rdf.switchWarning.relation.equivalentTo', { type: 'Felis' })} ${t('rdf.switchWarning.anotherType')}`);
    expect(text).toContain('14');
    expect(text).toContain('sameAs');
    expect(text).not.toContain('entity:Cat.subTypeOf');
    const dict = dictOf(lang);
    const sentences = Object.entries(dict).filter(([k]) => k.startsWith('rdf.switchWarning.')).map(([, v]) => v).join(' ');
    const first = { en: /\bfirst\b/i, de: /\bzuerst\b/i, pl: /\bnajpierw\b/i }[lang];
    expect(sentences, `${lang} still says to clear something first`).not.toMatch(first);
  });

  it.each(LANGS)('%s: the switch-on warning says what was not checked, and has its way to the check', (lang) => {
    const t = wordsOf(lang);
    expect(t(RDF_SWITCHED_ON_HEADLINE)).not.toMatch(/MISSING/);
    expect(t(RDF_SWITCHED_ON_HEADLINE)).not.toContain('sameAs');
    expect(t('rdf.switchWarning.on.check')).not.toMatch(/MISSING/);
  });

  it('a row in a shape the client does not know says the headline alone, and never throws', () => {
    const t = wordsOf('en');
    const alone = { headline: t('rdf.switchWarning.off.headline'), keeps: null, declarations: null, edgeState: null, edges: null };
    expect(switchOffWarning(t, 'en', { declarations: [42, 'nonsense'], storedEdges: { sameAs: 'x' } })).toEqual(alone);
    expect(switchOffWarning(t, 'en', null)).toEqual(alone);
  });
});

describe('the switch-off warning as the mockup draws it (final drive DR1, review F6, lenses L3.7 and L4.1)', () => {
  it('en: the parts are the mockup\'s words, in the mockup\'s order: a heading with its count, its sentence, its list, what happens to them', () => {
    const w = switchOffWarning(wordsOf('en'), 'en', ROW, TARGETS);
    expect(w.headline).toBe('RDF stops reading these when it is off. Nothing is deleted.');
    expect(w.keeps).toBe('Saving with RDF off keeps 3 type declarations and 17 stored edges exactly as they are, as plain data. '
      + 'Switching RDF on again reads them again, and uses edges that already exist instead of creating them twice.');
    expect(w.declarations).toEqual({
      heading: '3 type declarations',
      what: '“Is a kind of”, “means the same as” and “can never also be”. While RDF is off, nothing is inherited from them and none is checked.',
      items: [
        { kind: 'entity', type: 'Cat', field: 'subTypeOf', lead: 'Cat is a kind of', targets: 'Animal' },
        { kind: 'entity', type: 'Felis', field: 'equivalentTo', lead: 'Felis means the same as', targets: 'another type' },
        { kind: 'entity', type: 'Cat', field: 'disjointWith', lead: 'Cat can never also be', targets: 'another type' },
      ],
      kept: 'Kept in the schema, as written.',
    });
    expect(w.edges).toEqual({
      heading: '17 sameAs and differentFrom edges',
      what: 'While RDF is off, these no longer count as “the same” or “different” in reads, exports and SPARQL.',
      items: [{ label: 'sameAs', count: 14, text: '14 edges' }, { label: 'differentFrom', count: 3, text: '3 edges' }],
      kept: 'Kept as ordinary edges.',
    });
    expect(w.edgeState).toBeNull();
  });

  it.each(LANGS)('%s: each declaration and label is its own item, and the counts are in the sentence, the headings and the items', (lang) => {
    const t = wordsOf(lang);
    const w = switchOffWarning(t, lang, ROW, TARGETS);
    expect(textOf(w)).not.toMatch(/MISSING|UNFILLED/);
    expect(w.keeps).toContain(w.declarations!.heading);
    expect(w.declarations!.items.map(d => `${d.kind}:${d.type}.${d.field}`)).toEqual(ROW.declarations);
    expect(w.declarations!.items[0]!.lead).toBe(t('rdf.switchWarning.relation.subTypeOf', { type: 'Cat' }));
    expect(w.declarations!.items[0]!.targets).toBe('Animal');
    expect(w.edges!.items.map(e => [e.label, e.count])).toEqual([['sameAs', 14], ['differentFrom', 3]]);
    expect(w.edges!.heading).toContain('17');
    expect(w.edges!.items[0]!.text).toContain('14');
    expect(w.edgeState).toBeNull();
  });

  it.each(LANGS)('%s: the declarations sentence opens with the three openers, quoted, in the words the declarations are read in', (lang) => {
    const t = wordsOf(lang);
    const what = switchOffWarning(t, lang, ROW, TARGETS).declarations!.what;
    expect(what).toMatch(/^[“„"]/);
    const openers = (['subTypeOf', 'equivalentTo', 'disjointWith'] as const)
      .map(f => t(`rdf.switchWarning.relation.${f}`, { type: '@' }).replace(/^@\s*/, ''));
    const at = openers.map(o => what.toLowerCase().indexOf(o.toLowerCase()));
    expect(at, `${lang}: an opener the sentence does not say: ${openers.join(' | ')}`).not.toContain(-1);
    expect([...at].sort((a, b) => a - b), `${lang}: the openers are not in the order of the declarations list`).toEqual(at);
  });

  it('a count is said in the form its language uses: "1 edge", "2 edges"; Polish one, few and many', () => {
    const one = switchOffWarning(wordsOf('en'), 'en', { declarations: ['entity:Cat.subTypeOf'], storedEdges: { sameAs: 1 } }, TARGETS);
    expect([one.declarations!.heading, one.edges!.heading, one.edges!.items[0]!.text]).toEqual(['1 type declaration', '1 sameAs or differentFrom edge', '1 edge']);
    expect(one.keeps).toContain('keeps 1 type declaration and 1 stored edge exactly');
    const pl = (declarations: string[], n: number) => switchOffWarning(wordsOf('pl'), 'pl', { declarations, storedEdges: { sameAs: n } }, TARGETS);
    const five = ['entity:A.subTypeOf', 'entity:B.subTypeOf', 'entity:C.subTypeOf', 'entity:D.subTypeOf', 'entity:E.subTypeOf'];
    expect(pl(five.slice(0, 1), 1).declarations!.heading).toBe('1 deklaracja typu');
    expect(pl(five.slice(0, 2), 2).declarations!.heading).toBe('2 deklaracje typów');
    expect(pl(five, 5).declarations!.heading).toBe('5 deklaracji typów');
    expect(pl(five.slice(0, 2), 3).edges!.items[0]!.text).toBe('3 krawędzie');
    expect(pl(five.slice(0, 1), 5).edges!.items[0]!.text).toBe('5 krawędzi');
    expect(pl(five.slice(0, 1), 1).keeps).toContain('zachowuje 1 deklarację typu i 1 zapisaną krawędź bez zmian');
  });

  it.each(LANGS)('%s: a count the read cut short is said as "N or more", in the sentence, the heading and per label', (lang) => {
    const t = wordsOf(lang);
    const w = switchOffWarning(t, lang, ROW, TARGETS, { approximate: true });
    expect([w.keeps, w.edges!.heading, ...w.edges!.items.map(e => e.text)].join(' ')).not.toMatch(/MISSING|UNFILLED/);
    expect(w.edges!.heading).not.toBe(switchOffWarning(t, lang, ROW, TARGETS).edges!.heading);
    expect(w.edges!.items[0]!.text).not.toBe(switchOffWarning(t, lang, ROW, TARGETS).edges!.items[0]!.text);
  });
  it('en: "17 or more", never a count that claims to be exact', () => {
    const w = switchOffWarning(wordsOf('en'), 'en', ROW, TARGETS, { approximate: true });
    expect(w.keeps).toContain('keeps 3 type declarations and 17 or more stored edges exactly');
    expect(w.edges!.heading).toBe('17 or more sameAs and differentFrom edges');
    expect(w.edges!.items.map(e => e.text)).toEqual(['14 or more edges', '3 or more edges']);
  });

  it.each(LANGS)('%s: while the count loads, and when it failed, the warning says so and names no count', (lang) => {
    const t = wordsOf(lang);
    for (const [state, key] of [['loading', 'rdf.switchWarning.off.edgesLoading'], ['failed', 'rdf.switchWarning.off.edgesUnavailable']] as const) {
      const w = switchOffWarning(t, lang, { declarations: ROW.declarations }, TARGETS, { state });
      expect(w.edgeState, state).toBe(t(key));
      expect(w.edgeState, state).not.toMatch(/MISSING/);
      expect(w.edges, state).toBeNull();
      expect(w.keeps, state).toBe(`${t('rdf.switchWarning.off.keepsUncounted')} ${t('rdf.switchWarning.off.again')}`);
    }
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
