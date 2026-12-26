/**
 * A long refusal of declarations is worded in part, and says how many more there are (Q-1256).
 *
 * ## What it prevents
 *
 * One mistake can contradict at every type below it, so a refusal can name 1,000 causes and count thousands. Worded one by one they are a wall of
 * text nobody reads to its end; worded in part without a number, a reader takes the first few for all, repairs them and is refused again.
 *
 * ## What holds, in en, de and pl
 *
 * - At most 20 sentences are shown, then how many contradictions are not shown, counted from the server's `causes.total`.
 * - A hierarchy past the limit is one fault of the whole kind, so it is said once, whatever number of types the causes name.
 * - A short refusal says everything it said before, and no number.
 */
import { describe, it, expect } from 'vitest';
import { dictionary, LOCALES } from '../testing/i18n-dictionary';
import { LABEL_REASON_KEYS, REASON_KEYS, labelRefusalText } from './declaration-refusal-words';
import { rdfRefusalText } from './rdf-refusal';

const SHOWN = 20;
const TOO_LARGE = 'hierarchy-too-large';

const wordsOf = (lang: string) => {
  const dict = dictionary(lang);
  return { translate: (k: string, p: Record<string, unknown> = {}) => (dict[k] ?? `MISSING:${k}`).replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, n: string) => String(p[n] ?? `UNFILLED:${n}`)) };
};
const many = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));

interface Refusal {
  /** One cause of an ordinary contradiction, and one of a hierarchy past the limit: each names the `i`th type. */
  missing: (i: number) => Record<string, string>;
  tooLarge: (i: number) => Record<string, string>;
  /** The key of the words for a hierarchy past the limit. */
  key: string | undefined;
  /** The words of the whole refusal. */
  text: (lang: string, causes: unknown) => string;
}
const REFUSALS: Readonly<Record<'relations' | 'labels', Refusal>> = {
  relations: {
    missing: (i: number) => ({ kind: 'entity', type: `Type${i}x`, field: 'subTypeOf', reason: 'missing', other: 'Gone' }),
    tooLarge: (i: number) => ({ kind: 'entity', type: `Type${i}x`, field: 'subTypeOf', reason: TOO_LARGE }),
    key: (REASON_KEYS as Readonly<Record<string, string>>)[TOO_LARGE],
    text: (lang: string, causes: unknown) => rdfRefusalText(wordsOf(lang), { status: 422, error: { error: 'server prose', code: 'type_relation_refused', causes } }),
  },
  labels: {
    missing: (i: number) => ({ label: `Type${i}x`, field: 'subLabelOf', reason: 'sub-label-missing', other: 'Gone' }),
    tooLarge: (i: number) => ({ label: `Type${i}x`, field: 'subLabelOf', reason: TOO_LARGE }),
    key: (LABEL_REASON_KEYS as Readonly<Record<string, string>>)[TOO_LARGE],
    text: (lang: string, causes: unknown) => labelRefusalText(wordsOf(lang), { status: 422, error: { error: 'server prose', code: 'label_declaration_refused', causes } }),
  },
};

/** The different names a text holds. */
const named = (text: string) => new Set([...text.matchAll(/Type\d+x/g)].map(m => m[0]));
/** The numbers a text holds beside those names, whatever a language puts between thousands. */
const numbers = (text: string) => [...text.replace(/Type\d+x/g, '').matchAll(/\d+(?:[.,\u00a0\u202f ]\d{3})*/g)].map(m => Number(m[0].replace(/\D/g, '')));

describe.each(Object.entries(REFUSALS))('a long refusal: %s', (list, r) => {
  it.each([...LOCALES])('%s: the first 20 are worded, and the rest is a number', (lang) => {
    const text = r.text(lang, { [list]: many(1_000, r.missing), total: 4_321 });
    expect([...named(text)], lang).toEqual(many(SHOWN, i => `Type${i}x`));
    expect(numbers(text), `${lang}: ${text.slice(-200)}`).toEqual([4_321 - SHOWN]);
    expect(text).not.toMatch(/MISSING:|UNFILLED:|server prose/);
  });

  it.each([...LOCALES])('%s: as many as are shown, or fewer, are all worded and no number is said', (lang) => {
    for (const n of [1, 3, SHOWN]) {
      const text = r.text(lang, { [list]: many(n, r.missing), total: n });
      expect(named(text).size, `${lang}, ${n}`).toBe(n);
      expect(numbers(text), `${lang}, ${n}: ${text}`).toEqual([]);
      // A server from before the number sends none, and the words are the same.
      expect(r.text(lang, { [list]: many(n, r.missing) })).toBe(text);
    }
  });

  it.each([...LOCALES])('%s: a hierarchy past the limit is said once, and the other types are the number', (lang) => {
    expect(r.key, `no words for ${TOO_LARGE}`).toBeTruthy();
    const text = r.text(lang, { [list]: many(1_000, r.tooLarge), total: 2_237 });
    expect([...named(text)], `${lang}: ${text.slice(0, 300)}`).toEqual(['Type0x']);
    expect(text).toContain(wordsOf(lang).translate(r.key!, { type: 'Type0x', label: 'Type0x' }));
    expect(numbers(text).at(-1), `${lang}: ${text.slice(-200)}`).toBe(2_236);
    expect(text).not.toMatch(/MISSING:|UNFILLED:|server prose/);
  });

  it('a hierarchy past the limit hides no other contradiction', () => {
    const text = r.text('en', { [list]: [...many(30, r.tooLarge), r.missing(77)], total: 31 });
    expect([...named(text)]).toEqual(['Type0x', 'Type77x']);
    expect(numbers(text).at(-1)).toBe(29);
  });

  it('a number that is none is not said, and the causes that came are counted instead', () => {
    for (const total of ['9', -1, 1.5, null, Number.NaN, {}, 7]) {
      const text = r.text('en', { [list]: many(30, r.missing), total });
      expect(numbers(text), `total ${String(total)}`).toEqual([10]);
    }
  });
});

describe('labels and types in one refusal', () => {
  it.each([...LOCALES])('%s: they share the 20 sentences and the one number', (lang) => {
    const labels = many(15, REFUSALS.labels.missing);
    const relations = many(600, i => REFUSALS.relations.missing(i + 100));
    const text = REFUSALS.labels.text(lang, { labels, relations, total: 900 });
    expect(named(text).size, lang).toBe(SHOWN);
    expect(labels.every(l => named(text).has(l['label']!)), `${lang}: a label is left out before a type`).toBe(true);
    expect(numbers(text), lang).toEqual([900 - SHOWN]);
  });
});
