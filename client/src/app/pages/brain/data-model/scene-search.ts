/**
 * The Data model tab's search over the scene (bundle-431, Q-1056; design 1, 8.4, 10.1).
 *
 * ## What it answers
 *
 * `findInScene(shown, query, mode, labelOf)`: the ids of the drawn boxes of the shown scene whose label matches, in drawn order (`cloudOf(shown)`).
 * Text mode compares folded names (`foldName`, as the Graph tab's search does); regex mode compiles the query through `searchRegexOf`, and its
 * refusal is the answer when it refuses.
 *
 * ## What it prevents
 *
 * - A hit on a box not drawn: only the shown scene's cloud is searched, so a switched-off kind or a shelf entry is never found.
 * - A pattern that hangs the tab: regex mode reaches the compiler only through the guard module, which refuses an unsafe or over-long pattern.
 * - A name missed for how it was typed: text mode folds both sides the one way the app folds names.
 */
import { foldName } from '../../../core/graph-cloud/fold-name';
import { searchRegexOf, type SearchRefusal } from '../../../core/search-regex';
import type { SceneModel, SceneNode } from './er-scene-model';
import { cloudOf } from './scene-geometry';

/** The drawn boxes of `shown` whose label matches `query`, in drawn order; or why a regex query was refused. */
export function findInScene(shown: SceneModel, query: string, mode: 'text' | 'regex', labelOf: (n: SceneNode) => string): { hits: string[] } | { refused: SearchRefusal } {
  let test: (label: string) => boolean;
  if (mode === 'regex') {
    const r = searchRegexOf(query);
    if ('refused' in r) return r;
    test = (label) => r.re.test(label);
  } else {
    const wanted = foldName(query.trim());
    if (!wanted) return { hits: [] };
    test = (label) => foldName(label).includes(wanted);
  }
  return { hits: cloudOf(shown).filter((n) => test(labelOf(n))).map((n) => n.id) };
}
