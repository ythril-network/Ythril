/**
 * What the Data model tab's polite live region says when a selection is made (bundle-431, Q-1059; design 9.3): the selected type, line or kind
 * by its name, and how many relationships (or, for a kind, linking records) it holds, in the reader's language and plural form.
 *
 * `say(key, params)` is the caller's translator. A key whose params carry a numeric `count` is a plural base (`<base>.one|few|many|other`),
 * and the caller answers it in the plural form of the reader's language (the tab routes it through `PluralText`); any other key is a plain
 * word (a kind's word).
 *
 * What it prevents: a screen reader user who selects a box or line and hears nothing, and a sentence that counts a different thing than the
 * statistics panel does (relationships are counted by their `count`, as the panel's rows are).
 *
 * Not built yet: it throws until Q-1059's build; its spec states the sentence.
 */
import type { ErModel } from '../../../core/er-model.types';
import type { Selection } from './selection';

export function selectionSentence(sel: Selection, model: ErModel, say: (key: string, params?: object) => string): string {
  void sel; void model; void say;
  throw new Error('not built: selectionSentence');
}
