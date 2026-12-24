import { rowsOf, type WireRow } from './refusal-text';

/**
 * A successful write's answer, split into the RECORD and the `warnings` it carried.
 *
 * Under `warn` mode (and for a violation a strict space does not block) the server stores the record and answers it with
 * `warnings: Row[]`. The record is what the lists and the drawer hold, and the warnings are not part of it: keeping them on the
 * record would put a transient answer into every list row and into the next save's body. Every editor takes the answer apart here,
 * so no surface reads the field its own way - and a surface that never reads it is the defect this module exists for.
 *
 * Only a list of rows counts: anything else the field could be is no warning at all.
 */
export function splitWriteWarnings<T extends object>(answer: T): { record: T; warnings: WireRow[]; truncated: boolean } {
  // An answer without the field is the record itself, not a copy of it: a host that compares what it saved by identity keeps working.
  if (!('warnings' in answer) && !('warningsTruncated' in answer)) return { record: answer, warnings: [], truncated: false };
  const { warnings, warningsTruncated, ...record } = answer as T & { warnings?: unknown; warningsTruncated?: unknown };
  const rows = rowsOf(warnings);
  // `warningsTruncated: true` is the server saying it cut the list (twenty rows, on both doors): the notice says rows were left out.
  return { record: record as T, warnings: rows, truncated: warningsTruncated === true && rows.length > 0 };
}

interface LinkLists { linkEntities?: string[]; linkFacts?: string[]; linkChronos?: string[] }

/**
 * A saved record with the links its save left it (Q-1140).
 *
 * The answer to a save names no links, and an update reads an empty list as "detach all": a form filled from the bare answer would
 * detach every link with its next save. A list the save did not send stays as the record had it, and stays absent where nobody read
 * it. An entity the warnings name as deleted meanwhile is left out: the server did not keep that link.
 */
export function withSavedLinks<T extends LinkLists>(answer: T, was: LinkLists | null, sent: LinkLists, warnings: readonly WireRow[]): T {
  const gone = goneLinkTargets(warnings);
  const lists: LinkLists = {};
  for (const field of ['linkEntities', 'linkFacts', 'linkChronos'] as const) {
    const held = answer[field] ?? sent[field] ?? was?.[field];
    // Copied: a form goes on editing the list it sent.
    if (held) lists[field] = held.filter(id => field !== 'linkEntities' || !gone.has(id));
  }
  return { ...answer, ...lists };
}

/** The entities a save's warnings say it did not link, because each was deleted meanwhile: the reason starts with the code. */
export function goneLinkTargets(warnings: readonly WireRow[]): ReadonlySet<unknown> {
  return new Set(warnings.filter(w => w.field === 'linkEntities' && w.reason?.startsWith('link_target_removed')).map(w => w.value));
}
