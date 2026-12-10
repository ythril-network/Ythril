/**
 * The kinds of record, in the server's `REF_KINDS` order (server/src/config/types-knowledge.ts), and the word each kind is called by.
 *
 * ## What it prevents
 *
 * The same list, or the same word, written on several surfaces that drift apart: the Graph tab's cloud reads a record's kind as an index into
 * this list, a relation's end kind is checked against it (record-relations.ts), and the Data model scene names its kind boxes by `kindWordKey`.
 * A fifth kind, or a renamed word, is one edit here.
 */

/** The four kinds, in the order the server names them and the cloud indexes them. */
export const RECORD_KINDS = ['entity', 'fact', 'chrono', 'file'] as const;

export type RecordKind = (typeof RECORD_KINDS)[number];

/** The entity's index in `RECORD_KINDS`, which the cloud's per-record `kind` array holds: the one kind a type filter applies to. A spec holds it to the list. */
export const ENTITY_KIND = 0;

/** Each kind's word, by the key the i18n files hold: an entity is named as the Brain tab names entities, a fact by its own word (Memories). */
const KIND_WORD_KEY: Readonly<Record<RecordKind, string>> = {
  entity: 'brain.tab.entities',
  fact: 'brain.dataModel.kind.facts',
  chrono: 'brain.tab.chrono',
  file: 'brain.tab.files',
};

/** The i18n key of a kind's word. */
export function kindWordKey(kind: RecordKind): string {
  return KIND_WORD_KEY[kind];
}

/** Whether `value` is one of the kinds; anything else (undefined, an older or unknown word) is not. */
export function isRecordKind(value: unknown): value is RecordKind {
  return typeof value === 'string' && (RECORD_KINDS as readonly string[]).includes(value);
}
