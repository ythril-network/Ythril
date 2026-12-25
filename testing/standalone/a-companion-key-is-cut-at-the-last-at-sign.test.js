/**
 * A companion key is read by one rule: a key that is itself a declared property is that property; otherwise it is cut at its LAST
 * `@`, the part before must be a property the type marks (`carries`), and the part after is `unit` for a quantity or a language tag
 * for a property in several languages (Q-989).
 *
 * ## The defect this prevents
 *
 * Every later ticket of plan D-92 (the write doors, reads, RDF export and import, both editors) reads and writes companion keys. A
 * second spelling of the cut (the first `@`, a declared `a@b` cut anyway, a tag stored as typed) stores two keys for one language and
 * refuses on one door what another accepts. The cut is `companionOf`, the one writer is `companionKey`, the record-level reader is
 * `companionsOf`, all in `schema/src/companion-keys.ts`.
 *
 * ## What is held
 *
 * - The cut table of the design: `label@de`, `label@zh-hant`, `label@ar--rtl`, `weight@unit`, a declared `a@b` with `a@b@de`, an
 *   unmarked `note@de`, `user@example.com`, `label@@de`, `@de`, and the refused `weight@g`, `label@unit`, `label@english`.
 * - `unit` is never a tag: `label@unit` is a kind mismatch, never German or anything else.
 * - `companionKey` canonicalises (`label@zh-Hant`) and throws on a bad tag, so no caller can store `label@zh-hant`.
 * - `companionsOf` reports two keys of one language, by case or by direction, as `language_repeated`, keeping the sorted-first key, and takes no
 *   longer for a record that repeats every language than its size asks for.
 * - `declaredCompanionClashes` names a declared property whose last-`@` base is a marked property.
 *
 * Run: node --test testing/standalone/a-companion-key-is-cut-at-the-last-at-sign.test.js
 * (requires a prior `npm --prefix schema run build`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as schema from '../../schema/dist/index.js';

const { companionOf, companionKey, companionsOf, declaredCompanionClashes } = schema;

const TYPE = {
  propertySchemas: {
    label: { type: 'string', carries: { kind: 'languages' } },
    weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } },
    'a@b': { type: 'string', carries: { kind: 'languages' } },
    'note@de': { type: 'string' },
    note: { type: 'string' },
  },
};

/** [key, the companion's kind, its property, and for a language its tag / for a refusal its code]. */
const CUTS = [
  ['label', 'value', 'label'],
  ['label@de', 'language', 'label', 'de'],
  ['label@zh-hant', 'language', 'label', 'zh-Hant'],
  ['label@ar--rtl', 'language', 'label', 'ar--rtl'],
  ['weight@unit', 'unit', 'weight'],
  ['a@b', 'value', 'a@b'],
  ['a@b@de', 'language', 'a@b', 'de'],
  ['note@de', 'value', 'note@de'],
  ['note@fr', 'value', 'note@fr'],
  ['user@example.com', 'value', 'user@example.com'],
  ['label@@de', 'value', 'label@@de'],
  ['@de', 'value', '@de'],
  ['weight@g', 'refused', 'weight', 'companion_kind_mismatch'],
  ['label@unit', 'refused', 'label', 'companion_kind_mismatch'],
  ['a@b@unit', 'refused', 'a@b', 'companion_kind_mismatch'],
  ['label@english', 'refused', 'label', 'language_tag_invalid'],
  ['label@', 'refused', 'label', 'language_tag_invalid'],
];

describe('a companion key is cut at the last @', () => {
  for (const [key, kind, property, extra] of CUTS) {
    it(`${key} is ${kind} of ${property}${extra ? ` (${extra})` : ''}`, () => {
      const got = companionOf(key, TYPE);
      assert.equal(got.kind, kind, JSON.stringify(got));
      assert.equal(got.property, property);
      if (kind === 'language') assert.equal(got.tag.tag, extra);
      if (kind === 'refused') {
        assert.equal(got.code, extra);
        assert.equal(got.key, key);
      }
    });
  }

  it('words the two kind mismatches by the design', () => {
    assert.equal(companionOf('weight@g', TYPE).sentence, '"weight@g": weight is a quantity; its unit is written as weight@unit.');
    assert.equal(companionOf('label@unit', TYPE).sentence, '"label@unit": label is text in several languages; a unit belongs on a quantity.');
    assert.equal(companionOf('label@english', TYPE).sentence, '"english" is not a language tag. Use a code such as en or en-GB.');
  });

  it('with no type, or a type that marks nothing, every key is an ordinary key', () => {
    assert.deepEqual({ ...companionOf('label@de', undefined) }, { kind: 'value', property: 'label@de' });
    assert.deepEqual({ ...companionOf('label@de', { propertySchemas: { label: { type: 'string' } } }) }, { kind: 'value', property: 'label@de' });
  });

  it('a marked property named like an inherited object member is read as its own key only', () => {
    assert.deepEqual({ ...companionOf('toString@de', TYPE) }, { kind: 'value', property: 'toString@de' });
  });
});

describe('unit is never a tag', () => {
  it('readLanguageTag refuses unit in every case, so label@unit can never be a language', () => {
    for (const spelling of ['unit', 'UNIT', 'Unit']) assert.equal(schema.readLanguageTag(spelling).refused, true, spelling);
  });
});

describe('companionKey is the one writer and canonicalises', () => {
  it('writes the canonical tag and the unit companion', () => {
    assert.equal(companionKey('label', 'zh-hant'), 'label@zh-Hant');
    assert.equal(companionKey('label', 'AR--RTL'), 'label@ar--rtl');
    assert.equal(companionKey('weight', 'unit'), 'weight@unit');
    assert.equal(companionKey('a@b', 'de'), 'a@b@de');
  });

  it('throws on a bad tag or an empty property, never answering a key that cuts wrong', () => {
    assert.throws(() => companionKey('label', 'english'), err => err.reason === 'unregistered');
    assert.throws(() => companionKey('', 'de'));
  });
});

describe('companionsOf reads a record', () => {
  it('collects the value, the languages and the unit per marked property', () => {
    const { byProperty, issues } = companionsOf({ label: 'Hello', 'label@de': 'Hallo', 'label@fr': 'Salut', weight: 2, 'weight@unit': 'g', note: 'x' }, TYPE);
    assert.deepEqual(issues, []);
    const label = byProperty.get('label');
    assert.equal(label.value, 'Hello');
    assert.deepEqual([...label.languages.keys()].sort(), ['de', 'fr']);
    assert.equal(label.languages.get('de').value, 'Hallo');
    assert.equal(label.languages.get('de').key, 'label@de');
    assert.deepEqual(byProperty.get('weight').unit, { key: 'weight@unit', value: 'g' });
    assert.equal(byProperty.has('note'), false, 'an unmarked property is not a companion entry');
  });

  it('reports label@de beside label@DE as language_repeated and keeps the sorted-first key', () => {
    const { byProperty, issues } = companionsOf({ 'label@de': 'b', 'label@DE': 'a' }, TYPE);
    assert.deepEqual(issues.map(i => [i.code, i.property, i.keys]), [['language_repeated', 'label', ['label@DE', 'label@de']]]);
    assert.equal(byProperty.get('label').languages.get('de').key, 'label@DE');
  });

  it('keeps the same key and reports the same issues whatever order the record lists its keys in', () => {
    const keys = ['label@De', 'label@de', 'label@DE'];
    const read = order => companionsOf(Object.fromEntries(order.map(k => [k, k])), TYPE);
    const want = read(keys);
    assert.equal(want.byProperty.get('label').languages.get('de').key, 'label@DE');
    assert.deepEqual(want.issues.map(i => i.keys), [['label@DE', 'label@De'], ['label@DE', 'label@de']]);
    for (const order of [[...keys].reverse(), [keys[1], keys[2], keys[0]]]) {
      const got = read(order);
      assert.deepEqual(got.issues, want.issues);
      assert.equal(got.byProperty.get('label').languages.get('de').key, 'label@DE');
    }
  });

  it('reports label@ar beside label@ar--rtl as language_repeated', () => {
    const { issues } = companionsOf({ 'label@ar--rtl': 'b', 'label@ar': 'a' }, TYPE);
    assert.deepEqual(issues.map(i => [i.code, i.keys]), [['language_repeated', ['label@ar', 'label@ar--rtl']]]);
    assert.match(issues[0].sentence, /label@ar/);
  });

  it('reads languages that are each spelled twice about as fast as the same number of different ones', () => {
    // A ratio of two readings in one process, never a figure in milliseconds. The best of three attempts, so one noisy sample is no verdict.
    const pairs = 10_000;
    const record = second => Object.fromEntries(Array.from({ length: pairs }, (_, i) => [[`label@de-x-l${i}`, 'v'], [`label@${second}-x-l${i}`, 'v']]).flat());
    const [different, twice] = [record('fr'), record('DE')];
    const timed = properties => { const start = performance.now(); const { issues } = companionsOf(properties, TYPE); return { ms: performance.now() - start, issues: issues.length }; };
    assert.equal(timed(different).issues, 0);
    const ratios = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      const [base, read] = [timed(different), timed(twice)];
      assert.equal(read.issues, pairs, 'the record names no language twice, so this case proves nothing');
      ratios.push(read.ms / base.ms);
      if (read.ms < 10 * base.ms) break;
    }
    assert.ok(Math.min(...ratios) < 10, `a record of ${pairs} languages spelled twice took ${ratios.map(r => r.toFixed(1)).join(', ')} times as long as one of ${2 * pairs} different ones`);
  });

  it('reports a refused companion with its key and code', () => {
    const { issues } = companionsOf({ 'label@english': 'x', 'weight@g': 1 }, TYPE);
    assert.deepEqual(issues.map(i => [i.code, i.keys]).sort(), [['companion_kind_mismatch', ['weight@g']], ['language_tag_invalid', ['label@english']]]);
  });
});

describe('declaredCompanionClashes', () => {
  it('names every declared property whose last-@ base is a marked property', () => {
    const type = { propertySchemas: { ...TYPE.propertySchemas, 'label@de': { type: 'string' }, 'weight@x': { type: 'number' }, 'a@b@c': { type: 'string' } } };
    assert.deepEqual(declaredCompanionClashes(type), [
      { declared: 'a@b@c', marked: 'a@b' }, { declared: 'label@de', marked: 'label' }, { declared: 'weight@x', marked: 'weight' },
    ]);
    assert.deepEqual(declaredCompanionClashes(TYPE), []);
  });
});
