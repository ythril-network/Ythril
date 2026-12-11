/**
 * What the Data model tab's polite live region says when a selection is made (bundle-431, Q-1059; design 9.3): the selected type, line or kind
 * by its name, and how many relationships (or, for a kind, linking records) it holds, in the reader's language and plural form.
 *
 * `say(key, params)` is the caller's translator. A key whose params carry a numeric `count` is a plural base (`<base>.one|few|many|other`),
 * and the caller answers it in the plural form of the reader's language (the tab routes it through `PluralText`); any other key is a plain
 * word (a kind's word).
 *
 * What it prevents: a screen reader user who selects a box or line and hears nothing, and a sentence that counts a different thing than the
 * statistics panel does (relationships are counted by their `count`, as the panel's rows are; a relationship of a type to itself once). The
 * names are `selectionName`'s, so the sentence and the panels' headings never name one selection differently.
 */
import type { ErModel } from '../../../core/er-model.types';
import { KIND_KEYS, kindId, type KindKey } from './er-scene-model';
import { selectionName, type Selection } from './selection';

/** The kind a box id stands for, or null for a type's box. */
const kindOfId = (id: string): KindKey | null => KIND_KEYS.find((k) => kindId(k) === id) ?? null;

/** The relationships between two types (both ways), or of one type with any other end (`b` null), by their count; one to itself once. */
function relationshipsOf(model: ErModel, a: string, b: string | null): number {
  return model.relationships
    .filter((r) => (b === null ? r.from === a || r.to === a : (r.from === a && r.to === b) || (r.from === b && r.to === a)))
    .reduce((sum, r) => sum + r.count, 0);
}

/** The records of a kind that link to a type, or to any type (`type` null). */
function linksOf(model: ErModel, key: KindKey, type: string | null): number {
  return model.entityTypes.filter((t) => type === null || t.type === type).reduce((sum, t) => sum + t.linkedFrom[key], 0);
}

export function selectionSentence(sel: Selection, model: ErModel, say: (key: string, params?: object) => string): string {
  const word = (key: string): string => say(key);
  if (sel.kind === 'type') return say('brain.dataModel.live.type', { name: sel.id, count: relationshipsOf(model, sel.id, null) });
  if (sel.kind === 'record-kind') return say('brain.dataModel.live.kind', { name: selectionName(sel, word), count: linksOf(model, sel.key, null) });
  const nameOf = (id: string): string => {
    const k = kindOfId(id);
    return selectionName(k ? { kind: 'record-kind', key: k } : { kind: 'type', id }, word);
  };
  const ka = kindOfId(sel.a), kb = kindOfId(sel.b);
  const count = ka ? linksOf(model, ka, sel.b) : kb ? linksOf(model, kb, sel.a) : relationshipsOf(model, sel.a, sel.b);
  return say('brain.dataModel.live.pair', { a: nameOf(sel.a), b: nameOf(sel.b), count });
}
