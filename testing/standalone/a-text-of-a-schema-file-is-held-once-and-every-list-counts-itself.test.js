/**
 * Each text of a schema file is one record for the whole reading, and each list a file can make long counts what is taken out of it.
 *
 * A schema file is read within a bound of work. As long as each reader chose what to count, two reviews in a row found work that nobody counted, each time
 * at a new place: a long address decoded again for each owner, written into a key for each ancestor, looked up for each property. So no reader counts any
 * more. `server/src/rdf/schema-from-rdf-texts.ts` holds the texts and the lists of a reading and counts for them, and it gives a reader neither the
 * characters of a text nor the members of a list without the count.
 *
 * ## What it holds
 *
 * - The same text is the same record, whoever states it, so two mentions are compared and looked up in one step at any length.
 * - What is worked out from a text is worked out once for a reading, and counts for the length of the text.
 * - A text that is written into the answer counts for its length as JSON, each time it is written.
 * - Two texts are put in order by the module itself, by their code units or their code points, and neither is taken apart for it.
 * - A list counts each member it keeps, each member it hands out, and each comparison of a sort. An empty walk counts too.
 * - A text gives nobody its characters, and a list nobody its members, by any other way: no iterator, no index, no array, nothing in its JSON.
 * - A text over 16,383 characters is looked up by its digest; two of them are told apart all the same.
 * - No other module of the reader reads a statement of the parser, decodes an address, or keeps a count of its own.
 *
 * Run: node --test testing/standalone/a-text-of-a-schema-file-is-held-once-and-every-list-counts-itself.test.js (server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';

const MODULE = 'server/src/rdf/schema-from-rdf-texts.ts';
const texts = await import('../../server/dist/rdf/schema-from-rdf-texts.js').catch(() => ({}));

/** A new reading that may cost `limit`; without one the bound every file has. */
function reading(limit) {
  assert.equal(typeof texts.Texts, 'function', `Texts is not exported by ${MODULE}`);
  return new texts.Texts(limit);
}

const ROOM = 100_000_000;
/** What `act` costs beside what `before` cost: the least room the two of them end in, less the least room of `before` alone. */
function costOf(act, before = () => undefined) {
  const least = (run) => {
    const fits = (limit) => { try { run(reading(limit)); return true; } catch (err) { if (err instanceof texts.SchemaReadsExceeded) return false; throw err; } };
    if (fits(0)) return 0;
    let [low, high] = [0, 1];
    while (!fits(high)) { low = high; high *= 2; assert.ok(high <= ROOM, 'it costs more than any case here may'); }
    while (high - low > 1) { const mid = Math.floor((low + high) / 2); if (fits(mid)) high = mid; else low = mid; }
    return high;
  };
  return least(t => act(t, before(t))) - least(before);
}

/** A copy of `value` that shares nothing with it, as a parser gives one for each time a text is written. */
const fresh = (value) => Buffer.from(value, 'utf8').toString('utf8');
const LONG = 'https://long.example/'.concat('a'.repeat(5_000));

describe('the texts of a schema file', () => {
  it('the same text is the same record, whoever states it', () => {
    const t = reading();
    assert.equal(t.of(LONG), t.of(fresh(LONG)));
    assert.notEqual(t.of(LONG), t.of(`${LONG}b`));
    assert.equal(t.of(LONG).length, LONG.length);
    assert.ok(t.of(LONG).is(fresh(LONG)) && !t.of(LONG).is(`${LONG}b`) && t.of(LONG).startsWith('https://long.'));
  });

  it('a text counts for its length each time the file states it', () => {
    const [short, long] = [costOf(t => t.of('a')), costOf(t => t.of(LONG))];
    assert.ok(long - short >= LONG.length - 1, `${long} for ${LONG.length} characters, ${short} for one`);
    const twice = costOf(t => t.of(fresh(LONG)), t => t.of(LONG));
    assert.ok(twice >= LONG.length, `${twice} for the second mention of ${LONG.length} characters`);
  });

  it('what is worked out from a text is worked out once, and counts for the length of the text', () => {
    const t = reading();
    let asked = 0;
    const size = t.reading((value) => { asked += 1; return { size: value.length }; });
    const first = size(t.of(LONG));
    assert.deepEqual(first, { size: LONG.length });
    assert.equal(size(t.of(fresh(LONG))), first, 'the second mention has an answer of its own');
    assert.equal(asked, 1);
    const none = t.reading(() => { asked += 1; return undefined; });
    none(t.of(LONG));
    none(t.of(LONG));
    assert.equal(asked, 2, 'an answer that is nothing is worked out again');

    const costOfAsking = (value, times) => costOf((r, { ask, text }) => { for (let n = 0; n < times; n++) ask(text); }, r => ({ ask: r.reading(v => v.length), text: r.of(value) }));
    assert.ok(costOfAsking(LONG, 1) >= LONG.length / 4, 'the first ask does not count the characters it goes through');
    assert.ok(costOfAsking(LONG, 11) - costOfAsking(LONG, 1) <= 100, 'a later ask counts the characters again');
    assert.ok(costOfAsking(LONG, 11) > costOfAsking(LONG, 1), 'a later ask costs nothing');
  });

  it('a text written into the answer counts for its length, each time', () => {
    const t = reading();
    assert.equal(t.of(LONG).write(), LONG);
    const once = costOf((_, text) => text.write(), r => r.of(LONG));
    const thrice = costOf((_, text) => { text.write(); text.write(); text.write(); }, r => r.of(LONG));
    assert.ok(once >= LONG.length, `${once} for ${LONG.length} characters`);
    assert.equal(thrice, 3 * once);
  });

  it('two texts are put in order by their characters, and that counts for the shorter one', () => {
    const t = reading();
    const [a, b] = [t.of(`${LONG}a`), t.of(`${LONG}b`)];
    assert.ok(a.compare(b) < 0 && b.compare(a) > 0);
    assert.equal(a.compare(t.of(fresh(`${LONG}a`))), 0);
    const compared = (x, y) => costOf((_, [p, q]) => p.compare(q), r => [r.of(x), r.of(y)]);
    assert.ok(compared(`${LONG}a`, `${LONG}b`) >= 10 * compared('a', 'b'), 'a long comparison costs as much as a short one');
    assert.ok(compared(`${LONG}a`, 'b') < compared(`${LONG}a`, `${LONG}b`), 'a comparison with a short text counts for the long one');
  });

  /** The order of two texts by their code points, as it is defined: both taken apart, then one point after the other. */
  function byCodePoint(a, b) {
    const [x, y] = [a, b].map(text => [...text].map(c => c.codePointAt(0)));
    const at = x.findIndex((point, n) => point !== y[n]);
    return at < 0 ? x.length - y.length : at >= y.length ? 1 : x[at] - y[at];
  }

  /** What texts differ in: nothing, letters, the last ones before and after the halves of a pair, a pair, and each half of one alone. */
  const PARTS = ['', 'a', 'b', '\ud7ff', '\ue000', '\uffff', '\u{1f600}', '\u{1f601}', '\ud83d', '\ude00'];

  it('the place where two texts differ is found after a shared start of any length, and before a long rest', () => {
    const ends = PARTS.flatMap(a => PARTS.map(b => `${a}${b}`));
    const t = reading();
    // On both sides of the lengths at which a comparison by halves begins, ends, and halves once more.
    for (const start of [0, 1, 31, 32, 33, 64, 200]) {
      for (const rest of ['', 'z'.repeat(200)]) {
        const made = ends.map(end => `${'s'.repeat(start)}${end}${rest}`);
        for (const a of made) {
          for (const b of made) assert.equal(Math.sign(t.of(a).compareByCodePoint(t.of(b))), Math.sign(byCodePoint(a, b)), `after ${start} shared units: ${JSON.stringify(a)} beside ${JSON.stringify(b)}`);
        }
      }
    }
  });

  it('two texts are put in order by their code points too, whatever they are made of', () => {
    const made = PARTS.flatMap(a => PARTS.flatMap(b => PARTS.map(c => `${a}${b}${c}`)));
    const t = reading();
    let unlike = 0;
    for (const a of made.slice(0, 200)) {
      for (const b of made) {
        const expected = Math.sign(byCodePoint(a, b));
        assert.equal(Math.sign(t.of(a).compareByCodePoint(t.of(b))), expected, `${JSON.stringify(a)} beside ${JSON.stringify(b)}`);
        if (expected !== Math.sign(t.of(a).compare(t.of(b)))) unlike += 1;
      }
    }
    assert.ok(unlike > 0, 'fixture: the two orders are the same for all of them');
  });

  it('an order takes no text apart, and gets no text to go through itself', () => {
    const t = reading();
    const [a, b] = [t.of(`${LONG}a`), t.of(`${LONG}b`)];
    const own = [Array.from, String.prototype[Symbol.iterator]];
    let apart = 0;
    let handed = 0;
    Array.from = function from(...args) { apart += 1; return own[0].apply(this, args); };
    String.prototype[Symbol.iterator] = function each() { apart += 1; return own[1].call(this); };
    let order;
    try { order = [a.compareByCodePoint(b), a.compare(b, () => { handed += 1; return 7; })]; } finally { [Array.from, String.prototype[Symbol.iterator]] = own; }
    assert.ok(order[0] < 0 && order[1] < 0);
    assert.equal(apart, 0, 'a text was taken apart into its characters to be compared');
    assert.equal(handed, 0, 'a function of the caller got the characters: what it does with them is not counted');
  });

  it('a text that is written counts for what JSON makes of it', () => {
    const COUNT_OF = 1_000;
    /** A text of the file, and one the reader put together itself. */
    const WAYS = { stated: (value) => costOf((_, text) => text.write(), r => r.of(value)), made: (value) => costOf(r => r.write(value)) };
    for (const [what, value] of Object.entries({ 'control characters': '\u0001'.repeat(COUNT_OF), quotes: '"'.repeat(COUNT_OF), 'halves of pairs': '\ud83d'.repeat(COUNT_OF), letters: 'a'.repeat(COUNT_OF) })) {
      const inJson = JSON.stringify(value).length - 2;
      for (const [way, written] of Object.entries(WAYS)) {
        assert.ok(written(value) >= inJson && written(value) <= 1.5 * inJson, `${written(value)} for ${what} in a text that is ${way}, of which JSON makes ${inJson} characters`);
      }
    }
  });

  it('a kept thing counts, and each character it holds of its own', () => {
    const [bare, holding] = [costOf(t => t.keep()), costOf(t => t.keep(LONG.length))];
    assert.ok(bare > 0);
    assert.equal(holding, bare + LONG.length);
  });
});

describe('the lists of a schema file', () => {
  const COUNT = 1_000;
  const filled = (t, count = COUNT) => { const list = t.list(); for (let n = 0; n < count; n++) list.add(n); return list; };

  it('a list hands out its members in the order they were added, and says how many there are', () => {
    const list = filled(reading(), 4);
    assert.deepEqual([...list.each()], [0, 1, 2, 3]);
    assert.equal(list.size, 4);
    assert.equal(list.first(), 0);
    assert.equal(reading().list().first(), undefined);
    assert.equal(list.find(n => n > 1), 2);
    assert.equal(list.find(n => n > 9), undefined);
    assert.deepEqual([list.some(n => n === 3), list.some(n => n === 4)], [true, false]);
    assert.deepEqual([...list.where(n => n % 2 === 1).each()], [1, 3]);
    assert.deepEqual([...list.sorted((a, b) => b - a).each()], [3, 2, 1, 0]);
    assert.deepEqual([...list.each()], [0, 1, 2, 3], 'a sort changed the list itself');
  });

  it('a member that is kept counts', () => {
    const cost = costOf((_, list) => { for (let n = 0; n < COUNT; n++) list.add(n); }, t => t.list());
    assert.ok(cost >= COUNT, `${cost} for ${COUNT} members`);
  });

  for (const [what, walk] of [
    ['a walk', list => { for (const n of list.each()) if (n < 0) return; }],
    ['a search that finds nothing', list => list.find(n => n < 0)],
    ['a question that is answered no', list => list.some(n => n < 0)],
    ['a choice of which none fits', list => list.where(n => n < 0)],
    ['a sort', list => list.sorted((a, b) => a - b)],
  ]) {
    it(`${what} counts for each member, each time`, () => {
      const once = costOf((_, list) => { walk(list); }, filled);
      const thrice = costOf((_, list) => { walk(list); walk(list); walk(list); }, filled);
      assert.ok(once >= COUNT, `${once} for ${COUNT} members`);
      assert.equal(thrice, 3 * once);
    });
  }

  it('a walk counts for the members it handed out until it ended', () => {
    const cost = costOf((_, list) => { for (const n of list.each()) if (n === 9) return; }, filled);
    assert.ok(cost >= 10 && cost < COUNT, `${cost} for 10 of ${COUNT} members`);
  });

  it('a sort counts for its comparisons, not for its members alone', () => {
    const sorted = (count) => costOf((_, list) => { list.sorted((a, b) => a - b); }, t => filled(t, count));
    assert.ok(sorted(64 * COUNT) > 1.4 * 64 * sorted(COUNT), 'a member of a long list costs as much to sort as one of a short list');
  });

  it('a walk through nothing counts, so many of them end', () => {
    const t = reading(1_000);
    const empty = t.list();
    assert.throws(() => { for (let n = 0; n < 10_000; n++) for (const member of empty.each()) assert.fail(`${member} in an empty list`); }, texts.SchemaReadsExceeded);
  });
});

describe('nothing goes round the count', () => {
  it('a text and a list give away neither characters nor members', () => {
    const t = reading();
    const text = t.of('secret');
    const list = t.list();
    list.add('secret');
    for (const [what, held] of Object.entries({ text, list })) {
      assert.equal(held[Symbol.iterator], undefined, `a ${what} can be spread`);
      assert.equal(held[0], undefined, `a ${what} has an index`);
      assert.ok(!Array.isArray(held) && !(held instanceof String), `a ${what} is a plain one`);
      assert.ok(!JSON.stringify(held).includes('secret'), `the JSON of a ${what} holds what is in it`);
      assert.ok(!String(held).includes('secret'), `a ${what} turned into a text gives away what is in it`);
      assert.ok(!Object.getOwnPropertyNames(held).some(name => JSON.stringify(held[name] ?? '').includes('secret')), `a property of a ${what} holds what is in it`);
    }
  });

  /** The longest text that is looked up by itself. */
  const HASHED_MAX = 16_383;
  it('texts over 16,383 characters are told apart without being looked up themselves', () => {
    const t = reading();
    const at = (n) => `${'a'.repeat(HASHED_MAX)}${n}`;
    const own = [Map.prototype.get, Map.prototype.set];
    let longest = 0;
    Map.prototype.get = function get(key) { if (typeof key === 'string') longest = Math.max(longest, key.length); return own[0].call(this, key); };
    Map.prototype.set = function set(key, value) { if (typeof key === 'string') longest = Math.max(longest, key.length); return own[1].call(this, key, value); };
    let records;
    try { records = [1, 2, 1].map(n => t.of(at(n))); } finally { [Map.prototype.get, Map.prototype.set] = own; }
    assert.equal(records[0], records[2]);
    assert.notEqual(records[0], records[1]);
    assert.ok(longest > 0 && longest <= HASHED_MAX, `a text of ${longest} characters was looked up`);
  });

  /** What a module of the reader may not hold, and why. */
  const FORBIDDEN = [
    [/\.quad\b/, 'reads a statement of the parser, whose texts are no records'],
    [/\bkeyOf\s*\(/, 'writes a key out of a text'],
    [/\b(?:Map|Set)<string\b(?!.*\/\/ bounded:)/, 'keeps a map or a set by a text (a comment "bounded:" on the line says why the text is short)'],
    [/\bspen[dt]\b/, 'keeps a count of its own'],
  ];
  /** The lines of `source` that hold something forbidden. A comment is read for the reason on its line alone. */
  function violations(source) {
    const code = blankComments(source).split('\n');
    return source.split('\n').flatMap((line, n) => FORBIDDEN.filter(([shape]) => shape.test(code[n] + (/\/\/ bounded:.*/.exec(line)?.[0] ?? ''))).map(([, why]) => `${n + 1}: ${why}: ${line.trim()}`));
  }
  const readers = () => readTrackedSources('server/src/rdf', { floor: 20 }).filter(({ file, text }) => file !== MODULE && /\/schema-from-rdf[a-z-]*\.ts$/.test(file) && text.includes('./schema-from-rdf-texts.js'));

  it('every module of the reader takes its texts and lists from the one that counts', () => {
    const held = readers();
    assert.ok(held.length >= 4, `only ${held.length} modules of the reader use ${MODULE}: ${held.map(r => r.file)}`);
    assert.deepEqual(held.flatMap(({ file, text }) => violations(text).map(v => `${file}:${v}`)), []);
  });

  it('the check finds each of the shapes it forbids, and none in a comment', () => {
    for (const line of [
      'const p = stmt.quad.predicate.value;', 'const key = keyOf(subject);', 'const seen = new Set<string>();', 'const held = new Map<string, Draft>();', '#heldAs: Map<string, Items<Held>> | undefined;', 'this.spent += 1;',
    ]) assert.equal(violations(line).length, 1, line);
    for (const line of ['// stmt.quad is not read here', 'const at = new Map<string, Held>(); // bounded: a kind and two names of 200 characters', 'const drafts = new Map<Text, Draft>();', 'readonly known: ReadonlySet<string>;']) assert.deepEqual(violations(line), [], line);
  });
});
