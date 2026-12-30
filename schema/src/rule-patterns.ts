/**
 * The literal patterns a rule hands to `matches()`: how many parts one has, and that it is built once while one rule is judged or run.
 *
 * ## The size of a pattern
 *
 * A pattern is as large as it is with every count written out: `[a-z]{3}` is `[a-z][a-z][a-z]`, three parts, and `(ab){2}` is `(ab)(ab)`. {@link patternParts}
 * reads that number off the text, the counts multiplied and nothing written out. It is never lower than the number of instructions the regex engine
 * makes of the pattern (`a-pattern-is-counted-with-its-counts-written-out.test.js` holds the two together), so a limit on the one is a limit on the other.
 *
 * A pattern the engine refuses may get any number here: the engine says what is wrong with it.
 */

// What each piece of a pattern adds to its parts, by what the engine makes of it.
/** A character, a class, an escape, an anchor. */
const ONE = 1;
/** What `+` and `?` add to what they stand behind. */
const REPEATED = 1;
/** What `*` adds, whose body may be empty. */
const ANY_NUMBER = 2;
/** What `|` adds, with an alternative that may be empty. */
const ALTERNATIVE = 2;
/** What a group adds around its content: where it begins, where it ends, and content that may be empty. */
const GROUP = 3;
/** What a group that is not numbered adds: content that may be empty. */
const PLAIN_GROUP = 1;
/** What every pattern has beside its text: its begin, its end, and a text that may be empty. */
const PATTERN = 3;

/** Where a text begins and ends that is taken letter by letter. */
const [LITERAL, LITERAL_END] = ['\\Q', '\\E'];
/** Where a named class begins and ends. */
const [NAMED, NAMED_END] = ['[:', ':]'];
/** A count behind a part, as the engine reads one: no leading zero, or it is text. */
const COUNT = /\{(?<least>0|[1-9]\d*)(?<range>,(?<most>0|[1-9]\d*)?)?\}/y;
/** An escape: a class or a character named in braces, a character by its hexadecimal or octal number, or a backslash and one character. */
const ESCAPE = /\\(?:[pP]\{[^}]*\}|x\{[^}]*\}|x[\da-fA-F]{2}|[1-7][0-7]{1,2}|0[0-7]{0,2}|[^])/uy;
/** An escape that stands for a class of characters, so that no range begins at it. */
const CLASS_ESCAPE = /\\(?:[pP](?:\{[^}]*\}|[^])|[dDsSwW])/uy;
/** The head of a group that is no plain `(`: flags alone, flags with content, or a name. */
const GROUP_HEAD = /\(\?(?:P?<[^>]*>|[A-Za-z-]*(?<end>[:)]))/y;

/** The match of the sticky `expression` at `at`. */
function matchAt(expression: RegExp, text: string, at: number): RegExpExecArray | null {
  expression.lastIndex = at;
  return expression.exec(text);
}

/** Where the character or the escape at `at` ends. */
function afterCharacter(pattern: string, at: number): number {
  return at + (matchAt(ESCAPE, pattern, at)?.[0].length ?? String.fromCodePoint(pattern.codePointAt(at)!).length);
}

/** Where the member of a class at `at` ends: a named class (`[:alpha:]`), a class by its escape (`\d`), or a character with the range it begins (`a-z`). */
function afterMember(pattern: string, at: number): number {
  const named = pattern.startsWith(NAMED, at) ? pattern.indexOf(NAMED_END, at + 1) : -1;
  if (named >= 0) return named + NAMED_END.length;
  const escape = matchAt(CLASS_ESCAPE, pattern, at);
  if (escape) return at + escape[0].length;
  const end = afterCharacter(pattern, at);
  const range = pattern[end] === '-' && end + 1 < pattern.length && pattern[end + 1] !== ']';
  return range ? afterCharacter(pattern, end + 1) : end;
}

/** Where the class that begins at `at` ends, read member by member as the engine reads it: at the first `]` that is not its first member. */
function afterClass(pattern: string, at: number): number {
  let i = at + 1;
  if (pattern[i] === '^') i++;
  for (let first = true; i < pattern.length && (first || pattern[i] !== ']'); first = false) i = afterMember(pattern, i);
  return i + 1;
}

/** The parts of `pattern` with every count written out; never lower than the instructions the engine makes of it. */
export function patternParts(pattern: string): number {
  /** For each open group: the parts of what stands before it, and what the group itself adds. */
  const open: { before: number; adds: number }[] = [];
  let sum: number = PATTERN; // what is finished in the group in hand
  let last = 0; // the part that a count, a star or a question mark would repeat
  const add = (parts: number): void => { sum += last; last = parts; };
  const close = (): void => {
    const group = open.pop();
    if (!group) return;
    last = sum + last + group.adds;
    sum = group.before;
  };
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i]!;
    if (pattern.startsWith(LITERAL, i)) {
      const begin = i + LITERAL.length, end = pattern.indexOf(LITERAL_END, begin);
      for (const _ of pattern.slice(begin, end < 0 ? pattern.length : end)) add(ONE);
      i = end < 0 ? pattern.length : end + LITERAL_END.length;
    } else if (c === '[') {
      add(ONE);
      i = afterClass(pattern, i);
    } else if (c === '(') {
      const head = matchAt(GROUP_HEAD, pattern, i), end = head?.groups?.['end'];
      i += head ? head[0].length : 1;
      if (end === ')') continue; // flags alone open no group
      add(0);
      open.push({ before: sum, adds: end === ':' ? PLAIN_GROUP : GROUP });
      sum = 0;
    } else if (c === ')') {
      close();
      i++;
    } else if (c === '|') {
      add(ALTERNATIVE);
      add(0);
      i++;
    } else if (c === '*' || c === '+' || c === '?') {
      last += c === '*' ? ANY_NUMBER : REPEATED;
      i++;
    } else {
      const count = c === '{' ? matchAt(COUNT, pattern, i) : null;
      if (count) {
        const { least, range, most } = count.groups!;
        const times = Math.max(Number(least), Number(most ?? least), 1);
        last = range ? times * (last + REPEATED) + REPEATED : times * last;
        i += count[0].length;
      } else {
        add(ONE);
        i = afterCharacter(pattern, i);
      }
    }
  }
  while (open.length > 0) close();
  return sum + last;
}

/** A built pattern, as the rule engine asks it. */
export interface BuiltPattern { test(text: string): boolean }

/** The patterns built while one rule is judged or run, by their text. */
let held: Map<string, BuiltPattern> | undefined;

/** Run `run` with each pattern built at most once in it. */
export function withPatternsHeld<T>(run: () => T): T {
  if (held) return run();
  held = new Map();
  try { return run(); } finally { held = undefined; }
}

/** `build`, which inside {@link withPatternsHeld} is asked once for each pattern. */
export function builtOnce(build: (pattern: string) => BuiltPattern): (pattern: string) => BuiltPattern {
  return (pattern) => {
    const there = held?.get(pattern);
    if (there) return there;
    const built = build(pattern);
    held?.set(pattern, built);
    return built;
  };
}
