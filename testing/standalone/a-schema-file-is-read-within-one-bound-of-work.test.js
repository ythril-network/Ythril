/**
 * A schema file is read within one bound of work, however often its statements name the same nodes; a file past the bound is refused whole.
 *
 * The number of statements in a file is bounded, but a node may be named by many of them, and a reader follows every one. What the reading costs is
 * then no longer the size of the file. So the reading has a bound of its own: what the reader looks at and what it keeps, counted over the whole file.
 *
 * ## What it holds
 *
 * - A file past the bound is answered as a file of too many statements is: refused `too-large` with the bound named, the stored schema as it was,
 *   nothing taken and no changes. A part of a schema is never built.
 * - Every way a statement is reached again counts: a data range and its parts, a choice, a list, a property shape, the domains of a property.
 * - Every text counts for its length: each time the file states it, before the next statement is taken in, and each time the answer holds it, as long as
 *   JSON writes it. So one text can hold the JSON of every answer, whatever many types share.
 * - What the reader looks up follows the statements of the file, and the characters it looks up by follow the characters of the file: no long address
 *   is looked up again for each type above another one, for each type that shares a property, or for each property of a type.
 * - A long address and a long number are taken apart in work that follows their length, and an address once for the whole file.
 * - An honest file is read whole: many properties that share one list of values, properties that share many domains, and an export of this product, whose
 *   statements cost so little that as many as a file may hold fit, also with the longest lines of types, 32 parents for each, long names and descriptions.
 *
 * The work is counted from outside and never timed: each look into a map or a set, and the characters of the text it is asked with. A reading that passes
 * the ceiling of the count is stopped there, so a reader without a bound fails its case instead of running on. What a file costs in the reader's own
 * count is the least bound it is read under. Every file here is small, and no case spends the whole bound: a case gives the reader a small part of the
 * room a real file gets, so a small file shows what a large one does.
 *
 * Run: node --test testing/standalone/a-schema-file-is-read-within-one-bound-of-work.test.js (server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { constants } from 'node:buffer';
import { read, throughText, META, BASE, VOCAB, Q, N, LIT, LIST, INT, DEC, ex } from './_schema-from-rdf-doors.mjs';

const { SCHEMA_RDF_MAX_QUADS, SCHEMA_RDF_MAX_READS, SchemaReadsExceeded, Texts } = await import('../../server/dist/rdf/schema-from-rdf-texts.js');

/** The room the small files of these cases get: a file of a hundredth of the size passes it as a whole one passes the bound. */
const ROOM = SCHEMA_RDF_MAX_READS / 100;
/** The longest text that is looked up by itself; a longer one is looked up by its digest. */
const HASHED_MAX = 16_383;
/** The longest address the parser hands over, and a literal; both are longer than a text that is looked up by itself. */
const [ADDRESS_MAX, LONG_LITERAL] = [16_384, 20_000];

class PastTheCeiling extends Error {}

/**
 * What `act` answers, and what was looked up in maps and sets meanwhile; `longest` is the length of the longest text one of them keeps a thing under. Throws
 * {@link PastTheCeiling} as soon as there are more than `most` looks.
 */
function metered(act, most = Infinity) {
  const seen = { looks: 0, characters: 0, longest: 0 };
  const wrapped = [[Map, 'get'], [Map, 'has'], [Map, 'set'], [Set, 'has'], [Set, 'add']].map(([on, name]) => {
    const kept = name === 'set' || name === 'add';
    const own = on.prototype[name];
    on.prototype[name] = function counting(key, value) {
      seen.looks += 1;
      if (seen.looks > most) { giveBack(); throw new PastTheCeiling(`the reader looked something up more than ${most} times: the reading has no bound`); }
      if (typeof key === 'string') { seen.characters += key.length; if (kept && key.length > seen.longest) seen.longest = key.length; }
      return own.call(this, key, value);
    };
    return () => { on.prototype[name] = own; };
  });
  function giveBack() { for (const back of wrapped) back(); }
  try { return { answer: act(), seen }; } finally { giveBack(); }
}

const both = (quads, options = {}) => read(quads, { from: ['declared', 'shacl'], ...options });
const refusedForReads = (answer) => answer.refusals.some(r => r.bound?.name === 'schemaRdfMaxReads');
/** A list of `size` cells, the member of each from `memberOf`; the list is the node `<name>0`. */
const cells = (name, size, memberOf) => Array.from({ length: size }, (_, n) => [
  Q(N(`${name}${n}`), 'rdf:first', memberOf(n)), Q(N(`${name}${n}`), 'rdf:rest', n + 1 < size ? N(`${name}${n + 1}`) : 'rdf:nil'),
]).flat();
const times = (count, of) => Array.from({ length: count }, (_, n) => of(n)).flat();
const long = (length, start = '') => start + 'a'.repeat(length - start.length);

const textOf = (term) => term.value ?? term.id ?? '';
/** The characters the statements of a file state. */
const stated = (quads) => quads.reduce((sum, q) => sum + textOf(q.subject).length + q.predicate.value.length + textOf(q.object).length, 0);

/** The least bound `quads` are read under, to one part in a hundred: what the file costs in the reader's own count. */
function costOf(quads, options) {
  const fits = (maxReads) => !refusedForReads(both(quads, { ...options, maxReads }));
  assert.ok(!fits(1), 'the reader takes no bound from its caller: what a file costs cannot be asked');
  let [low, high] = [1, 1_000];
  while (!fits(high)) { low = high; high *= 2; assert.ok(high <= SCHEMA_RDF_MAX_READS, 'the file is past the bound'); }
  while (high - low > high / 100) { const mid = Math.floor((low + high) / 2); if (fits(mid)) high = mid; else low = mid; }
  return high;
}

/** `quads` is refused whole under `maxReads`, as a file of too many statements is, before the reader looked up more than the bound allows. */
function refusedWhole(quads, { maxReads = ROOM, ...options } = {}) {
  const { answer } = metered(() => both(quads, { ...options, maxReads }), 1.1 * maxReads);
  assert.deepEqual(answer.refusals.map(r => r.code), ['too-large'], 'the file is refused for its size, and for nothing else');
  const [{ bound, message }] = answer.refusals;
  assert.deepEqual(bound, { name: 'schemaRdfMaxReads', limit: maxReads }, 'the refusal names the bound');
  assert.match(message, /split/i, 'the refusal says what helps');
  assert.deepEqual([answer.taken, answer.notTaken, answer.changes], [[], [], []], 'a refused file gives nothing');
  assert.equal(answer.counts.outside, answer.counts.statements);
  return answer;
}

/** A type with a node shape that has `property` as its property shape. */
const shaped = (type, property) => [
  Q(ex(type), 'rdf:type', 'owl:Class'), Q(ex(`${type}Shape`), 'rdf:type', 'sh:NodeShape'), Q(ex(`${type}Shape`), 'sh:targetClass', ex(type)),
  Q(ex(`${type}Shape`), 'sh:property', property),
];

describe('a schema file is read within one bound of work', () => {
  it('a data range whose list of parts names the range itself is refused, and the stored schema stays as it was', () => {
    const quads = [
      Q(ex('p'), 'rdf:type', 'owl:DatatypeProperty'), Q(ex('p'), 'rdfs:domain', ex('C')), Q(ex('C'), 'rdf:type', 'owl:Class'), Q(ex('p'), 'rdfs:range', N('range')),
      Q(N('range'), 'rdf:type', 'rdfs:Datatype'), Q(N('range'), 'owl:intersectionOf', N('part0')), ...cells('part', 10, () => N('range')),
    ];
    const stored = { entity: { Kept: { propertySchemas: { size: { type: 'number' } } } } };
    const answer = refusedWhole(quads, { mode: 'expand', stored });
    assert.deepEqual(answer.typeSchemas.entity, stored.entity);
    assert.deepEqual(answer.counts, { statements: quads.length, taken: 0, notTaken: 0, outside: quads.length });
  });

  it('a caller can give a reading less room than the bound', () => {
    const one = [Q(ex('C'), 'rdf:type', 'owl:Class')];
    assert.ok(refusedForReads(both(one, { maxReads: 1 })), 'one step is no room for a class');
    assert.deepEqual(both(one, { maxReads: ROOM }).refusals, []);
  });

  it('a reading that is given no limit, or more room than the bound, has the bound', () => {
    // A source of statements that ends the reading itself: the refusal then names the limit in force, before any work is done.
    const ending = { [Symbol.iterator]: () => ({ next() { throw new SchemaReadsExceeded(0); } }) };
    const inForce = (options) => both(ending, options).refusals[0].bound.limit;
    for (const options of [{}, { maxReads: undefined }, { maxReads: 2 * SCHEMA_RDF_MAX_READS }, { maxReads: Infinity }]) assert.equal(inForce(options), SCHEMA_RDF_MAX_READS);
    assert.equal(inForce({ maxReads: ROOM }), ROOM);
  });

  it('a choice whose members name one choice, whose members name one choice again, is refused', () => {
    refusedWhole([
      ...shaped('Thing', N('ps')), Q(N('ps'), 'sh:path', ex('size')), Q(N('ps'), 'sh:or', N('first0')),
      Q(N('inner'), 'sh:or', N('second0')), Q(N('innermost'), 'sh:or', N('third0')), Q(N('leaf'), 'sh:datatype', 'xsd:string'),
      ...cells('first', 100, () => N('inner')), ...cells('second', 100, () => N('innermost')), ...cells('third', 100, () => N('leaf')),
    ]);
  });

  it('a choice whose members name the choice itself is named as no form the schema has, after a few looks', () => {
    const choice = Q(N('ps'), 'sh:or', N('member0'));
    const quads = [
      ...shaped('Thing', N('ps')), Q(N('ps'), 'sh:path', ex('size')), choice, Q(N('again'), 'sh:or', N('member0')), ...cells('member', 100, () => N('again')),
    ];
    const { answer, seen } = metered(() => both(quads, { maxReads: ROOM }));
    assert.deepEqual(answer.refusals, []);
    assert.ok(answer.notTaken.some(entry => /or$/.test(entry.constraint)), 'the choice is passed over without a word');
    assert.ok(seen.looks <= 60 * quads.length, `${seen.looks} looks for ${quads.length} statements`);
  });

  it('one long list that many shapes name is refused', () => {
    refusedWhole([
      ...times(200, n => [...shaped(`T${n}`, N(`ps${n}`)), Q(N(`ps${n}`), 'sh:path', ex(`colour${n}`)), Q(N(`ps${n}`), 'sh:in', N('value0'))]),
      ...cells('value', 2_000, n => LIT(`value ${n}`)),
    ]);
  });

  const MANY = 1_000;
  it('one data range of many statements that many properties name is refused', () => {
    refusedWhole([
      Q(ex('C'), 'rdf:type', 'owl:Class'), Q(N('range'), 'rdf:type', 'rdfs:Datatype'), ...times(MANY, n => Q(N('range'), ex(`says${n}`), LIT(`${n}`))),
      ...times(MANY, n => [Q(ex(`p${n}`), 'rdf:type', 'owl:DatatypeProperty'), Q(ex(`p${n}`), 'rdfs:domain', ex('C')), Q(ex(`p${n}`), 'rdfs:range', N('range'))]),
    ]);
  });

  it('one property shape of many statements that many types name is refused', () => {
    refusedWhole([
      ...times(MANY, n => shaped(`T${n}`, N('ps'))), Q(N('ps'), 'sh:path', ex('size')), ...times(MANY, n => Q(N('ps'), 'sh:description', LIT(`text ${n}`))),
    ]);
  });

  it('one property of many statements in the domain of many classes is refused', () => {
    refusedWhole([
      Q(ex('p'), 'rdf:type', 'owl:DatatypeProperty'), ...times(MANY, n => Q(ex('p'), 'rdfs:comment', LIT(`text ${n}`))),
      ...times(MANY, n => [Q(ex(`C${n}`), 'rdf:type', 'owl:Class'), Q(ex('p'), 'rdfs:domain', ex(`C${n}`))]),
    ]);
  });
});

describe('every text of a schema file counts for its length', () => {
  it('the statements of a file are taken in only as far as their text fits, however short the file writes its addresses', () => {
    const [COUNT, LENGTH, LITTLE_ROOM] = [100, 8_000, ROOM / 25];
    let handed = 0;
    // As a prefix gives them: the long part is written once in the file, and each address holds it.
    const quads = (function* addresses() { for (; handed < COUNT; handed++) yield Q(ex(long(LENGTH, `n${handed}x`)), 'rdf:type', 'owl:Class'); })();
    const { answer } = metered(() => both(quads, { maxReads: LITTLE_ROOM }));
    assert.ok(refusedForReads(answer), 'the file is not refused for what its addresses hold');
    assert.ok(handed * LENGTH <= 1.1 * LITTLE_ROOM, `${handed} statements of ${LENGTH} characters were taken in with room for ${LITTLE_ROOM} characters`);
  });

  const DOUBLE = (n) => LIT(`-1.${2_345_678_901_234_567 + 7 * n}e-300`, 'http://www.w3.org/2001/XMLSchema#double');
  const throughShape = (...says) => (types) => [...times(types, n => shaped(`T${n}`, N('ps'))), ...says];
  const throughDomain = (...says) => (types) => [Q(ex('p'), 'rdf:type', 'owl:DatatypeProperty'), ...says, ...times(types, n => [Q(ex(`C${n}`), 'rdf:type', 'owl:Class'), Q(ex('p'), 'rdfs:domain', ex(`C${n}`))])];
  const sized = Q(N('ps'), 'sh:path', ex('size'));
  const listed = (name, count, memberOf) => [Q(N('ps'), 'sh:in', N(`${name}0`)), ...cells(name, count, memberOf)];
  /** Twenty names a property had before, as many as a schema keeps, each of `length` times `character`. */
  const earlier = (character, length) => Q(N('ps'), 'ythril:renamedFrom', LIT(JSON.stringify(times(20, n => `${character.repeat(length)}${n}`))));
  /** `count` property shapes that every type has, the n-th with what `says` says of it. */
  const throughShapes = (count, says) => (types) => [
    ...times(types, t => [...shaped(`T${t}`, N('ps0')), ...times(count - 1, n => Q(ex(`T${t}Shape`), 'sh:property', N(`ps${n + 1}`)))]), ...times(count, n => says(N(`ps${n}`), n)),
  ];
  /** Five rules that every type has. */
  const ruled = (expression, message) => (types) => [
    ...times(types, t => [...shaped(`T${t}`, N('ps')), ...times(5, n => Q(ex(`T${t}Shape`), 'ythril:rule', N(`rule${n}`)))]), sized,
    ...times(5, n => [Q(N(`rule${n}`), 'ythril:ruleName', LIT(`r${n}`)), Q(N(`rule${n}`), 'ythril:ruleExpression', LIT(expression)), Q(N(`rule${n}`), 'ythril:ruleMessage', LIT(message))]),
  ];
  /** Each way many types share one text or one list through one property shape or one property: the file with it `large`, and with it small. */
  const SHARED = {
    'a description of a property shape': (large) => throughShape(sized, Q(N('ps'), 'sh:description', LIT(large ? long(2_000) : 'a'))),
    'a description of a property': (large) => throughDomain(Q(ex('p'), 'rdfs:comment', LIT(large ? long(2_000) : 'a'))),
    'a default value': (large) => throughShape(sized, Q(N('ps'), 'sh:defaultValue', LIT(large ? long(4_000) : 'a'))),
    'a default value that JSON writes six times as long': (large) => throughShape(sized, Q(N('ps'), 'sh:defaultValue', LIT(large ? '\u0001'.repeat(4_000) : 'a'))),
    'an address': (large) => throughShape(Q(N('ps'), 'sh:path', ex(large ? long(1_900) : 'a')), Q(N('ps'), 'sh:name', LIT('size'))),
    'the names of ten properties': (large) => throughShapes(10, (ps, n) => [Q(ps, 'sh:path', ex(`p${n}`)), Q(ps, 'sh:name', LIT(`${large ? long(190) : 'a'}${n}`))]),
    'the earlier names of a property': (large) => throughShape(sized, earlier('a', large ? 150 : 1)),
    'earlier names that JSON writes twice as long': (large) => throughShape(sized, earlier(large ? '"' : 'a', large ? 150 : 1)),
    'the rules of a type': (large) => ruled(`size != "${large ? long(900) : 'a'}"`, large ? long(290) : 'a'),
    'two names that contradict each other': (large) => throughShape(sized, ...['b', 'c'].map(end => Q(N('ps'), 'sh:name', LIT(`${large ? long(4_000) : ''}${end}`)))),
    'the texts of an enumeration': (large) => throughShape(sized, ...listed('v', 10, n => LIT(`${n}${large ? long(400) : ''}`))),
    'the numbers of an enumeration': (large) => throughShape(sized, ...listed('v', 200, n => (large ? DOUBLE(n) : INT(n)))),
    'the length of an enumeration': (large) => throughShape(sized, ...listed('v', large ? 1_000 : 1, n => INT(n))),
    'two enumerations that contradict each other': (large) => throughShape(sized, ...['v', 'w'].flatMap(list => listed(list, 2, n => LIT(`${list}${n}${large ? long(2_000) : ''}`)))),
    'two enumerations of numbers that contradict each other': (large) => throughShape(sized, ...listed('v', 200, n => (large ? DOUBLE(n) : INT(n))), ...listed('w', 200, n => (large ? DOUBLE(n + 1) : INT(n + 1)))),
  };
  /** What a character of the types costs at least: a door writes the types out twice, and the longest text there can be holds the JSON of both. */
  const OF_THE_TYPES = 2 * SCHEMA_RDF_MAX_READS / constants.MAX_STRING_LENGTH;
  /** And a byte of a refusal, of which a door writes out the start alone: so much that the refusals of one reading stay under 900 MB. */
  const OF_A_REFUSAL = SCHEMA_RDF_MAX_READS / 900_000_000;
  /** What a character of a refusal takes at most. Each one counts for that, whatever its letters: a file costs the same in every language. */
  const BYTES_OF_A_CHARACTER = 2;
  const TYPES = 40;
  for (const [what, file] of Object.entries(SHARED)) {
    it(`${what} that many types share counts for each of them, as long as JSON writes it`, () => {
      const [small, large] = [false, true].map((size) => {
        const quads = file(size)(TYPES);
        const { typeSchemas, refusals } = both(quads);
        assert.deepEqual(refusals.filter(r => r.code !== 'contradiction'), []);
        return { cost: costOf(quads), types: JSON.stringify(typeSchemas).length, refusals: BYTES_OF_A_CHARACTER * JSON.stringify(refusals).length };
      });
      const [types, refusals] = ['types', 'refusals'].map(part => large[part] - small[part]);
      assert.ok(types + refusals > 1_000 * TYPES, `fixture: the answer holds ${types + refusals} characters more for ${TYPES} types`);
      assert.ok(large.cost - small.cost >= OF_THE_TYPES * types + OF_A_REFUSAL * refusals, `${types} characters more in the types and ${refusals} bytes in the refusals cost ${large.cost - small.cost} more`);
    });
  }

  it('a file costs the same in Latin and in Cyrillic letters, whatever its types share', () => {
    /** The file with another letter in each of its plain texts, as many characters as before. */
    const inCyrillic = (quads) => quads.map(q => (q.object.kind === 'literal' && q.object.datatype === undefined ? { ...q, object: { ...q.object, value: q.object.value.replaceAll('a', 'я') } } : q));
    const letters = (quads) => quads.filter(q => q.object.value?.includes('яяя')).length;
    let spelled = 0;
    for (const [what, file] of Object.entries(SHARED)) {
      const latin = file(true)(TYPES);
      const cyrillic = inCyrillic(latin);
      if (letters(cyrillic) > 0) spelled += 1;
      assert.equal(costOf(cyrillic), costOf(latin), what);
    }
    assert.ok(spelled >= 5, `fixture: only ${spelled} of the files hold a text that was spelled anew`);
  });

  it('no long address or number is taken apart by a pattern that tries each of its characters as a start', () => {
    const LONG = 5_000;
    const own = RegExp.prototype.exec;
    const slow = new Set();
    /** A pattern that ends in a repeat and has no start: on a text of one long run it goes through the rest of the run from every character of it. */
    const triesEachStart = (pattern) => (pattern.endsWith('*$') || pattern.endsWith('+$')) && !pattern.startsWith('^');
    const quads = [
      ...shaped('Thing', N('ps')), Q(N('ps'), 'sh:path', ex('size')), Q(N('ps'), 'sh:datatype', 'xsd:decimal'), Q(N('ps'), 'sh:defaultValue', DEC(`0.5${'0'.repeat(LONG)}`)),
      Q(`http://example.org/${'a'.repeat(LONG)}/Far`, 'rdf:type', 'owl:Class'),
    ];
    let answer;
    RegExp.prototype.exec = function exec(text) {
      if (String(text).length > LONG && triesEachStart(this.source)) slow.add(this.source);
      return own.call(this, text);
    };
    try { answer = both(quads); } finally { RegExp.prototype.exec = own; }
    assert.deepEqual([...slow], []);
    assert.deepEqual(answer.refusals, []);
    assert.deepEqual(Object.keys(answer.typeSchemas.entity).sort(), ['Far', 'Thing']);
    assert.equal(answer.typeSchemas.entity.Thing.propertySchemas.size.default, 0.5);
  });

  it('an address is taken apart once, however many statements, types and properties name it', () => {
    const [EACH, ABOVE] = [50, 200];
    const named = `${VOCAB}entity/${'Long'.repeat(500)}`;
    const above = (n) => `${VOCAB}entity/Above${n}x`;
    const longShape = `${BASE}schema/shape/entity/Other#${'part'.repeat(500)}`;
    const held = ex('Held'.repeat(400));
    const quads = [
      // The one long address as a domain, a parent, a target and a path, and one long address of a shape that many types share.
      ...times(EACH, n => [
        Q(ex(`p${n}`), 'rdf:type', 'owl:DatatypeProperty'), Q(ex(`p${n}`), 'rdfs:domain', named), Q(ex(`C${n}`), 'rdf:type', 'owl:Class'), Q(ex(`C${n}`), 'rdfs:subClassOf', named),
        Q(ex(`S${n}`), 'rdf:type', 'sh:NodeShape'), Q(ex(`S${n}`), 'sh:targetClass', named), ...shaped(`T${n}`, N(`ps${n}`)), Q(N(`ps${n}`), 'sh:path', named),
        ...shaped(`U${n}`, longShape),
      ]),
      Q(longShape, 'sh:path', ex('size')),
      // One type under a line of types, with many properties at the address of a type that is not among them.
      ...times(ABOVE, n => [Q(above(n), 'rdf:type', 'owl:Class'), Q(above(n), 'rdfs:subClassOf', above(n + 1))]), ...shaped('Low', N('low0')), Q(ex('Low'), 'rdfs:subClassOf', above(0)),
      ...times(EACH, n => [Q(ex('LowShape'), 'sh:property', N(`low${n}`)), Q(N(`low${n}`), 'sh:path', `${VOCAB}entity/Elsewhere#p${n}`)]),
      // One property at an address of its own that every class of a line holds: each asks the classes above it for the name they give it.
      Q(held, 'rdf:type', 'owl:DatatypeProperty'), ...times(EACH, n => [Q(ex(`H${n}`), 'rdf:type', 'owl:Class'), Q(ex(`H${n}`), 'rdfs:subClassOf', ex(`H${n + 1}`)), Q(held, 'rdfs:domain', ex(`H${n}`))]),
    ];
    const own = globalThis.decodeURIComponent;
    const decoded = new Map();
    globalThis.decodeURIComponent = (text) => { decoded.set(text, (decoded.get(text) ?? 0) + 1); return own(text); };
    try { both(quads); } finally { globalThis.decodeURIComponent = own; }
    /** How often the most decoded of the texts `of` asks for was taken out of its address; none at all is no answer. */
    const most = (of) => Math.max(...[...decoded].filter(([text]) => of.test(text)).map(([, count]) => count));
    // A type's address is read twice: for the term it names, and for its last part, which names a type that has no other name.
    const TWICE = 2;
    assert.ok(most(/^LongLong/) <= TWICE && most(/^LongLong/) > 0, `the long name was taken out of its address ${most(/^LongLong/)} times`);
    assert.equal(most(/^partpart/), 1, 'the long name in the address of a shape was taken out again');
    assert.ok(most(/^Above\d+x$/) <= TWICE && most(/^Above\d+x$/) > 0, `a type's ancestors were read ${most(/^Above\d+x$/)} times, again for its properties`);
    assert.ok(most(/^HeldHeld/) <= TWICE && most(/^HeldHeld/) > 0, `the last part of a property's address was taken out ${most(/^HeldHeld/)} times, again for each class that holds it`);
  });
});

describe('what the reader of a schema file looks up follows the file', () => {
  /** A line of `count` classes, each under the next, and `Low` under the first; the address of the n-th from `at`. */
  const line = (count, at) => [...times(count, n => [Q(at(n), 'rdf:type', 'owl:Class'), Q(at(n), 'rdfs:subClassOf', at(n + 1))]), Q(ex('Low'), 'rdf:type', 'owl:Class'), Q(ex('Low'), 'rdfs:subClassOf', at(0))];
  const ANCESTORS = 250;
  /** The most looks for each statement of a file: each statement is indexed, read, taken and counted. */
  const LOOKS = 60;

  for (const [what, quads] of [
    ['many properties at addresses of their own, on one type under many classes',
      () => [...line(ANCESTORS, n => ex(`A${n}`)), ...times(1_000, n => [Q(ex(`p${n}`), 'rdf:type', 'owl:DatatypeProperty'), Q(ex(`p${n}`), 'rdfs:domain', ex('Low'))])]],
    ['many properties at the address of another type, on one type under many classes',
      () => [...line(ANCESTORS, n => ex(`A${n}`)), ...shaped('Low', N('ps0')), ...times(1_000, n => [Q(ex('LowShape'), 'sh:property', N(`ps${n}`)), Q(N(`ps${n}`), 'sh:path', `${VOCAB}entity/Elsewhere#p${n}`)])]],
    ['many classes that share many properties',
      () => [...times(200, n => Q(ex(`C${n}`), 'rdf:type', 'owl:Class')), ...times(20, p => [Q(ex(`p${p}`), 'rdf:type', 'owl:DatatypeProperty'), ...times(200, n => Q(ex(`p${p}`), 'rdfs:domain', ex(`C${n}`)))])]],
  ]) {
    it(`${what}: a few looks for each statement`, () => {
      const file = quads();
      const { seen, answer } = metered(() => both(file));
      assert.ok(!refusedForReads(answer));
      assert.ok(seen.looks > file.length, 'fixture: the reading looks things up');
      assert.ok(seen.looks <= LOOKS * file.length, `${seen.looks} looks for ${file.length} statements`);
    });
  }

  it('the characters it looks up by are those the file states, however many types lie below a line of long addresses', () => {
    const address = (n) => `${VOCAB}entity/${long(8_000)}${n}`;
    const file = [
      ...line(ANCESTORS, address), Q(N('ps'), 'sh:path', `${VOCAB}entity/Elsewhere#p`),
      ...times(100, n => [...shaped(`T${n}`, N('ps')), Q(ex(`T${n}`), 'rdfs:subClassOf', address(0))]),
    ];
    const { seen } = metered(() => both(file));
    assert.ok(seen.characters > 0, 'fixture: the reading looks texts up');
    assert.ok(seen.characters <= 4 * stated(file), `${seen.characters} characters looked up for ${stated(file)} in the file`);
  });

  it('nothing is kept under a text of more than 16,383 characters', () => {
    const at = (n) => `${VOCAB}entity/${long(ADDRESS_MAX - VOCAB.length - 'entity/'.length - 1)}${n}`;
    assert.equal(at(0).length, ADDRESS_MAX, 'fixture: the longest address');
    const quads = [
      ...times(3, n => [Q(at(n), 'rdf:type', 'owl:Class'), Q(at(n), 'rdfs:label', LIT(`Name${n}`)), Q(at(n), 'rdfs:comment', LIT(long(LONG_LITERAL))), Q(at(n), 'rdfs:subClassOf', at(n + 1))]),
      ...shaped('Low', N('ps')), Q(N('ps'), 'sh:path', at(0)), Q(N('ps'), 'sh:name', LIT(long(LONG_LITERAL))), Q(N(long(ADDRESS_MAX)), 'rdf:type', 'sh:NodeShape'),
    ];
    const { seen } = metered(() => both(quads));
    assert.ok(seen.longest > 0, 'fixture: the reading keeps things under texts');
    assert.ok(seen.longest <= HASHED_MAX, `something is kept under a text of ${seen.longest} characters`);
  });

  it('nor when an entry of the report moves for what the space keeps', () => {
    const far = (n) => `http://example.org/${long(ADDRESS_MAX - 'http://example.org/'.length - 1)}${n}`;
    const quads = [
      // A label the space holds without the inverse the file gives it, and statements no field holds, each named with its address.
      Q(`${VOCAB}edge/owns`, 'rdf:type', 'owl:ObjectProperty'), Q(`${VOCAB}edge/owns`, 'owl:inverseOf', `${VOCAB}edge/ownedBy`),
      Q(ex('C'), 'rdf:type', 'owl:Class'), ...times(3, n => Q(ex('C'), far(n), LIT('x'))),
    ];
    const { answer, seen } = metered(() => both(quads, { mode: 'expand', stored: { edge: { owns: {} } } }));
    assert.deepEqual(answer.refusals, []);
    assert.ok(answer.notTaken.some(entry => entry.why === 'kept-as-stored'), 'fixture: no entry moved for what the space keeps');
    assert.equal(answer.notTaken.filter(entry => entry.message.length > HASHED_MAX).length, 3, 'fixture: the entries with a long text');
    assert.ok(seen.longest <= HASHED_MAX, `something is kept under a text of ${seen.longest} characters`);
  });

  it('two long addresses that differ in one character are two types', () => {
    const at = (n) => ex(`${long(ADDRESS_MAX - ex('').length - 1)}${n}`);
    const answer = both([1, 2].flatMap(n => [Q(at(n), 'rdf:type', 'owl:Class'), Q(at(n), 'rdfs:label', LIT(`Name${n}`))]));
    assert.deepEqual(Object.keys(answer.typeSchemas.entity).sort(), ['Name1', 'Name2']);
  });
});

describe('what a schema file costs', () => {
  it('each member of a list counts, whether it is written as a list or as the cells of one', () => {
    const VALUES = 2_000;
    /** How much of a cell its member is at least: a cell is two statements of its own beside it, and the whole takes three to six times as long to read. */
    const OF_A_CELL = 1 / 6;
    const withList = (list, rest) => [...shaped('T', N('ps')), Q(N('ps'), 'sh:path', ex('colour')), Q(N('ps'), 'sh:in', list), ...rest];
    const value = (n) => LIT(`value ${n}`);
    const asCells = costOf(withList(N('v0'), cells('v', VALUES, value)));
    const asList = costOf(withList(LIST(...Array.from({ length: VALUES }, (_, n) => value(n))), []));
    assert.ok(asList > OF_A_CELL * asCells && asList <= asCells, `${asList} for a list of ${VALUES} values, ${asCells} for its cells`);
  });

  it('each way to look through a list counts every member it looks at', () => {
    const [MEMBERS, LIMIT] = [100, 10_000];
    for (const way of ['find', 'some', 'where', 'drop']) {
      const list = new Texts(LIMIT).list();
      for (let n = 0; n < MEMBERS; n += 1) list.add(n);
      assert.throws(() => { for (let n = 0; n < LIMIT / MEMBERS; n += 1) list[way](() => false); }, SchemaReadsExceeded, `${way} looks through a list without a count`);
    }
  });

  it('what a class is declared to be is found once, however many properties name it', () => {
    const [FEW, MANY] = [20, 60];
    /** What one more property costs of a class with `types` types beside `owl:Class`. */
    const furtherProperty = (types) => {
      const [few, many] = [FEW, MANY].map(count => costOf([
        Q(ex('C'), 'rdf:type', 'owl:Class'), ...times(types, n => Q(ex('C'), 'rdf:type', ex(`Kind${n}`))),
        ...times(count, n => [Q(ex(`p${n}`), 'rdf:type', 'owl:DatatypeProperty'), Q(ex(`p${n}`), 'rdfs:domain', ex('C'))]),
      ]));
      return (many - few) / (MANY - FEW);
    };
    const [one, many] = [furtherProperty(1), furtherProperty(200)];
    assert.ok(many <= 1.2 * one, `${many.toFixed(0)} for a further property of a class with 200 types, ${one.toFixed(0)} with one: its types are gone through again`);
  });

  it('a class above a type is walked once, however many of the classes below it name it as their parent', () => {
    const CLASSES = 120;
    /** What a file costs in which each class names the next `parents` classes as its parents, and holds a property at an address of its own. */
    const withParents = (parents) => {
      const above = (n) => Math.min(parents, CLASSES - 1 - n);
      const quads = times(CLASSES, n => [
        Q(ex(`A${n}`), 'rdf:type', 'owl:Class'), ...times(above(n), k => Q(ex(`A${n}`), 'rdfs:subClassOf', ex(`A${n + 1 + k}`))),
        Q(ex(`p${n}`), 'rdf:type', 'owl:DatatypeProperty'), Q(ex(`p${n}`), 'rdfs:domain', ex(`A${n}`)),
      ]);
      // Each class goes up over every relation of the classes above it.
      const relations = Array.from({ length: CLASSES }, (_, n) => above(n));
      return { cost: costOf(quads), statements: quads.length, relations: relations.reduce((sum, _, n) => sum + relations.slice(n).reduce((a, b) => a + b, 0), 0) };
    };
    const [one, many] = [withParents(1), withParents(30)];
    // What the longer file costs for its own statements is taken off by the cost of a statement in the shorter one.
    const upwards = many.cost - one.cost * many.statements / one.statements;
    assert.ok(upwards <= 3 * many.relations, `${upwards} for ${many.relations} relations gone over: a class is walked again for each class that names it`);
  });

  const text = 'word '.repeat(40);
  /** The most costly statements this product exports: `count` types with `parents` each in one line, long names, a description on each type and property. */
  const honest = (name, parents) => (count) => ({
    ...META, typeSchemas: {
      entity: Object.fromEntries(Array.from({ length: count }, (_, t) => [`${name}${t}`, {
        ...(t > 0 ? { subTypeOf: Array.from({ length: Math.min(parents, t) }, (_, k) => `${name}${t - 1 - k}`) } : {}), description: text,
        propertySchemas: { [`${name.toLowerCase()}${t}`]: { type: 'string', iri: ex(`${name}${t}`), description: text } },
      }])), fact: {}, chrono: {}, edge: {},
    },
  });
  for (const [what, name, parents] of [
    ['in one line, with names of 30 characters', 'ManufacturingOrderConfirmation', 1],
    ['in one line, with Russian names', 'ПроизводственныйЗаказ', 1],
    ['with 32 parents each', 'ManufacturingOrderConfirmation', 32],
  ]) {
    it(`an export of types ${what} is read whole up to the most statements a file may hold`, async () => {
      // Each further type of a line longer than the reader walks costs the same, so two files give the cost of one statement of a whole file.
      const [shorter, longer] = await Promise.all([300, 340].map(count => throughText(honest(name, parents)(count), 'turtle')));
      const each = (costOf(longer) - costOf(shorter)) / (longer.length - shorter.length);
      const ROOM_LEFT = 1.1;
      assert.ok(each * SCHEMA_RDF_MAX_QUADS * ROOM_LEFT <= SCHEMA_RDF_MAX_READS, `a statement costs ${each.toFixed(0)}, and the bound gives each ${SCHEMA_RDF_MAX_READS / SCHEMA_RDF_MAX_QUADS}`);
    });
  }

  /** An honest file of a tenth of the size gets a tenth of the room. */
  const A_TENTH = SCHEMA_RDF_MAX_READS / 10;
  it('200 properties that share one list of 250 values are read whole, in a tenth of the room 2,000 have', () => {
    const [TYPES, EACH, VALUES] = [2, 100, 250];
    const quads = [
      ...times(TYPES, t => [
        Q(ex(`T${t}`), 'rdf:type', 'owl:Class'), Q(ex(`S${t}`), 'rdf:type', 'sh:NodeShape'), Q(ex(`S${t}`), 'sh:targetClass', ex(`T${t}`)),
        ...times(EACH, n => [
          Q(ex(`S${t}`), 'sh:property', N(`ps${t}x${n}`)), Q(N(`ps${t}x${n}`), 'sh:path', ex(`colour${n}`)), Q(N(`ps${t}x${n}`), 'sh:in', N('value0')),
        ]),
      ]),
      ...cells('value', VALUES, n => LIT(`value ${n}`)),
    ];
    const answer = both(quads, { maxReads: A_TENTH });
    assert.deepEqual(answer.refusals, []);
    const values = Array.from({ length: VALUES }, (_, n) => `value ${n}`);
    const types = Object.values(answer.typeSchemas.entity);
    assert.equal(types.length, TYPES);
    for (const type of types) {
      const properties = Object.values(type.propertySchemas);
      assert.equal(properties.length, EACH);
      for (const property of properties) assert.deepEqual(property.enum, values);
    }
  });

  it('23 properties that share 200 domains are read whole, in a tenth of the room 2,000 domains have', () => {
    const [PROPERTIES, CLASSES] = [23, 200];
    const quads = [
      ...times(CLASSES, n => Q(ex(`C${n}`), 'rdf:type', 'owl:Class')),
      ...times(PROPERTIES, p => [Q(ex(`p${p}`), 'rdf:type', 'owl:DatatypeProperty'), ...times(CLASSES, n => Q(ex(`p${p}`), 'rdfs:domain', ex(`C${n}`)))]),
    ];
    const answer = both(quads, { maxReads: A_TENTH });
    assert.deepEqual(answer.refusals, []);
    const types = Object.values(answer.typeSchemas.entity);
    assert.equal(types.length, CLASSES);
    for (const type of types) assert.equal(Object.keys(type.propertySchemas).length, PROPERTIES);
  });
});
