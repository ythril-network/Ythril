/**
 * The one count of a string's Unicode code points, without building an array (a pair of surrogates is one code point, a lone surrogate is one).
 *
 * ## What it prevents
 *
 * - **Two counts that drift.** The graph cloud's name bound and the schema rules' input cap each walked a string's surrogates by hand; one
 *   walk, one answer, so a name counted under one bound is counted the same under the other.
 * - **An unbounded walk over a string a caller chose.** A caller that only asks whether a string is over a bound passes the bound as `cap`
 *   and the walk stops one code point past it, so a very long string costs the cap and not its length.
 * - **A text that is saved and then refused.** A body's length limit (zod's `max`) counts code points. A check behind it that knows the same
 *   limit asks {@link overCodePoints}: `s.length` counts most emoji twice, and would refuse what the body took.
 *
 * A leaf module: it imports nothing.
 */

/**
 * The code points of `s`; with `cap`, counted only as far as `cap + 1` (a result over `cap` says only that `s` is over it, not by how much).
 */
export function codePointCount(s: string, cap: number = Number.POSITIVE_INFINITY): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    if (++n > cap) return n;
  }
  return n;
}

/** Whether `s` holds more than `cap` code points. A string of at most `cap` units is not walked. */
export function overCodePoints(s: string, cap: number): boolean {
  return s.length > cap && codePointCount(s, cap) > cap;
}
