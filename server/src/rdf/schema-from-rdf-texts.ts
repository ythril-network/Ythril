/**
 * The texts and the lists of one reading of a schema file, and the count of what the reading costs (Q-1255).
 *
 * ## What it prevents
 *
 * - **Work nobody counts.** The number of a file's statements is bounded, what reading them costs is not: many statements may name one node, one text or
 *   one list, and each reader follows every one. A reader that has to say itself what its work costs forgets some of it. So no reader counts: whatever a
 *   file can make long is handed out by this module, and handing it out is what counts. A {@link Text} gives nobody its characters and an {@link Items}
 *   nobody its members in any other way, so the compiler refuses a walk that is not counted.
 * - **A text worked on again for each thing that names it.** The same text is one record, so two mentions of a long address are compared, and looked up,
 *   in one step. What is worked out from a text ({@link Texts.reading}) is worked out once for the whole reading.
 * - **An answer larger than the reading.** A text that is written into the answer counts for its length as JSON, each time ({@link Text.write}),
 *   whatever many types share it, and so does a number.
 * - **A long text looked up by itself.** A text over 16,383 characters is looked up by its digest.
 *
 * Past {@link SCHEMA_RDF_MAX_READS} the reading ends ({@link SchemaReadsExceeded}), and the file is refused whole. What the finished types are judged by
 * is the schema package's, and what that costs is no part of this count.
 *
 * Pure: no store, no file, no network.
 */
import { createHash } from 'node:crypto';
import { byCodePoint } from '@ythril-network/schema/internal';

/** The most statements a schema file may hold: a schema is a few thousand; above this the reader answers `too-large` and reads nothing. */
export const SCHEMA_RDF_MAX_QUADS = 500_000;
/**
 * The most one reading of a file may cost, in the units below. An export of {@link SCHEMA_RDF_MAX_QUADS} statements stays under it, with types in one long
 * line, and with long names and descriptions. Only types that name 32 parents each below some hundred others reach it with fewer: such a type goes up over
 * every relation above it. What a file can spend it on is mixed, since work on a statement needs the statement: no file that was tried took more than half a
 * minute or held more than a gigabyte.
 */
export const SCHEMA_RDF_MAX_READS = 1_250_000_000;

// The weights. A unit is about 20 ns of time or one byte that is held, whichever a kind of work needs more of; one character of a text costs one.
/** What it costs to go through a list, beside its members: an empty one takes its time too. */
const WALK_COST = 5;
/** What each member costs that a list hands out: it lies anywhere in memory, and so does what is asked of it. */
const STEP_COST = 12;
/** What each comparison of a sort costs. */
const SORTED_COST = 3;
/** What a member costs that a list keeps. */
const MEMBER_COST = 12;
/** What a list costs beside its members. */
const LIST_COST = 40;
/** What it costs to find the record of a text, and to ask for an answer that is worked out already. */
const ASK_COST = 10;
/**
 * What each character costs that a statement states: the statements are held until the file is read, each with texts of its own, and a character outside
 * Latin takes two bytes.
 */
export const STATED_COST = 3;
/** What the record of a text costs, once for the text. */
const TEXT_COST = 80;
/** What a thing costs that is kept until the file is read: a claim, an entry of the answer, an answer about a text. */
const KEPT_COST = 100;
/**
 * What each character costs that a type schema holds, as JSON writes it: the answer sends the types whole, and their text is written out twice on the
 * way. So the JSON of all types of a reading takes less than half of the longest text there can be.
 */
const BUILT_COST = 6;
/** How many characters an entry of the report names for the cost of one: it holds the texts of the file themselves, and a door writes out the first entries only. */
const REPORTED_AT_ONCE = 4;
/** How many characters two texts are compared by for the cost of one comparison. */
const COMPARED_AT_ONCE = 16;
/** The longest text that is looked up by itself; a longer one is looked up by its digest. */
const HASHED_MAX = 16_383;

/** The reading of a file costs more than it may. Only `schemaFromRdf` catches it: nothing is built from a file read in part. */
export class SchemaReadsExceeded extends Error {
  override readonly name = 'SchemaReadsExceeded';
  constructor(readonly limit: number) { super(`the reading of a schema file costs more than ${limit}`); }
}

/** What a reading may still cost. */
class Count {
  #left: number;
  constructor(readonly limit: number) { this.#left = limit; }
  /** @throws SchemaReadsExceeded */
  take(cost: number): void {
    this.#left -= cost;
    if (this.#left < 0) throw new SchemaReadsExceeded(this.limit);
  }
}

/** The characters of a text, for this module alone: a reader asks for what it needs ({@link Texts.reading}) or writes the text out. */
let charactersOf: (text: Text) => string;

/** One text of the file (an address, a label, a name): the same record for every mention. */
export class Text {
  static { charactersOf = text => text.#characters; }
  readonly #characters: string;
  readonly #count: Count;
  #written: number | undefined;

  constructor(characters: string, count: Count) {
    this.#characters = characters;
    this.#count = count;
  }

  get length(): number { return this.#characters.length; }
  /** Is it `constant`? For a term the reader knows: it costs what the constant is long. */
  is(constant: string): boolean { return this.#characters === constant; }
  /** Is it one of `constants`? */
  isOneOf(constants: readonly string[]): boolean { return constants.includes(this.#characters); }
  /** Does it start with `constant`? */
  startsWith(constant: string): boolean { return this.#characters.startsWith(constant); }
  /** How long JSON writes it, its quotes among them. It is worked out once, which what the file stated it for has paid. */
  get written(): number { return this.#written ??= writtenLength(this.#characters); }
  /** The text for the answer, which holds a copy of it each time. */
  write(): string {
    this.#count.take(this.written);
    return this.#characters;
  }
  /** The text for an entry of the report. */
  report(): string {
    this.#count.take(Math.ceil(this.#characters.length / REPORTED_AT_ONCE));
    return this.#characters;
  }
  /** Its first `count` characters, for a text that shows no more of it. */
  start(count: number): string {
    this.#count.take(Math.min(count, this.#characters.length));
    return this.#characters.slice(0, count);
  }
  /** Its place beside `other` by their code units. */
  compare(other: Text): number { return this.#besides(other, byCodeUnit); }
  /** Its place beside `other` by their code points. */
  compareByCodePoint(other: Text): number { return this.#besides(other, byCodePoint); }
  /** An order goes through both texts and makes no copy of them. It is one of this module, never a caller's: what that does with a text nobody counts. */
  #besides(other: Text, order: (a: string, b: string) => number): number {
    this.#count.take(SORTED_COST + Math.ceil(Math.min(this.length, other.length) / COMPARED_AT_ONCE));
    return this === other ? 0 : order(this.#characters, other.#characters);
  }
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The characters JSON writes as more than one: a quote, a backslash, those before the space, and half a pair (a whole one is written as it is). */
const WRITTEN_LONGER = /["\\\u0000-\u001f\ud800-\udfff]/;
/** How many characters JSON writes `value` in, its quotes among them. */
export const writtenLength = (value: string): number => (WRITTEN_LONGER.test(value) ? JSON.stringify(value).length : value.length + QUOTES);
/** The characters JSON writes around a text. */
export const QUOTES = 2;

/** The members of every list that has none: most lists of a file stay empty, or hold one member. */
const NONE: never[] = [];

/** A list a file can make long. Everything that goes through it counts for each member it takes out. */
export class Items<T> {
  #members: T[];
  readonly #count: Count;

  constructor(count: Count, members: T[] = NONE) {
    this.#members = members;
    this.#count = count;
  }

  get size(): number { return this.#members.length; }

  add(member: T): void {
    this.#count.take(MEMBER_COST);
    // Never into NONE; and an array that grows from nothing takes room for seventeen members.
    if (this.#members.length === 0) this.#members = [member]; else this.#members.push(member);
  }
  /** The members one after the other, those added meanwhile too. */
  *each(): Generator<T, void, undefined> {
    this.#count.take(WALK_COST);
    for (const member of this.#members) {
      this.#count.take(STEP_COST);
      yield member;
    }
  }
  first(): T | undefined {
    this.#count.take(STEP_COST);
    return this.#members[0];
  }
  find(fits: (member: T) => boolean): T | undefined {
    this.#count.take(WALK_COST);
    for (const member of this.#members) {
      this.#count.take(STEP_COST);
      if (fits(member)) return member;
    }
    return undefined;
  }
  some(fits: (member: T) => boolean): boolean {
    this.#count.take(WALK_COST);
    for (const member of this.#members) {
      this.#count.take(STEP_COST);
      if (fits(member)) return true;
    }
    return false;
  }
  /** The members that fit, as a list of their own. */
  where(fits: (member: T) => boolean): Items<T> {
    this.#count.take(WALK_COST);
    const out: T[] = [];
    for (const member of this.#members) {
      this.#count.take(STEP_COST);
      if (fits(member)) { this.#count.take(MEMBER_COST); out.push(member); }
    }
    return new Items(this.#count, out);
  }
  /** Take the members that fit out of the list, and answer them; the others keep their order. */
  drop(fits: (member: T) => boolean): Items<T> {
    this.#count.take(WALK_COST);
    const gone: T[] = [];
    let kept = 0;
    for (const member of this.#members) {
      this.#count.take(STEP_COST);
      if (fits(member)) { this.#count.take(MEMBER_COST); gone.push(member); } else this.#members[kept++] = member;
    }
    if (gone.length > 0) this.#members.length = kept;
    return new Items(this.#count, gone);
  }
  /** The members in `order`, as a list of their own; those that are equal in it keep their place. */
  sorted(order: (a: T, b: T) => number): Items<T> {
    this.#count.take(WALK_COST + this.size * (MEMBER_COST + SORTED_COST * Math.max(1, Math.ceil(Math.log2(this.size)))));
    return new Items(this.#count, [...this.#members].sort(order));
  }
}

/** The answer about a text that is `undefined`, as it is kept: so it is not worked out again. */
const NOTHING = Symbol('nothing');

/** The texts of one reading, its lists, and what it may cost. */
export class Texts {
  readonly #count: Count;
  readonly #held = new Map<string, Text>();
  /** The texts too long to be looked up themselves, by their digest. */
  readonly #long = new Map<string, Text>();
  /** What is worked out from texts, by the function that does it. */
  readonly #readings = new Map<(characters: string) => unknown, (text: Text) => unknown>();

  constructor(limit: number = SCHEMA_RDF_MAX_READS) { this.#count = new Count(limit); }

  /** The record of `characters`, which counts for each time the file states them. */
  of(characters: string): Text {
    this.#count.take(ASK_COST + STATED_COST * characters.length);
    const long = characters.length > HASHED_MAX;
    const held = long ? this.#long : this.#held;
    // Over the units themselves: UTF-8 has no bytes for half a pair and writes every half alike, so two texts that differ in one would be one.
    const key = long ? `${characters.length}:${createHash('sha256').update(characters, 'utf16le').digest('base64')}` : characters;
    let text = held.get(key);
    if (text === undefined) {
      this.#count.take(TEXT_COST);
      text = new Text(characters, this.#count);
      held.set(key, text);
    }
    return text;
  }
  /** `made`, a text put together from those of the file, for the answer: it counts as they do ({@link Text.write}). */
  write(made: string): string {
    this.#count.take(writtenLength(made));
    return made;
  }
  /** `made`, a text put together for an entry of the report ({@link Text.report}). */
  report(made: string): string {
    this.#count.take(Math.ceil(made.length / REPORTED_AT_ONCE));
    return made;
  }
  /** An entry of the report is kept, which names `characters` beside those handed out for it. */
  enter(characters: number): void { this.#count.take(KEPT_COST + Math.ceil(characters / REPORTED_AT_ONCE)); }

  /**
   * `read`, asked once for each text of the reading: the first time it counts for the length of the text, and its answer for a thing that is kept.
   * The same `read` has the same answers wherever it is asked, so it is a function of its module and none made on the way.
   */
  reading<T>(read: (characters: string) => T): (text: Text) => T {
    const made = this.#readings.get(read) as ((text: Text) => T) | undefined;
    if (made !== undefined) return made;
    this.keep();
    const answers = new Map<Text, T | typeof NOTHING>();
    const ask = (text: Text): T => {
      this.#count.take(ASK_COST);
      const held = answers.get(text);
      if (held !== undefined) return held === NOTHING ? undefined as T : held;
      this.#count.take(KEPT_COST + text.length);
      const answer = read(charactersOf(text));
      answers.set(text, answer === undefined ? NOTHING : answer);
      return answer;
    };
    this.#readings.set(read, ask);
    return ask;
  }

  /** A list that counts itself. */
  list<T>(): Items<T> {
    this.#count.take(LIST_COST);
    return new Items<T>(this.#count);
  }

  /** A thing is kept until the file is read, with `characters` of its own that the answer writes out. */
  keep(characters = 0): void { this.#count.take(KEPT_COST + characters); }
  /** A field, a property or a type is kept in the type schemas, with `characters` of its own. */
  build(characters: number): void { this.#count.take(KEPT_COST + BUILT_COST * characters); }
}
