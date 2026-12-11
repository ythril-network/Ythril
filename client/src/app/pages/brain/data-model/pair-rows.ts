/**
 * The rows both side panels of the Data model tab list for a selected line and for a selected kind box (bundle-431, Q-1057, Q-1058).
 *
 * ## What it answers
 *
 * `pairLinesOf(model, pair)`: a line's relationships both ways (from, label, to, count), or, for a line from a kind box to a type, its one link
 * (the kind's word as the from end, no label, the records of that kind linking to the type).
 *
 * `kindRowsOf(model, key, isShown)`: the types a kind's records link to, each with how many, a type the shown scene leaves out dropped.
 *
 * ## What it prevents
 *
 * The statistics panel and the details panel counting one line or one kind two different ways: each had written these rows itself, so a change
 * to one (which ends a kind line has, which type counts as shown) could miss the other.
 */
import type { ErModel } from '../../../core/er-model.types';
import { kindWordKey } from '../../../core/graph-cloud/record-kinds';
import { recordKindOfBox } from './categories';
import { kindOfId, type KindKey } from './er-scene-model';

/** One relationship of a line, or a kind's link to a type: its two ends, the kind end told by its key, its label (none for a kind) and its count. */
export interface PairLine { from: string; fromKind: KindKey | null; label: string | null; to: string; count: number }

/** A type a kind's records link to, with how many. */
export interface KindRow { name: string; count: number }

/** The relationships of the line `pair` (both ways), or a kind line's one link; none when the type of a kind line is not in the model. */
export function pairLinesOf(model: ErModel, pair: { readonly a: string; readonly b: string }): PairLine[] {
  const kindEnd = kindOfId(pair.a) ?? kindOfId(pair.b);
  if (kindEnd) {
    const type = kindOfId(pair.a) ? pair.b : pair.a, t = model.entityTypes.find((x) => x.type === type);
    return t ? [{ from: kindWordKey(recordKindOfBox(kindEnd)), fromKind: kindEnd, label: null, to: type, count: t.linkedFrom[kindEnd] }] : [];
  }
  return model.relationships
    .filter((r) => (r.from === pair.a && r.to === pair.b) || (r.from === pair.b && r.to === pair.a))
    .map((r) => ({ from: r.from, fromKind: null, label: r.label, to: r.to, count: r.count }));
}

/** The types the records of kind `key` link to, each with its count, those `isShown` says the scene draws. */
export function kindRowsOf(model: ErModel, key: KindKey, isShown: (type: string) => boolean): KindRow[] {
  return model.entityTypes.filter((t) => t.linkedFrom[key] > 0 && isShown(t.type)).map((t) => ({ name: t.type, count: t.linkedFrom[key] }));
}
