/**
 * A search text as a regular expression, or why it is refused (bundle-431, Q-1056; design 10.1).
 *
 * ## What it answers
 *
 * `searchRegexOf(query)`: the compiled pattern (flags `iu`), or a refusal: `empty` for an empty or blank text (a search for everything is no
 * search), `long` past 200 characters, `unsafe` for a shape that can take exponential time (a quantified group, a backreference, a lookahead or
 * lookbehind, more than three unbounded quantifiers), `invalid` for a pattern that does not compile.
 *
 * ## What it prevents
 *
 * A pattern typed in a search field that freezes the tab (catastrophic backtracking such as `([a-z]+d?)+$` or `(.*a){12}$`): the guard is inside the
 * one function that compiles a search pattern, so no caller can compile one without it. It covers every shape the schema package's
 * `hasReDoSRisk` refuses, without importing that package's root entry into the client.
 */

/** Why a search text is not compiled. */
export type SearchRefusal = 'empty' | 'invalid' | 'unsafe' | 'long';

/** The search text compiled case-insensitively with the `u` flag, or why it is refused. */
export function searchRegexOf(query: string): { re: RegExp } | { refused: SearchRefusal } {
  void query;
  throw new Error('not built: searchRegexOf');
}
