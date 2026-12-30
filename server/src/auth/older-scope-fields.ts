/**
 * The scope fields from before the rights matrix, and the ONE place that keeps them out of an answer.
 *
 * ## What it prevents
 *
 * What a token may do is its `rights`. Two records still hold the older fields as well: a token stored before 3.1, which keeps them beside
 * the `rights` that were derived from them, and the identity of a sign-in, which is built from them per request.
 * An edit of the `rights` does not move them, so an answer that carried them could say `admin: true` of a token that is none any more.
 *
 * ## Who asks it
 *
 * `listTokens`, which every door that answers a token from the store reads, and `GET /api/tokens/me`, which answers the caller's own record.
 * The create answers the record it has just built, which never holds them.
 */
export const OLDER_SCOPE_FIELDS = ['spaces', 'admin', 'readOnly'] as const;
export type OlderScopeField = (typeof OLDER_SCOPE_FIELDS)[number];

/** `row` without the older scope fields. The record itself is left as it is. */
export function withoutOlderScope<T extends object>(row: T): Omit<T, OlderScopeField> {
  const out: Partial<Record<OlderScopeField, unknown>> & T = { ...row };
  for (const field of OLDER_SCOPE_FIELDS) delete out[field];
  return out;
}
