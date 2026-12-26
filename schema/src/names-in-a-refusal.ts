/**
 * How a refusal quotes and lists names: each as JSON writes it, the first few in one order, and how many there are more.
 *
 * ## What it prevents
 *
 * One contradiction can name every type of a schema: a ring of a thousand types, a thousand labels that claim one inverse name. Listed whole in each of a
 * thousand sentences they are an answer far larger than the schema, which nobody reads to its end. A list that is only cut is no better, since a reader
 * takes the ten for all. A leaf without imports, so the closure entry a browser loads reads the same number as the server's refusals (`text.ts` hands it on).
 */

/**
 * How many names or issues of one refusal are shown before the rest are counted: the issues of a failed parse (`refusalOfParse`), the
 * unknown keys a write is told about (`answerUnknownWriteFields`), and the fields a schema refusal's sentence names
 * (`describeUpdateViolations`, a refused merge). One number, so they read alike.
 */
export const REFUSAL_NAMES_MAX = 10;

/** The words for what a list leaves out. */
export const andMore = (left: number): string => `…(+${left} more)`;

/** The first {@link REFUSAL_NAMES_MAX} of `parts` joined, and how many more there are of `total` (the length of `parts`, unless the caller cut it before). */
export function firstOf(parts: readonly string[], separator = ', ', total = parts.length): string {
  const shown = parts.length > REFUSAL_NAMES_MAX ? parts.slice(0, REFUSAL_NAMES_MAX) : parts;
  const text = shown.join(separator);
  return total > shown.length ? `${text} ${andMore(total - shown.length)}` : text;
}

/** A name as a refusal quotes it: the one quoting of every closure and declaration refusal. */
export const q = (name: string): string => JSON.stringify(name);

const HIGH_SURROGATE = 0xD800;
const LOW_SURROGATE = 0xDC00;

/** Order two texts by their code points (never UTF-16 units, where an astral character sorts before U+FF5E). */
export function byCodePoint(a: string, b: string): number {
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i++) {
    if (a.charCodeAt(i) === b.charCodeAt(i)) continue;
    // Two characters beyond U+FFFF can share their first unit: the code points then differ where that unit stands.
    const before = i > 0 ? a.charCodeAt(i - 1) : 0;
    const from = before >= HIGH_SURROGATE && before < LOW_SURROGATE ? i - 1 : i;
    return a.codePointAt(from)! - b.codePointAt(from)! || a.codePointAt(i)! - b.codePointAt(i)!;
  }
  return a.length - b.length;
}

/** The first `most` of `names` in code-point order, and how many names there are. Only what is shown is brought into order: a list can be as long as the schema. */
function firstInOrder(names: Iterable<string>, most: number): { readonly first: readonly string[]; readonly total: number } {
  const first: string[] = [];
  let total = 0;
  for (const name of names) {
    total += 1;
    if (first.length === most && byCodePoint(name, first[most - 1]!) >= 0) continue;
    let at = first.length;
    while (at > 0 && byCodePoint(name, first[at - 1]!) < 0) at -= 1;
    first.splice(at, 0, name);
    if (first.length > most) first.pop();
  }
  return { first, total };
}

/** Names as a refusal quotes them, in code-point order (the order the readings list them in), the first few and the number of the rest: the one list of every sentence. */
export function quoteAll(names: Iterable<string>): string {
  const { first, total } = firstInOrder(names, REFUSAL_NAMES_MAX);
  return firstOf(first.map(q), ', ', total);
}

/** For the members of one set, each told of all the others ({@link quoteAll} without itself): what their sentences share is brought into order once. */
export function quoteOthers(members: Iterable<string>): (self: string) => string {
  const { first, total } = firstInOrder(members, REFUSAL_NAMES_MAX + 1);
  return self => firstOf(first.filter(name => name !== self).slice(0, REFUSAL_NAMES_MAX).map(q), ', ', total - 1);
}
