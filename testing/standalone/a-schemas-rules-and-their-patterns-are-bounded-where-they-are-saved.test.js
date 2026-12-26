/**
 * How large the patterns of a rule may be, how large those of a whole schema, and how many rules its types hold together.
 *
 * ## What holds
 *
 * - The patterns one rule passes to `matches()` have at most 10,000 parts together, every count in them written out; those of all types of a schema at most
 *   2,000,000; and the types of a schema hold at most 10,000 rules together. A schema over one of the three is refused when it is saved, and the refusal says
 *   which: the rule for the first, and for the other two that one sentence, whatever else is wrong with a rule that was not judged any more.
 * - A schema that is stored already is read as it was and its rules go on answering. A change of one type or of the space's rules is taken when it adds no
 *   rule; a save that carries all types is judged whole.
 *
 * How a pattern is counted is held by `a-pattern-is-counted-with-its-counts-written-out.test.js`.
 *
 * Run: node --test testing/standalone/a-schemas-rules-and-their-patterns-are-bounded-where-they-are-saved.test.js
 * (requires a prior `npm run build` in schema/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applicableRuleIssues, compileRule, parseInlineDefinition, parseSpaceMeta, patternParts, readStoredMeta, spaceRuleIssues, typeRuleIssues,
  typesOfSpaceMeta, InlineTypeSchemaZ,
} from '../../schema/dist/internal.js';

/** A pattern of 9,903 parts and as many letters `b` as it takes to come to `parts`. */
const patternOf = (parts) => `(?:aaaaaaaaaa){900}${'b'.repeat(parts - 9_903)}`;
const rule = (text) => ({ rule: text, message: 'm' });
const matching = (...patterns) => rule(patterns.map(p => `self.title.matches('${p}')`).join(' || '));
const typeOf = (...rules) => ({ propertySchemas: {}, rules: Object.fromEntries(rules.map((r, i) => [`r${i}`, r])) });
const typesOf = (number, make) => Object.fromEntries(Array.from({ length: number }, (_, i) => [`t${i}`, make(i)]));
const saved = (entity, more = {}, options = {}) => parseSpaceMeta({ typeSchemas: { entity }, ...more }, options);

const FULL = matching(patternOf(10_000));
const OVER = matching(patternOf(10_001));
const PLAIN = rule(`self.title != ''`);
const BROKEN = rule('nobody');
const ONE_RULE = /passes matches\(\) patterns of more than 10000 parts together with every count written out/;
const ALL_TYPES = /the patterns of the rules of all types have more than 2000000 parts together with every count written out/;
const NUMBER = /rules in the types of one schema: at most 10000 may be declared/;

describe('the patterns of one rule', () => {
  it('are taken up to 10,000 parts and refused from the next one on: for a type, for a space and for an entry of the library', () => {
    assert.deepEqual([patternParts(patternOf(10_000)), patternParts(patternOf(10_001))], [10_000, 10_001]);
    const DOORS = {
      type: (r) => typeRuleIssues('entity', typeOf(r)).map(i => i.message),
      space: (r) => spaceRuleIssues({ r0: r }).map(i => i.message),
      library: (r) => { const read = parseInlineDefinition(InlineTypeSchemaZ, 'entity', typeOf(r)); return read.ok ? [] : [read.message]; },
    };
    for (const [door, issues] of Object.entries(DOORS)) {
      assert.deepEqual(issues(FULL), [], door);
      const said = issues(OVER);
      assert.equal(said.length, 1, `${door}: ${said}`);
      assert.match(said[0], /rule 'r0'/, door);
      assert.match(said[0], ONE_RULE, door);
    }
  });

  it('are counted together', () => {
    assert.deepEqual(typeRuleIssues('entity', typeOf(matching('a{900}', 'b{900}', 'c{900}'))), []);
    const many = matching(...['a', 'b', 'c', 'd'].map(letter => `(?:${letter}{3}){900}`));
    assert.match(typeRuleIssues('entity', typeOf(many)).map(i => i.message).join('\n'), ONE_RULE);
  });
});

describe('the rules of all types of one schema', () => {
  it('have patterns of at most 2,000,000 parts together, and one sentence says it of the first type over it', () => {
    assert.equal(saved(typesOf(200, () => typeOf(FULL))).ok, true);
    const over = saved({ ...typesOf(201, () => typeOf(FULL)), last: typeOf(BROKEN) });
    assert.equal(over.ok, false);
    assert.match(over.message, ALL_TYPES);
    assert.match(over.message, /t200/);
    assert.doesNotMatch(over.message, /nobody|last/);
  });

  it('are at most 10,000, and one sentence says it before any is judged', () => {
    const fifty = () => typeOf(...Array.from({ length: 50 }, () => PLAIN));
    assert.equal(saved(typesOf(200, fifty)).ok, true);
    const over = saved({ ...typesOf(200, fifty), last: typeOf(BROKEN) });
    assert.equal(over.ok, false);
    assert.match(over.message, /10001 rules/);
    assert.match(over.message, NUMBER);
    assert.doesNotMatch(over.message, /nobody/);
  });
});

describe('a schema that is stored already and is over a limit', () => {
  const fifty = (i) => ({ ...typeOf(...Array.from({ length: 50 }, () => PLAIN)), description: `type ${i}` });
  const many = { typeSchemas: { entity: { ...typesOf(200, fifty), last: typeOf(PLAIN) } } };
  const large = { typeSchemas: { entity: { ...typesOf(201, () => typeOf(FULL)), last: typeOf(OVER) } }, rules: { all: OVER } };

  it('is read whole', () => {
    for (const stored of [many, large]) {
      const read = readStoredMeta(stored);
      assert.deepEqual(read.skipped, []);
      assert.deepEqual(read.meta, stored);
    }
  });

  it('has rules that go on answering', () => {
    const compiled = compileRule('entity', 'type', new Set(), OVER.rule);
    assert.equal(compiled.ok, true);
    const view = (title) => ({ self: { title, type: 'thing', description: '', tags: [], properties: {} } });
    assert.deepEqual(['a'.repeat(9_000) + 'b'.repeat(98), 'a'].map(title => compiled.run(view(title))), [true, false]);
  });

  it('takes an edit that adds no rule, and refuses one that does', () => {
    const with_ = (types, more = {}) => saved({ ...many.typeSchemas.entity, ...types }, more, { against: many });
    assert.equal(with_({ last: { ...typeOf(PLAIN), description: 'edited' } }).ok, true);
    assert.equal(with_({ last: typeOf() }).ok, true);
    for (const refused of [with_({ last: typeOf(PLAIN, PLAIN) }), with_({}, { rules: { all: PLAIN } })]) {
      assert.equal(refused.ok, false);
      assert.match(refused.message, NUMBER);
    }
    assert.equal(saved(large.typeSchemas.entity, { rules: large.rules, usageNotes: 'edited' }, { against: large }).ok, true);
  });

  it('gives up a space rule or takes another message for one, and refuses a rule that is new, reads otherwise or governs other kinds', () => {
    const stored = { ...many, rules: { all: PLAIN, more: PLAIN } };
    const with_ = (rules) => saved(many.typeSchemas.entity, { rules }, { against: stored });
    for (const rules of [{ all: PLAIN }, {}, { all: { ...PLAIN, message: 'edited' }, more: PLAIN }]) assert.equal(with_(rules).ok, true, JSON.stringify(rules));
    for (const rules of [{ ...stored.rules, third: PLAIN }, { all: rule(`self.title != 'a'`), more: PLAIN }, { all: { ...PLAIN, kinds: ['entity'] }, more: PLAIN }]) {
      const refused = with_(rules);
      assert.equal(refused.ok, false, JSON.stringify(rules));
      assert.match(refused.message, NUMBER);
    }
    const parts = { typeSchemas: { entity: typesOf(201, () => typeOf(FULL)) }, rules: stored.rules };
    assert.equal(saved(parts.typeSchemas.entity, { rules: { all: PLAIN } }, { against: parts }).ok, true);
    assert.match(saved(parts.typeSchemas.entity, { rules: { ...stored.rules, third: PLAIN } }, { against: parts }).message, ALL_TYPES);
  });

  it('has the type that changes in the same save judged with the space rules that stay', () => {
    const fits = typeOf(...Array.from({ length: 49 }, () => PLAIN)), full = typeOf(...Array.from({ length: 50 }, () => PLAIN));
    const stored = { typeSchemas: { entity: { ...typesOf(201, fifty), last: full } }, rules: { all: PLAIN, more: PLAIN } };
    const with_ = (last) => saved({ ...stored.typeSchemas.entity, last }, { rules: { all: PLAIN } }, { against: stored });
    assert.equal(with_(fits).ok, true);
    assert.match(with_({ ...full, description: 'edited' }).message, /51 rules apply to the entity type 'last'/);
  });

  it('inside the limits has all its types judged again when a space rule goes', () => {
    const twenty = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`s${i}`, PLAIN]));
    const stored = { typeSchemas: { entity: { thing: typeOf(...Array.from({ length: 50 }, () => PLAIN)) } }, rules: { ...twenty, large: OVER } };
    assert.match(saved(stored.typeSchemas.entity, { rules: twenty }, { against: stored }).message, /70 rules apply to the entity type 'thing'/);
  });

  it('is told of the limit over all types once, whoever asks what applies to its records', () => {
    const OVER_BOTH = [
      [ALL_TYPES, { typeSchemas: { entity: typesOf(201, () => typeOf(FULL)) }, rules: { all: PLAIN } }],
      [NUMBER, { ...many, rules: { all: PLAIN } }],
    ];
    for (const [sentence, meta] of OVER_BOTH) {
      for (const only of [undefined, { spaceRules: true, types: new Set() }]) {
        const issues = applicableRuleIssues(meta, only);
        assert.equal(issues.length, 1);
        assert.match(issues[0].message, sentence);
      }
      const whole = saved(meta.typeSchemas.entity, { rules: meta.rules });
      assert.equal(whole.ok, false);
      assert.equal(whole.message.match(new RegExp(sentence, 'g')).length, 1, whole.message);
    }
  });
});

describe('the TypeScript of a schema over the limit for all types', () => {
  it('has every type, for each is judged by itself', () => {
    const { untranslated } = typesOfSpaceMeta({ typeSchemas: { entity: typesOf(201, () => typeOf(FULL)) } });
    assert.deepEqual(untranslated.filter(entry => entry.reason === 'type-skipped'), []);
  });
});
