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

/** The longest search text compiled. */
const MOST_CHARS = 200;
/** The most unbounded quantifiers (`*`, `+`, `{n,}`) a safe pattern holds. */
const MOST_UNBOUNDED = 3;
/** A counted quantifier at the start of a text: `{n}`, `{n,}` or `{n,m}`; group 1 is the comma and upper bound. */
const COUNTED = /^\{\d+(,\d*)?\}/;
/** A lookahead or lookbehind opening, read after its `(`. */
const LOOKAROUND = /^\?(=|!|<=|<!)/;

/**
 * Whether a pattern that compiles can take exponential time: a quantified group, a backreference, a lookaround, or more than
 * `MOST_UNBOUNDED` unbounded quantifiers. Escapes and character classes are read as literals, so `\(a+\)+` is one unbounded run.
 */
function isUnsafe(p: string): boolean {
  let unbounded = 0;
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === '\\') {
      const next = p[i + 1] ?? '';
      if (/[1-9]/.test(next) || (next === 'k' && p[i + 2] === '<')) return true;
      i++;
    } else if (c === '[') {
      // a class runs to its first unescaped `]`; a `]` right after the opening (or after `^`) closes it in JS, so no special case
      for (i++; i < p.length && p[i] !== ']'; i++) if (p[i] === '\\') i++;
    } else if (c === '(') {
      if (LOOKAROUND.test(p.slice(i + 1))) return true;
    } else if (c === ')') {
      const next = p[i + 1] ?? '';
      if (next === '*' || next === '+' || next === '?' || COUNTED.test(p.slice(i + 1))) return true;
    } else if (c === '*' || c === '+') {
      unbounded++;
    } else if (c === '{') {
      const m = COUNTED.exec(p.slice(i));
      if (m) {
        if (m[1] === ',') unbounded++;
        i += m[0].length - 1;
      }
    }
  }
  return unbounded > MOST_UNBOUNDED;
}

/** The search text compiled case-insensitively with the `u` flag, or why it is refused. */
export function searchRegexOf(query: string): { re: RegExp } | { refused: SearchRefusal } {
  if (!query.trim()) return { refused: 'empty' };
  if (query.length > MOST_CHARS) return { refused: 'long' };
  let re: RegExp;
  try {
    re = new RegExp(query, 'iu');
  } catch {
    return { refused: 'invalid' };
  }
  return isUnsafe(query) ? { refused: 'unsafe' } : { re };
}
