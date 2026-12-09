/**
 * The Graph tab's and the shared bar's words in en, de and pl (bundle-441, Q-1084 R26; design 8.2; challenge F11; vet g1's wording; vet g2 D1).
 *
 * The keys are read two ways, so neither can hide the other's gap (pitfall-measurement-shares-the-blind-spot): from the sources, every
 * `'key' | transloco` and every `plural.text('base', ...)` in the tab's files and the view bar's; and by hand, the keys design 8.2 adds. Every
 * key is in all three files with real text, and the de and pl texts are translations, not the English copied. All and None name their purpose
 * starting with their visible word (WCAG 2.5.3); the canvas names "/" and the orbit help names Reset view; the moved Data model keys are gone.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const LANGS = ['en', 'de', 'pl'] as const;
type Words = Record<string, string>;
const words: Record<(typeof LANGS)[number], Words> = {
  en: JSON.parse(readFileSync('public/assets/i18n/en.json', 'utf8')) as Words,
  de: JSON.parse(readFileSync('public/assets/i18n/de.json', 'utf8')) as Words,
  pl: JSON.parse(readFileSync('public/assets/i18n/pl.json', 'utf8')) as Words,
};

/** The files whose words the tab shows (paths from the client root, where the suite runs). */
const SOURCES = [
  'src/app/pages/graph/graph-cloud.component.ts',
  'src/app/pages/graph/graph-whole-panel.component.ts',
  'src/app/pages/graph/graph-cloud-sr-list.component.ts',
  'src/app/pages/graph/graph-record-panel.component.ts',
  'src/app/pages/graph/graph-record-relations.component.ts',
  'src/app/shared/view-bar/view-bar.component.ts',
  'src/app/shared/view-bar/view-bar-search.component.ts',
  'src/app/shared/view-bar/view-bar-pill.component.ts',
  'src/app/shared/view-bar/view-bar-menu.component.ts',
];
/** Plain keys and plural bases design 8.2 and the amendments add. */
const DESIGNED = [
  'viewBar.resetView', 'viewBar.zoomToFit', 'viewBar.menu.all', 'viewBar.menu.none', 'viewBar.menu.allLabel', 'viewBar.menu.noneLabel',
  'viewBar.menu.marked', 'graph.cloud.search.label', 'graph.cloud.search.none', 'graph.cloud.filter.types', 'graph.cloud.filter.labels',
  'graph.cloud.resetViewHint', 'graph.cloud.zoomToFitHint', 'brain.dataModel.resetViewHint', 'brain.dataModel.zoomToFitHint',
  'graph.cloud.wholeHint', 'graph.cloud.panel.title', 'graph.cloud.panel.matches', 'graph.cloud.panel.mostConnected', 'graph.cloud.panel.types',
  'graph.cloud.panel.only', 'graph.cloud.panel.onlyLabel', 'graph.cloud.srList', 'graph.record.neighbourhood', 'graph.cloud.help.search',
  'graph.record.rel.hiddenByFilter',
];
const DESIGNED_PLURALS = ['graph.cloud.search.count', 'graph.cloud.shownRecords', 'graph.cloud.shownEdges', 'graph.cloud.panel.more'];

/** Comments stripped, so a key named in a comment is not counted as used. */
const code = (path: string): string => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\/|(^|[^:'"])\/\/[^\n]*/g, '$1');
function usedKeys(): { plain: Set<string>; plurals: Set<string> } {
  const plain = new Set<string>(), plurals = new Set<string>();
  for (const path of SOURCES) {
    const text = code(path);
    for (const m of text.matchAll(/'([a-zA-Z][\w]*(?:\.[\w]+)+)'\s*\|\s*transloco/g)) plain.add(m[1]);
    for (const m of text.matchAll(/plural\.text\(\s*'([\w.]+)'/g)) plurals.add(m[1]);
  }
  return { plain, plurals };
}
/** The plural keys a language needs for `base`: one per category the language's plural rules name. */
const pluralKeys = (lang: string, base: string): string[] => new Intl.PluralRules(lang).resolvedOptions().pluralCategories.map((c) => `${base}.${c}`);

describe('the words of the Graph tab and the view bar (R26)', () => {
  it('the sources name the designed keys, so the scan below reads the real files', () => {
    const { plain, plurals } = usedKeys();
    for (const k of ['viewBar.resetView', 'viewBar.zoomToFit', 'graph.cloud.search.label', 'graph.cloud.filter.types', 'graph.cloud.filter.labels']) {
      expect(plain.has(k), k).toBe(true);
    }
    expect(plurals.has('graph.cloud.shownRecords')).toBe(true);
  });

  it('every key the tab and the view bar use is in en, de and pl, and the de and pl texts differ from en', () => {
    const { plain, plurals } = usedKeys();
    const keys = new Set([...plain, ...DESIGNED]);
    const missing: string[] = [], copied: string[] = [];
    for (const lang of LANGS) {
      for (const k of keys) if (!/\p{L}/u.test(words[lang][k] ?? '')) missing.push(`${lang}: ${k}`);
      for (const base of new Set([...plurals, ...DESIGNED_PLURALS])) {
        for (const k of pluralKeys(lang, base)) if (!/\p{L}/u.test(words[lang][k] ?? '')) missing.push(`${lang}: ${k}`);
      }
    }
    for (const lang of ['de', 'pl'] as const) {
      // the keys this bundle adds; an older key's wording is not this spec's to judge
      for (const k of DESIGNED) if (words[lang][k] !== undefined && words[lang][k] === words.en[k]) copied.push(`${lang}: ${k}`);
    }
    expect(missing).toEqual([]);
    expect(copied, 'a de or pl text that is the English copied').toEqual([]);
  });

  it('All and None name what they do starting with their visible word', () => {
    for (const lang of LANGS) {
      const w = words[lang];
      expect(w['viewBar.menu.allLabel']?.startsWith(w['viewBar.menu.all'] ?? '\u0000'), `${lang}: All`).toBe(true);
      expect(w['viewBar.menu.noneLabel']?.startsWith(w['viewBar.menu.none'] ?? '\u0000'), `${lang}: None`).toBe(true);
      expect(w['viewBar.menu.allLabel'], `${lang}: names its menu`).toContain('{{menu}}');
    }
  });

  it('the canvas names "/" for search, and the orbit help names Reset view', () => {
    for (const lang of LANGS) {
      expect(words[lang]['graph.cloud.canvasLabel'], lang).toContain('/');
      expect(words[lang]['graph.cloud.help.orbit'], lang).toContain(words[lang]['viewBar.resetView'] ?? '\u0000');
      expect(words[lang]['graph.cloud.help.search'], lang).toContain('/');
    }
  });

  it('the Data model\'s own Reset view and Zoom to fit keys are gone, moved to the shared bar', () => {
    for (const lang of LANGS) {
      expect(words[lang]['brain.dataModel.resetView'], lang).toBeUndefined();
      expect(words[lang]['brain.dataModel.zoomToFit'], lang).toBeUndefined();
    }
  });
});

/**
 * The keys line sits over the stage's foot beside the counts, so it stays a short line in every language. The drive of 62317062d found the
 * 448-character orbit paragraph there squeezed into a 56 px column at 390 px, running over the stage's top edge; that paragraph lives in the
 * whole-space panel now.
 */
const KEYS_LINE_MAX_CHARS = 140;

describe('the stage\'s keys line', () => {
  it(`is at most ${KEYS_LINE_MAX_CHARS} characters in en, de and pl`, () => {
    for (const lang of LANGS) {
      const line = words[lang]['graph.cloud.help.keys'] ?? '';
      expect(line.length, lang).toBeGreaterThan(0);
      expect(line.length, `${lang}: ${line}`).toBeLessThanOrEqual(KEYS_LINE_MAX_CHARS);
    }
  });
});
