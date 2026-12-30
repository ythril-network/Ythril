/**
 * An entry of a schema import's answer names a statement or a change in a bounded length: it repeats no long value and no long address.
 *
 * The answer lists what the file's statements were read to: `taken`, `notTaken`, `changes`, and the statements a refusal names. Each list is cut to a
 * number of entries. An entry may carry a value of the file, and many statements may share one, so the number of entries alone bounds nothing.
 *
 * ## What it holds
 *
 * - A value (`value` of a taken entry, `from` and `to` of a change) is repeated as it is up to 2,000 characters of JSON. A longer one is not in the entry,
 *   and `leftOut` names the field it would stand in. Nobody takes it for a statement that sets no value: such an entry has neither.
 * - The subject, the constraint and the object of an entry show at most 300 characters, and a text that was cut says so.
 * - A long value is looked at only as far as the bound goes, however many entries share it.
 *
 * Run: node --test testing/standalone/an-entry-of-a-schema-answer-repeats-no-long-text.test.js (server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const MODULE = 'server/src/spaces/schema-rdf-entries.ts';
const entries = await import('../../server/dist/spaces/schema-rdf-entries.js').catch(() => ({}));
/** The function `name` of the module, asked inside a case, so a case fails on its own rule when it is missing. */
const of = (name) => {
  assert.equal(typeof entries[name], 'function', `${name} is not exported by ${MODULE}: an entry goes out as long as the file makes it`);
  return entries[name];
};

/** The longest value an entry repeats, in characters of JSON, and the longest text it shows of an address: what the guide says. */
const [VALUE_MAX, TEXT_MAX] = [2_000, 300];
const where = { kind: 'entity', type: 'Thing', prop: 'size' };
const REF = { subject: 'http://example.org/Thing', constraint: 'sh:in', object: '(a list)' };
const taken = (value) => ({ source: 'shacl', ...REF, field: 'enum', where, ...(value === undefined ? {} : { value }) });
const change = (from, to) => ({ change: 'change-field', kind: 'entity', type: 'Thing', prop: 'size', field: 'enum', from, to });

/** `around` a text of as many letters as make its JSON `characters` long. */
const filled = (characters, around) => around('a'.repeat(characters - JSON.stringify(around('')).length));
/** Values of each kind a field holds. */
const VALUES = {
  'a text': text => text,
  'a text that JSON writes longer': text => `${'"'.repeat(100)}${text}`,
  'a list of texts': text => ['b'.repeat(500), 'c', text],
  'a list of numbers and booleans': text => [-1.5e-300, true, null, text],
  'a group of fields': text => ({ rule: 'size(self.name) > 0', message: text }),
};

describe('an entry of a schema answer repeats no long value', () => {
  for (const [what, around] of Object.entries(VALUES)) {
    it(`${what} is repeated up to the bound, and left out by name above it`, () => {
      const [fits, over] = [filled(VALUE_MAX, around), filled(VALUE_MAX + 1, around)];
      assert.deepEqual([fits, over].map(v => JSON.stringify(v).length), [VALUE_MAX, VALUE_MAX + 1], 'fixture: the lengths');
      assert.deepEqual(of('namedTaken')(taken(fits)), taken(fits));
      assert.deepEqual(of('namedTaken')(taken(over)), { ...taken(undefined), leftOut: ['value'] });
    });
  }

  it('each side of a change is left out for itself', () => {
    const [short, long] = [['a', 'b'], ['a'.repeat(VALUE_MAX)]];
    const { from: _from, to: _to, ...bare } = change();
    assert.deepEqual(of('namedChange')(change(short, short)), change(short, short));
    assert.deepEqual(of('namedChange')(change(long, short)), { ...bare, to: short, leftOut: ['from'] });
    assert.deepEqual(of('namedChange')(change(short, long)), { ...bare, from: short, leftOut: ['to'] });
    assert.deepEqual(of('namedChange')(change(long, long)), { ...bare, leftOut: ['from', 'to'] });
  });

  it('an entry that sets no value has neither a value nor a word of one', () => {
    assert.deepEqual(of('namedTaken')(taken()), taken());
    const added = { change: 'add-type', kind: 'entity', type: 'Thing' };
    assert.deepEqual(of('namedChange')(added), added);
    // `false`, zero and the empty text are values.
    for (const value of [false, 0, '']) assert.deepEqual(of('namedTaken')(taken(value)), taken(value));
  });

  it('a long value is looked at only as far as the bound goes', () => {
    let reads = 0;
    const list = new Proxy(Array.from({ length: 5_000 }, (_, n) => n), { get(own, key, on) { if (/^\d+$/.test(String(key))) reads += 1; return Reflect.get(own, key, on); } });
    assert.deepEqual(of('namedTaken')(taken(list)).leftOut, ['value']);
    assert.ok(reads > 0 && reads <= VALUE_MAX, `${reads} members were read to find that the list is too long`);
  });
});

describe('an entry of a schema answer shows the start of a long text', () => {
  const LONG = `http://example.org/${'a'.repeat(5_000)}`;
  for (const [name, entry] of Object.entries({
    namedTaken: { ...taken('x'), subject: LONG, constraint: LONG, object: LONG },
    namedNotTaken: { subject: LONG, constraint: LONG, object: LONG, why: 'no-field', message: LONG, where },
    namedStatement: { subject: LONG, constraint: LONG, object: LONG },
  })) {
    it(`${name}: a long address is cut and says so, a short one stays as it is`, () => {
      const named = of(name)(entry);
      for (const field of ['subject', 'constraint', 'object', ...('message' in entry ? ['message'] : [])]) {
        assert.ok(named[field].startsWith(LONG.slice(0, 100)), `${field} no longer shows what it names: ${named[field].slice(0, 100)}`);
        assert.match(named[field], /…\(\+\d+ chars\)$/, `${field} reads as if it were whole`);
        assert.ok(named[field].length <= TEXT_MAX + '…(+5000 chars)'.length, `${field}: ${named[field].length} characters`);
      }
      const short = { ...entry, ...REF, ...('message' in entry ? { message: 'no field holds it' } : {}) };
      assert.deepEqual(of(name)(short), short);
    });
  }

  it('namedInferred: each address of an inference is cut and says so, and everything else of it stays as it is', () => {
    const term = { kind: 'entity', type: 'Thing', support: 2, confidence: 1 };
    const inference = (address) => ({
      types: [{ ...term, iri: address }], properties: [{ ...term, prop: 'size', iri: address, datatype: 'string' }], edges: [{ ...term, kind: 'edge', type: 'owns', iri: address }],
      mixed: [{ predicate: address, counts: { string: 1, number: 1 }, majority: 'string', share: 0.5 }], multiValued: [{ kind: 'entity', type: 'Thing', predicate: address, subjects: 2 }],
      renamed: [{ iri: address, name: 'size_2', wanted: 'size', kind: 'entity', type: 'Thing' }], openEndpoints: [{ type: 'owns', side: 'to', why: 'no-type' }],
      notInferred: [{ iri: address, why: 'multi-valued' }], multiTyped: [{ iri: address, subjects: 1 }], counts: { types: 1, notInferred: 700 },
    });
    const short = inference(REF.subject);
    assert.deepEqual(of('namedInferred')(short), short);
    const [named, cut] = [of('namedInferred')(inference(LONG)), of('shownText')(LONG)];
    assert.match(cut, /…\(\+\d+ chars\)$/, 'fixture: the address is cut');
    assert.deepEqual(named, inference(cut));
  });
});
