/**
 * The Graph tab's and the shared bar's words in en, de and pl (bundle-441, Q-1084 R26; design 8.2; challenge F11; vet g1's wording; vet g2 D1).
 *
 * The keys are read two ways, so neither can hide the other's gap (pitfall-measurement-shares-the-blind-spot): from the sources, every
 * `'key' | transloco` and every `plural.text('base', ...)` in the tab's files and the view bar's; and by hand, the keys design 8.2 adds. Every
 * key is in all three files with real text, and the de and pl texts are translations, not the English copied. All and None name their purpose
 * starting with their visible word (WCAG 2.5.3); the canvas names "/" and the orbit help names Reset view; the moved Data model keys are gone.
 */
import { readFileSync, readdirSync } from 'node:fs';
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
  'src/app/pages/graph/graph-cloud-counts.ts',
  'src/app/pages/graph/graph-whole-panel.component.ts',
  'src/app/pages/graph/graph-cloud-sr-list.component.ts',
  'src/app/pages/graph/graph-record-panel.component.ts',
  'src/app/pages/graph/graph-record-relations.component.ts',
  'src/app/shared/view-bar/view-bar.component.ts',
  'src/app/shared/view-bar/view-bar-search.component.ts',
  'src/app/shared/view-bar/view-bar-pill.component.ts',
  'src/app/shared/view-bar/view-bar-menu.component.ts',
  'src/app/shared/view-bar/view-bar-switch.component.ts',
  'src/app/pages/brain/data-model/stats-panel.component.ts',
  'src/app/pages/brain/data-model/side-panel.component.ts',
  'src/app/pages/brain/data-model/details-panel.component.ts',
  'src/app/pages/brain/data-model/sr-list.component.ts',
  'src/app/shared/pick-row.component.ts',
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

/**
 * bundle-443 (Q-1090 to Q-1092): the words of the kind pills' neighbours, the walk pills, the cut notice, the edge panel and the help behind the
 * Help setting, in en, de and pl. Read two ways, as above: the sources of the whole Graph folder, listed from the folder and not from a hand list
 * (so the edge panel's file is read without being named), and the keys the contract names by hand. A sentence key's de and pl texts are
 * translations, not the English copied; the cut notice is "Loaded N of M records" with plural forms and the two numbers as parameters.
 */
const GRAPH_DIR = 'src/app/pages/graph';
const BUNDLE_443_WORDS = [
  'graph.cloud.direction', 'graph.cloud.labelsToggle', 'graph.cloud.walk', 'graph.record.rel.openEdge',
];
const BUNDLE_443_SENTENCES = [
  'graph.cloud.directionHint', 'graph.cloud.labelsToggleHint', 'graph.cloud.walkLast',
  'graph.cloud.cut.loadAll', 'graph.cloud.cut.failed', 'graph.cloud.cut.max',
  'graph.cloud.help.kinds', 'graph.cloud.help.walk', 'graph.cloud.help.edge', 'graph.cloud.help.cut',
  // a link line's class, as a word: the six frozen labels (server/src/brain/link-labels.ts), `<from kind>.<legacy field of the far kind>`
  'graph.edge.link.fact.entityIds', 'graph.edge.link.chrono.entityIds', 'graph.edge.link.chrono.memoryIds',
  'graph.edge.link.file.entityIds', 'graph.edge.link.file.memoryIds', 'graph.edge.link.file.chronoIds',
];

/** Every `.ts` source of the Graph folder that is not a spec or a fixture, listed from the folder. */
const graphSources = (): string[] => readdirSync(GRAPH_DIR).filter((f) => f.endsWith('.ts') && !/\.(spec|fixture)\.ts$/.test(f)).map((f) => `${GRAPH_DIR}/${f}`);

describe('the words bundle-443 adds (en, de, pl)', () => {
  it('every key the contract names, and every key the Graph folder\'s sources use, is in en, de and pl with real text', () => {
    const used = new Set<string>();
    for (const path of graphSources()) for (const m of code(path).matchAll(/'([a-zA-Z][\w]*(?:\.[\w]+)+)'\s*\|\s*transloco/g)) used.add(m[1]);
    const missing: string[] = [];
    for (const lang of LANGS) for (const k of new Set([...used, ...BUNDLE_443_WORDS, ...BUNDLE_443_SENTENCES])) {
      if (!/\p{L}/u.test(words[lang][k] ?? '')) missing.push(`${lang}: ${k}`);
    }
    expect(missing).toEqual([]);
  });

  it('a sentence of the bundle is a translation in de and pl, not the English copied', () => {
    const copied: string[] = [];
    for (const lang of ['de', 'pl'] as const) for (const k of BUNDLE_443_SENTENCES) if (words[lang][k] !== undefined && words[lang][k] === words.en[k]) copied.push(`${lang}: ${k}`);
    // a key that is missing is the case above; here a missing key must not pass as "different"
    for (const k of BUNDLE_443_SENTENCES) expect(words.en[k], `en: ${k}`).toBeDefined();
    expect(copied).toEqual([]);
  });

  it('the cut notice is "Loaded N of M records" in en, and has the plural forms each language needs', () => {
    expect(words.en['graph.cloud.cut.notice.other'], 'en, other').toBe('Loaded {{shown}} of {{count}} records');
    expect(words.en['graph.cloud.cut.notice.one'], 'en, one').toBe('Loaded {{shown}} of {{count}} record');
    for (const lang of LANGS) {
      for (const k of pluralKeys(lang, 'graph.cloud.cut.notice')) {
        const text = words[lang][k] ?? '';
        expect(/\p{L}/u.test(text), `${lang}: ${k}`).toBe(true);
        expect(text, `${lang}: ${k} names both numbers`).toContain('{{shown}}');
        expect(text, `${lang}: ${k} names the total`).toContain('{{count}}');
      }
    }
    for (const lang of ['de', 'pl'] as const) expect(words[lang]['graph.cloud.cut.notice.other'], `${lang} is translated`).not.toBe(words.en['graph.cloud.cut.notice.other']);
  });

  it('the cut notice\'s per-kind line ("Facts: 3 of 5") has the plural forms each language needs, with the kind and both numbers', () => {
    expect(words.en['graph.cloud.cut.kind.other'], 'en, other').toBe('{{kind}}: {{shown}} of {{count}}');
    for (const lang of LANGS) {
      for (const k of pluralKeys(lang, 'graph.cloud.cut.kind')) {
        const text = words[lang][k] ?? '';
        for (const param of ['{{kind}}', '{{shown}}', '{{count}}']) expect(text, `${lang}: ${k} names ${param}`).toContain(param);
      }
    }
    for (const lang of ['de', 'pl'] as const) expect(words[lang]['graph.cloud.cut.kind.other'], `${lang} is translated`).not.toBe(words.en['graph.cloud.cut.kind.other']);
  });

  it('the cut notice\'s lines sentence ("Loaded 4 of 9 lines", for a cut of the lines alone) has the plural forms each language needs, with both numbers', () => {
    expect(words.en['graph.cloud.cut.lines.other'], 'en, other').toBe('Loaded {{shown}} of {{count}} lines');
    for (const lang of LANGS) {
      for (const k of pluralKeys(lang, 'graph.cloud.cut.lines')) {
        const text = words[lang][k] ?? '';
        for (const param of ['{{shown}}', '{{count}}']) expect(text, `${lang}: ${k} names ${param}`).toContain(param);
      }
    }
    for (const lang of ['de', 'pl'] as const) expect(words[lang]['graph.cloud.cut.lines.other'], `${lang} is translated`).not.toBe(words.en['graph.cloud.cut.lines.other']);
  });

  it('the stopped read\'s sentence ("Loaded 3 lines; the read stopped ...") has the plural forms each language needs, with its count', () => {
    for (const lang of LANGS) {
      for (const k of pluralKeys(lang, 'graph.cloud.cut.linesStopped')) expect(words[lang][k] ?? '', `${lang}: ${k} names {{count}}`).toContain('{{count}}');
    }
    for (const lang of ['de', 'pl'] as const) expect(words[lang]['graph.cloud.cut.linesStopped.other'], `${lang} is translated`).not.toBe(words.en['graph.cloud.cut.linesStopped.other']);
  });

  it('the Outbound and Inbound pills use the words the recall form already has, in all three languages', () => {
    for (const lang of LANGS) for (const k of ['brain.query.direction.outbound', 'brain.query.direction.inbound']) {
      expect(/\p{L}/u.test(words[lang][k] ?? ''), `${lang}: ${k}`).toBe(true);
    }
    const sources = graphSources().map(code).join('\n');
    expect(sources, 'the Graph tab says Outbound with the recall form\'s key').toContain('brain.query.direction.outbound');
    expect(sources, 'and Inbound').toContain('brain.query.direction.inbound');
  });

  // Pre-ship lens sweep, I6: the help named Outbound and Inbound where the buttons say Outbound only and Inbound only (and Nur ausgehend, Tylko wychodzące).
  it('the walk help names the Outbound and Inbound pills by the words they carry, in each language', () => {
    for (const lang of LANGS) for (const k of ['brain.query.direction.outbound', 'brain.query.direction.inbound']) {
      expect(words[lang]['graph.cloud.help.walk'], `${lang}: the help says "${words[lang][k]}"`).toContain(words[lang][k]);
    }
  });
});
