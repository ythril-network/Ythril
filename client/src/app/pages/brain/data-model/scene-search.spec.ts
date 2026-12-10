/**
 * The Data model tab's search over the scene (bundle-431, Q-1056; design 1, 8.4, 10.1).
 *
 * Each case is one rule over the y-flows model:
 * - text mode matches the folded label (`foldName`): case, composed letters and runs of whitespace do not matter;
 * - regex mode goes through `searchRegexOf`: it matches as that compiles, and refuses what that refuses;
 * - hits come in drawn order (`cloudOf(shown)`), and only drawn boxes are hits: never one on the shelf, never one of a switched-off kind;
 * - an empty or blank text finds nothing.
 */
import { describe, expect, it } from 'vitest';
import { foldName } from '../../../core/graph-cloud/fold-name';
import { searchRegexOf } from '../../../core/search-regex';
import { shownScene } from './categories';
import { LONELY_TYPE, yflowsErModel } from './er-model.fixture';
import { kindId, sceneModelOf, type SceneNode } from './er-scene-model';
import { findInScene } from './scene-search';
import { cloudOf } from './scene-geometry';

/** A kind box's word as the tab shows it; a type by its name. */
const KIND_WORDS: Readonly<Record<string, string>> = { facts: 'Memories', chrono: 'Chrono', files: 'Files' };
const labelOf = (n: SceneNode): string => (n.kindKey ? KIND_WORDS[n.kindKey]! : n.id);
const scene = sceneModelOf(yflowsErModel());
const hitsOf = (query: string, mode: 'text' | 'regex' = 'text', shown = scene): string[] => {
  const r = findInScene(shown, query, mode, labelOf);
  if (!('hits' in r)) throw new Error(`refused: ${query} (${r.refused})`);
  return r.hits;
};
/** The drawn boxes whose label passes `test`, in drawn order: the hits the search owes. */
const drawnWhere = (test: (label: string) => boolean, shown = scene): string[] => cloudOf(shown).filter((n) => test(labelOf(n))).map((n) => n.id);

describe('findInScene in text mode', () => {
  it('matches the folded label for every text tried, in drawn order', () => {
    for (const q of ['item', 'ITEM', 'Plan', 'work item', 'work  item', '-item', 'mem', 'e']) {
      const wanted = foldName(q.trim());
      expect(hitsOf(q), q).toEqual(drawnWhere((l) => foldName(l).includes(wanted)));
    }
  });

  it('finds the three Item types in drawn order, and a kind box by its word', () => {
    expect(hitsOf('item')).toEqual(['Work-Item', 'Check-Item', 'Plan-Item']);
    expect(hitsOf('memo')).toEqual([kindId('facts')]);
  });

  it('a composed and a decomposed letter are one letter', () => {
    const model = yflowsErModel();
    model.entityTypes[0]!.type = 'Café';
    const shown = sceneModelOf(model);
    expect(hitsOf('café', 'text', shown)).toEqual(['Café']);
  });

  it('an empty or blank text finds nothing', () => {
    for (const q of ['', '  ']) expect(hitsOf(q), JSON.stringify(q)).toEqual([]);
  });
});

describe('findInScene in regex mode', () => {
  it('matches as searchRegexOf compiles, in drawn order', () => {
    for (const q of ['^plan', 'item$', 'gate|phase', '^[a-c]']) {
      const r = searchRegexOf(q);
      if (!('re' in r)) throw new Error(`the guard refused ${q}`);
      expect(hitsOf(q, 'regex'), q).toEqual(drawnWhere((l) => r.re.test(l)));
    }
    expect(hitsOf('^plan', 'regex')).toEqual(['Plan', 'Plan-Item']);
  });

  it('refuses what searchRegexOf refuses, with its reason', () => {
    for (const q of ['', '[', '(a+)+$', '(.*a){12}$', 'a'.repeat(201)]) {
      const guard = searchRegexOf(q);
      expect('refused' in guard, `the guard accepts ${q}`).toBe(true);
      expect(findInScene(scene, q, 'regex', labelOf), q).toEqual(guard);
    }
  });
});

describe('findInScene finds only what is drawn', () => {
  it('never a box on the shelf', () => {
    expect(scene.shelf).toContain(LONELY_TYPE);
    expect(hitsOf('lonely')).toEqual([]);
    expect(hitsOf('^lonely$', 'regex')).toEqual([]);
  });

  it('never a box of a switched-off kind, in either mode', () => {
    const noFacts = shownScene(scene, new Set(['fact'] as const));
    expect(hitsOf('memo', 'text', noFacts)).toEqual([]);
    expect(hitsOf('^memories$', 'regex', noFacts)).toEqual([]);
    const noTypes = shownScene(scene, new Set(['entity'] as const));
    expect(hitsOf('item', 'text', noTypes)).toEqual([]);
    expect(hitsOf('e', 'text', noTypes), 'the kind boxes still answer').toEqual(drawnWhere((l) => l.toLowerCase().includes('e'), noTypes));
  });
});
