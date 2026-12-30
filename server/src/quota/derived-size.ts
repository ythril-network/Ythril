/**
 * How much an accepted write will still take once its vectors are computed (Q-982).
 *
 * ## What it prevents
 *
 * A vector is stored after the write that owes it, and is most of a short record: 100,000 facts of 300 bytes bring about 1 GB after them. A limit that
 * counted what is stored alone would accept all of them and be passed hours later, with nobody left to refuse. So a write asks for the room of what it
 * derives too, and a space's figure counts what still waits. Both ask here, so that a write is not promised one size and counted with another.
 *
 * A leaf without imports: the writers and the measurement reach it from both sides.
 */

/** What one field of a BSON document costs beside its name and its value: the byte that names its type, and the one that ends its name. */
const FIELD_BYTES = 2;
const DOUBLE_BYTES = 8;
/** An embedded document or array: its length in front, and the byte that ends it. */
const DOCUMENT_BYTES = 5;
const VECTOR_FIELD = 'embedding';
/** A position is written in decimal digits: the first one with a digit more is ten times the last such one. */
const DECIMAL = 10;

/** What a vector takes in the record that holds it. It is stored as an array of doubles, and an array names each of its fields by the position. */
export function vectorBytes(dimensions: number): number {
  let digits = Math.max(0, dimensions);
  for (let longer = DECIMAL; longer < dimensions; longer *= DECIMAL) digits += dimensions - longer;
  return FIELD_BYTES + VECTOR_FIELD.length + DOCUMENT_BYTES + dimensions * (FIELD_BYTES + DOUBLE_BYTES) + digits;
}

/** The fields of a stored part beside its text and its vector: ids, path, heading, times. */
const PART_FIELDS_BYTES = 400;
/** A part holds its text twice: as it is read, and as it was handed to the model, which the word search reads. */
const TEXT_COPIES = 2;

/** What a text file of `bytes`, cut into `parts`, brings beside itself when it is processed. */
export function textPartsBytes(bytes: number, parts: number, dimensions: number): number {
  return TEXT_COPIES * bytes + parts * (PART_FIELDS_BYTES + vectorBytes(dimensions));
}
