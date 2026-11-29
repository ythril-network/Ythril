/**
 * Does this record's text share terms with the query? The candidate filter of recall's fresh-write scan for records with no vector
 * (Q-980).
 *
 * ## What it prevents
 *
 * A record saved without waiting has no vector until its job runs, so recall cannot score it from the store. Embedding every such
 * record in the window at recall time would cost up to the scan's cap in model calls per recall in a space being bulk-written. This
 * picks the few worth embedding: those sharing a counted word with the query. It is loose on purpose: it only decides which records
 * get embedded, and the measured vector score decides where they rank, so a record never ranks by this match.
 *
 * Pure: no store, no model. Both sides are case-folded and diacritic-stripped (NFKD), split into letter-and-digit runs; a run counts
 * when it has three or more characters or holds a digit (an article number, a form id). The query keeps at most
 * {@link MAX_QUERY_TERMS} distinct terms, so a pasted paragraph costs no more than a sentence.
 */

/** The most distinct query terms the match compares. */
export const MAX_QUERY_TERMS = 32;

/** A run of fewer letters (and no digit) is too common to pick a candidate by ("of", "to"). */
const MIN_TERM_CHARS = 3;

/** The counted terms of a text, distinct, in first-seen order. */
export function textTerms(text: string): string[] {
  const folded = text.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
  const out = new Set<string>();
  for (const run of folded.match(/[\p{L}\p{N}]+/gu) ?? []) {
    if ([...run].length >= MIN_TERM_CHARS || /\p{N}/u.test(run)) out.add(run);
  }
  return [...out];
}

/** A record the match looks at: its id, where it landed, and the text it is matched by. */
export interface TextCandidate {
  _id: string;
  pos: number;
  text: string;
}

/**
 * The records that share at least one counted term with the query, best first: by coverage (the share of the query's terms the
 * record holds), then newest landing, then id. Empty when the query has no counted term.
 */
export function matchFreshText<C extends TextCandidate>(query: string, rows: readonly C[]): Array<C & { coverage: number }> {
  const terms = textTerms(query).slice(0, MAX_QUERY_TERMS);
  if (terms.length === 0) return [];
  const out: Array<C & { coverage: number }> = [];
  for (const row of rows) {
    const held = new Set(textTerms(row.text));
    const shared = terms.filter(t => held.has(t)).length;
    if (shared > 0) out.push({ ...row, coverage: shared / terms.length });
  }
  return out.sort((a, b) => b.coverage - a.coverage || b.pos - a.pos || (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));
}
