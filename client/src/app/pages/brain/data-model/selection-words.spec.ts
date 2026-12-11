/**
 * The live region's line for a selection (bundle-431, Q-1059; design 9.3, 9.7): "Phase selected: 7 relationships".
 *
 * Each case is a clause of the design:
 * - a type is named and its relationships counted by their `count`, both ways, a relationship of the type to itself once;
 * - a line names its two ends (a kind end by its word) and counts the relationships between them, or a kind line its linking records;
 * - a kind is named by its word and counts the records of that kind linking to the types;
 * - the count picks the plural form of the reader's language: one and other in English, one, few and many in Polish.
 *
 * `say` is built here as the tab builds it: a key with a numeric `count` is a plural base answered through `pluralText` in the spec's language,
 * any other key is a word. The words are the spec's own, so the case pins the base and its parameters, not the shipped sentence.
 */
import { describe, expect, it } from 'vitest';
import type { ErModel } from '../../../core/er-model.types';
import { pluralText } from '../../../core/plural-text';
import { kindWordKey } from '../../../core/graph-cloud/record-kinds';
import { kindId, pairKeyOf } from './er-scene-model';
import { selectionSentence } from './selection-words';
import type { Selection } from './selection';

const WORDS: Record<string, Record<string, string>> = {
  en: {
    'brain.dataModel.live.type.one': '{{name}} selected: {{count}} relationship',
    'brain.dataModel.live.type.other': '{{name}} selected: {{count}} relationships',
    'brain.dataModel.live.pair.one': 'Line {{a}} – {{b}} selected: {{count}} relationship',
    'brain.dataModel.live.pair.other': 'Line {{a}} – {{b}} selected: {{count}} relationships',
    'brain.dataModel.live.kind.one': '{{name}} selected: {{count}} record links to the types',
    'brain.dataModel.live.kind.other': '{{name}} selected: {{count}} records link to the types',
    [kindWordKey('fact')]: 'Memories',
  },
  pl: {
    'brain.dataModel.live.type.one': '{{name}}: {{count}} relacja',
    'brain.dataModel.live.type.few': '{{name}}: {{count}} relacje',
    'brain.dataModel.live.type.many': '{{name}}: {{count}} relacji',
    'brain.dataModel.live.type.other': '{{name}}: {{count}} relacji',
    [kindWordKey('fact')]: 'Wspomnienia',
  },
};

const fill = (text: string, params: Record<string, unknown> = {}): string => text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => String(params[k] ?? ''));

/** The caller's translator, in `lang`: a key with a numeric count is a plural base, any other key a word. */
function sayIn(lang: string): (key: string, params?: object) => string {
  const words = WORDS[lang]!;
  const translate = (key: string, params?: Record<string, unknown>): string => (key in words ? fill(words[key]!, params) : key);
  return (key, params) => {
    const p = (params ?? {}) as Record<string, unknown>;
    return typeof p['count'] === 'number' ? pluralText({ translate }, lang, key, p['count'], p) : translate(key, p);
  };
}

/**
 * Phase: 3 joins to Gate, 1 block from Gate, 2 runs to Flow, 1 refines to itself = 7. Gate: 4. Raw: 1 (to Flow). Memories link to Phase (3)
 * and Gate (2) = 5.
 */
function model(): ErModel {
  const t = (type: string, count: number, facts = 0) => ({ type, count, declared: true, properties: [], linkedFrom: { facts, chrono: 0, files: 0 } });
  return {
    spaceId: 's', danglingEdges: 0, truncated: null, totals: { entities: 0, edges: 0 },
    entityTypes: [t('Phase', 17, 3), t('Gate', 5, 2), t('Flow', 5), t('Raw', 2)],
    relationships: [
      { from: 'Phase', to: 'Gate', label: 'joins', count: 3 },
      { from: 'Gate', to: 'Phase', label: 'blocks', count: 1 },
      { from: 'Phase', to: 'Flow', label: 'runs', count: 2 },
      { from: 'Phase', to: 'Phase', label: 'refines', count: 1 },
      { from: 'Raw', to: 'Flow', label: 'feeds', count: 1 },
    ],
  };
}

const type = (id: string): Selection => ({ kind: 'type', id });
const pair = (x: string, y: string): Selection => {
  const [a, b] = x < y ? [x, y] : [y, x];
  return { kind: 'pair', key: pairKeyOf(x, y), a, b };
};

describe('the live region\'s line for a selection', () => {
  it('a type: its name and its relationships both ways by their count, a relationship to itself once', () => {
    expect(selectionSentence(type('Phase'), model(), sayIn('en'))).toBe('Phase selected: 7 relationships');
    expect(selectionSentence(type('Gate'), model(), sayIn('en'))).toBe('Gate selected: 4 relationships');
  });

  it('a type with one relationship is said in the singular, in English', () => {
    expect(selectionSentence(type('Raw'), model(), sayIn('en'))).toBe('Raw selected: 1 relationship');
  });

  it('a type\'s count picks the Polish plural form: one, few and many', () => {
    expect(selectionSentence(type('Raw'), model(), sayIn('pl'))).toBe('Raw: 1 relacja');
    expect(selectionSentence(type('Gate'), model(), sayIn('pl'))).toBe('Gate: 4 relacje');
    expect(selectionSentence(type('Phase'), model(), sayIn('pl'))).toBe('Phase: 7 relacji');
  });

  it('a line: its two ends and the relationships between them, both ways', () => {
    expect(selectionSentence(pair('Phase', 'Gate'), model(), sayIn('en'))).toBe('Line Gate – Phase selected: 4 relationships');
  });

  it('a kind\'s line: the kind by its word, the type, and the records of the kind linking to it', () => {
    const line = selectionSentence(pair(kindId('facts'), 'Phase'), model(), sayIn('en'));
    expect(line).toContain('Memories');
    expect(line).toContain('Phase');
    expect(line).toMatch(/\b3\b/);
    expect(line, 'the kind end was named by its id').not.toContain(kindId('facts'));
  });

  it('a kind: its word and the records of that kind linking to the types', () => {
    expect(selectionSentence({ kind: 'record-kind', key: 'facts' }, model(), sayIn('en'))).toBe('Memories selected: 5 records link to the types');
  });
});
