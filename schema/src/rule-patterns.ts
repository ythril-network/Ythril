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

/** What one part of a pattern adds to its parts, by what the engine makes of it. */
const PARTS = Object.freeze({
  /** A character, a class, an escape, an anchor. */
  one: 1,
  /** What `+` and `?` add to what they stand behind. */
  repeated: 1,
  /** What `*` adds, whose body may be empty. */
  anyNumber: 2,
  /** What `|` adds, with an alternative that may be empty. */
  alternative: 2,
  /** What a group adds around its content: where it begins, where it ends, and content that may be empty. */
  group: 3,
  /** What a group that is not numbered adds: content that may be empty. */
  plainGroup: 1,
  /** What every pattern has beside its text: its begin, its end, and a text that may be empty. */
  pattern: 3,
});

/** A count behind a part, as the engine reads one: no leading zero, or it is text. */
const COUNT = /\{(0|[1-9]\d*)(?:(,)(0|[1-9]\d*)?)?\}/y;
/** An escape: a class or a character named in braces, a character by its hexadecimal or octal number, or a backslash and one character. */
const ESCAPE = /\\(?:[pP]\{[^}]*\}|x\{[^}]*\}|x[\da-fA-F]{2}|[1-7][0-7]{1,2}|0[0-7]{0,2}|[^])/uy;
/** An escape that stands for a class of characters, so that no range begins at it. */
const CLASS_ESCAPE = /\\(?:[pP](?:\{[^}]*\}|[^])|[dDsSwW])/uy;
/** The head of a group that is no plain `(`: flags alone, flags with content, or a name. */
const GROUP_HEAD = /\(\?(?:(P?<[^>]*>)|[A-Za-z-]*([:)]))/y;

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
  const named = pattern.startsWith('[:', at) ? pattern.indexOf(':]', at + 1) : -1;
  if (named >= 0) return named + 2;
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
  let sum: number = PARTS.pattern; // what is finished in the group in hand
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
    if (pattern.startsWith('\\Q', i)) {
      const end = pattern.indexOf('\\E', i + 2);
      for (const _ of pattern.slice(i + 2, end < 0 ? pattern.length : end)) add(PARTS.one);
      i = end < 0 ? pattern.length : end + 2;
    } else if (c === '[') {
      add(PARTS.one);
      i = afterClass(pattern, i);
    } else if (c === '(') {
      const head = matchAt(GROUP_HEAD, pattern, i);
      i += head ? head[0].length : 1;
      if (head?.[2] === ')') continue; // flags alone open no group
      add(0);
      open.push({ before: sum, adds: head?.[2] === ':' ? PARTS.plainGroup : PARTS.group });
      sum = 0;
    } else if (c === ')') {
      close();
      i++;
    } else if (c === '|') {
      add(PARTS.alternative);
      add(0);
      i++;
    } else if (c === '*' || c === '+' || c === '?') {
      last += c === '*' ? PARTS.anyNumber : PARTS.repeated;
      i++;
    } else {
      const count = c === '{' ? matchAt(COUNT, pattern, i) : null;
      if (count) {
        const least = Number(count[1]), most = count[3] === undefined ? least : Number(count[3]);
        const times = Math.max(least, most, 1);
        last = count[2] ? times * (last + PARTS.repeated) + PARTS.repeated : times * last;
        i += count[0].length;
      } else {
        add(PARTS.one);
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
