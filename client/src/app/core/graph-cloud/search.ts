/**
 * Search by name over the cloud (bundle-441, Q-1082; design 5.4, guard G2).
 *
 * ## What it answers
 *
 * `searchMatches(cloud, text, dot)`: every shown record whose folded name holds the folded text, most connected first, ties by index. A name
 * and a text are folded alike (`foldName`: lowercase, NFC, every whitespace run one dash); the text's leading and trailing whitespace is
 * dropped first, and an empty or blank text matches nothing.
 *
 * ## What it prevents
 *
 * - A hidden record offered as a match: the visibility is a required argument, a record whose byte is not 1 is skipped, and a visibility that
 *   is not one per record throws a `RangeError` instead of being read as "everything shown".
 * - A first keystroke that misses the budget at 100k records: no name is folded and nothing is sorted here. The parse folds every name and
 *   builds the degree order once (`GraphCloud.folded`, `GraphCloud.byDegree`), `editRecord` refolds the record it renames, and a pass is one
 *   walk of that order.
 */
import { assertPerRecord } from './bitset-length';
import type { GraphCloud } from './cloud';
import { foldName } from './fold-name';

export { foldName } from './fold-name';

/** Whether `text` searches at all: a text that folds to nothing matches nothing and is no search, so the lists show what they show unsearched. */
export function isSearching(text: string): boolean {
  return foldName(text.trim()) !== '';
}

/** The shown records whose name holds `text`, most connected first, ties by index; none for an empty or blank text. */
export function searchMatches(cloud: GraphCloud, text: string, dot: Uint8Array): Int32Array {
  assertPerRecord(cloud, dot, 'searchMatches dot');
  if (!isSearching(text)) return new Int32Array(0);
  const wanted = foldName(text.trim());
  const order = cloud.byDegree, folded = cloud.folded;
  const out = new Int32Array(order.length);
  let k = 0;
  for (let j = 0; j < order.length; j++) {
    const i = order[j];
    if (dot[i] === 1 && folded[i].includes(wanted)) out[k++] = i;
  }
  return out.slice(0, k);
}
