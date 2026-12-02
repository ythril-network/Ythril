import type { TranslocoService } from '@jsverse/transloco';
import type { RecordCount, UnitStampNotice } from './conversion.types';
import type { PluralText } from './plural-text.service';

/** The names a sentence about a stamp's records is said with: the type, the property as the editor shows it, and the unit the records are now read in. */
export type StampWords = { type: string; property: string; unit: string };

/**
 * The sentence for the records a usual-unit change leaves out of the new bounds, from the count the save answered: how many, at least how many, or
 * that the count could not be made.
 *
 * ## What it prevents
 *
 * The same count is said under the unit field and, when the type is not on the tab, in the popup's footer. Two copies of the three-way choice would
 * let one of them read a count the server could not make as a number, or as none: `unknown` carries no number, so it is worded "could not count"
 * here and nowhere else. A literal key per branch: the plural-forms gate reads the base off the call.
 */
export function outOfBoundsText(plural: PluralText, transloco: TranslocoService, beyond: RecordCount, words: StampWords): string {
  if (beyond.counted === 'unknown') return transloco.translate('spaces.schema.unitChange.leavesBoundsUnknown', words);
  return beyond.counted === 'at_least'
    ? plural.text('spaces.schema.unitChange.leavesBoundsAtLeast', beyond.records, words)
    : plural.text('spaces.schema.unitChange.leavesBounds', beyond.records, words);
}

/**
 * The out-of-bounds sentence of a save's stamp row for a place that has no field to put it under (the popup's footer, when the type is not on the
 * Schema tab to select): the property and unit the row names. The row of a warning with no stamp names no unit and reads the property alone.
 */
export function stampNoticeText(plural: PluralText, transloco: TranslocoService, row: UnitStampNotice): string {
  return row.outOfBounds ? outOfBoundsText(plural, transloco, row.outOfBounds, { type: row.type, property: row.property, unit: row.to }) : '';
}

/** Is there anything to say about a stamp's out-of-bounds count: records beyond the bounds, or a count that could not be made? None counted is nothing to say. */
export function hasOutOfBounds(beyond: RecordCount | undefined): beyond is RecordCount {
  return beyond !== undefined && (beyond.counted === 'unknown' || beyond.records > 0);
}
