/**
 * A field of a projection that hands over a stored name whole, or only the fact that it is too long.
 *
 * ## The question it answers
 *
 * "What is this record called, as far as a name of at most `max` characters goes?" For a reader that goes through many records and groups them by
 * a name: it needs the names it can show, and of the others no more than that they are there.
 *
 * ## What it guarantees
 *
 * - A text of up to `max` characters comes as it is stored.
 * - A longer one comes as {@link TOO_LONG}, so what the database sends and what the reader holds follow the number of records and not the length
 *   of their texts.
 * - A value that is no text, or none at all, is left out of the row: the reader sees `undefined` in each of these cases.
 *
 * Characters are counted as code points. A limit of `max` units of a JavaScript string never lets a longer name through than that, so a name it
 * lets through always comes whole.
 */

/** What stands in the row for a name that is longer than asked for. */
export const TOO_LONG = true;

/** A name as {@link namedWithin} hands it over. */
export type NameRead = string | typeof TOO_LONG | undefined;

export function namedWithin(field: string, max: number): object {
  if (!field || field.startsWith('$')) throw new RangeError('namedWithin: the field is a document path, not an expression');
  const value = `$${field}`;
  return {
    $cond: [
      { $eq: [{ $type: value }, 'string'] },
      { $cond: [{ $lte: [{ $strLenCP: value }, max] }, value, TOO_LONG] },
      '$$REMOVE',
    ],
  };
}
