/**
 * The colour of a record type's swatch in the Graph tab's side lists (bundle-441, vet g1: rows show the type swatch).
 *
 * The cloud draws type k in `TYPE_PALETTE[k]`, which repeats the `--graph-type-N` tokens of styles.scss (N counted from 1). A list row names its
 * type by the same token, so a row's swatch and its dot are one colour; a type past the palette's end is drawn grey in the cloud and muted here.
 *
 * What it prevents: a list that colours a type by its own reckoning (an index off by one against the 1-based tokens, a literal colour), so a
 * swatch disagrees with the dot it stands for.
 */
import type { GraphCloud } from '../../core/graph-cloud/cloud';
import { TYPE_PALETTE } from '../../core/graph-cloud/renderer';

/** The tokens are numbered from this, the palette's indexes from 0. */
const FIRST_TOKEN = 1;
/** The swatch of a type the palette has no colour for. */
const OTHER_SWATCH = 'var(--text-muted)';

/** The CSS colour of the swatch for the type at `typeIndex` in a cloud's type table. */
export function typeSwatch(typeIndex: number): string {
  return typeIndex >= 0 && typeIndex < TYPE_PALETTE.length ? `var(--graph-type-${typeIndex + FIRST_TOKEN})` : OTHER_SWATCH;
}

/** The swatch of record `i`'s type. */
export function recordSwatch(cloud: GraphCloud, i: number): string {
  return typeSwatch(cloud.type[i] ?? -1);
}

/** The swatch of the type named `name`: the first index the cloud's type table holds it at. */
export function namedTypeSwatch(cloud: GraphCloud, name: string): string {
  return typeSwatch(cloud.types.indexOf(name));
}
