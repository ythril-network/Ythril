/**
 * How large the patterns of a rule may be, how large those of a whole schema, and how many rules its types hold together.
 *
 * ## What holds
 *
 * - The patterns one rule passes to `matches()`, those of all types of a schema, and the number of rules the types hold together have a limit each. A schema
 *   over one of the three is refused when it is saved, and the refusal says which: the rule for the first, and for the other two that one sentence, whatever
 *   else is wrong with a rule that was not judged any more. The conditions of a conversion are held to the first two likewise.
 * - What a save adds is judged with what the schema holds already, however little of the schema the save carries and whatever it takes away besides.
 * - A schema that is stored already is read as it was and its rules go on answering. A change of it is taken when it adds no rule and no larger pattern. A
 *   request that carries all types is judged whole before it meets what is stored.
 *
 * Every case runs under small limits of its own (`underSmallerRuleLimits`), so none builds a schema of the size the real ones refuse. The real ones are the
 * numbers the docs state (`doc-cited-constants.test.js`). How a pattern is counted is held by
 * `a-pattern-is-counted-with-its-counts-written-out.test.js`.
 *
 * Run: node --test testing/standalone/a-schemas-rules-and-their-patterns-are-bounded-where-they-are-saved.test.js
 * (requires a prior `npm run build` in schema/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applicableRuleIssues, compileRule, conditionIssues, conversionStepIssues, parseInlineDefinition, parseSpaceMeta, patternParts, readingStoredRules,
  readStoredMeta, ruleLimits, spaceRuleIssues, typeRuleIssues, typesOfSpaceMeta, underSmallerRuleLimits, InlineTypeSchemaZ, SpaceMetaBody,
} from '../../schema/dist/internal.js';

/** Five types with a rule of the largest patterns, or two with `TEN` rules, are as many as a schema may hold here. */
const SMALL = { rulePatternParts: 40, schemaPatternParts: 200, schemaRules: 20 };
const FULL_TYPES = SMALL.schemaPatternParts / SMALL.rulePatternParts;
const TEN = 10;
const small = (run) => () => underSmallerRuleLimits(SMALL, run);

/** A pattern of 25 parts and as many letters `b` as it takes to come to `parts`. */
const patternOf = (parts) => `(?:aaaaaaaaaa){2}${'b'.repeat(parts - 25)}`;
const rule = (text) => ({ rule: text, message: 'm' });
const matching = (...patterns) => rule(patterns.map(p => `self.title.matches('${p}')`).join(' || '));
const typeOf = (...rules) => ({ propertySchemas: {}, rules: Object.fromEntries(rules.map((r, i) => [`r${i}`, r])) });
const typesOf = (number, make) => Object.fromEntries(Array.from({ length: number }, (_, i) => [`t${i}`, make(i)]));
const saved = (entity, more = {}, options = {}) => parseSpaceMeta({ typeSchemas: { entity }, ...more }, options);

const FULL = matching(patternOf(SMALL.rulePatternParts));
const OVER = matching(patternOf(SMALL.rulePatternParts + 1));
const PLAIN = rule(`self.title != ''`);
const BROKEN = rule('nobody');
const ONE_RULE = /passes matches\(\) patterns of more than 40 parts together with every count written out/;
const ALL_TYPES = /the patterns of the rules of all types have more than 200 parts together with every count written out/;
const NUMBER = /rules in the types of one schema: at most 20 may be declared/;

describe('the limits a test sets', () => {
  it('are smaller than the real ones and never larger, and hold only while the test runs', () => {
    const real = ruleLimits();
    assert.deepEqual(real, { rulePatternParts: 10_000, schemaPatternParts: 2_000_000, schemaRules: 10_000 });
    const larger = Object.fromEntries(Object.entries(real).map(([name, limit]) => [name, limit + 1]));
    assert.deepEqual(underSmallerRuleLimits(larger, ruleLimits), real);
    assert.deepEqual(underSmallerRuleLimits(SMALL, ruleLimits), SMALL);
    assert.throws(() => underSmallerRuleLimits(SMALL, () => { throw new Error('a case that fails'); }), /a case that fails/);
    assert.deepEqual(ruleLimits(), real);
  });

  it('leave no verdict behind, and take none from before', () => {
    const issues = () => typeRuleIssues('entity', typeOf(OVER));
    assert.deepEqual(issues(), []);
    assert.equal(underSmallerRuleLimits(SMALL, issues).length, 1);
    assert.deepEqual(issues(), []);
  });
});

describe('the patterns of one rule', () => {
  it('are taken up to the limit and refused from the next part on: for a type, for a space and for an entry of the library', small(() => {
    assert.deepEqual([FULL, OVER].map(r => patternParts(r.rule.split("'")[1])), [40, 41]);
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
  }));

  it('are counted together', small(() => {
    assert.deepEqual(typeRuleIssues('entity', typeOf(matching('a{9}', 'b{9}', 'c{9}'))), []);
    const many = matching(...['a', 'b', 'c', 'd'].map(letter => `(?:${letter}{3}){3}`));
    assert.match(typeRuleIssues('entity', typeOf(many)).map(i => i.message).join('\n'), ONE_RULE);
  }));
});

describe('the rules of all types of one schema', () => {
  it('have patterns up to a limit together, and one sentence says it of the first type over it', small(() => {
    assert.equal(saved(typesOf(FULL_TYPES, () => typeOf(FULL))).ok, true);
    const over = saved({ ...typesOf(FULL_TYPES + 1, () => typeOf(FULL)), last: typeOf(BROKEN) });
    assert.equal(over.ok, false);
    assert.match(over.message, ALL_TYPES);
    assert.match(over.message, /t5/);
    assert.doesNotMatch(over.message, /nobody|last/);
  }));

  it('are as many as the limit says, and one sentence says it before any is judged', small(() => {
    const ten = () => typeOf(...Array.from({ length: TEN }, () => PLAIN));
    assert.equal(saved(typesOf(2, ten)).ok, true);
    const over = saved({ ...typesOf(2, ten), last: typeOf(BROKEN) });
    assert.equal(over.ok, false);
    assert.match(over.message, /21 rules/);
    assert.match(over.message, NUMBER);
    assert.doesNotMatch(over.message, /nobody/);
  }));
});

describe('a save that carries a part of the schema', () => {
  const full = { typeSchemas: { entity: typesOf(FULL_TYPES, () => typeOf(FULL)) } };
  const many = { typeSchemas: { entity: typesOf(2, () => typeOf(...Array.from({ length: TEN }, () => PLAIN))) } };
  const plus = (stored, more, rest = {}) => saved({ ...stored.typeSchemas.entity, ...more }, rest, { against: stored });

  it('is refused for what it adds to types that are at a limit already', small(() => {
    assert.match(plus(full, { last: typeOf(matching('a')) }).message, ALL_TYPES);
    assert.match(plus(many, { last: typeOf(PLAIN) }).message, NUMBER);
    // Another type of the save, or a space rule that goes, makes no room.
    const stored = { ...full, rules: { all: PLAIN } };
    assert.match(plus(stored, { last: typeOf(matching('a')) }, { rules: {} }).message, ALL_TYPES);
  }));

  it('is taken where it takes away as much as it adds', small(() => {
    assert.equal(plus(full, { t0: typeOf(PLAIN), last: typeOf(matching('a')) }).ok, true);
    assert.equal(plus(many, { t0: typeOf(PLAIN), last: typeOf(PLAIN) }).ok, true);
  }));
});

describe('a schema that is stored already and is over a limit', () => {
  const ten = (i) => ({ ...typeOf(...Array.from({ length: TEN }, () => PLAIN)), description: `type ${i}` });
  const many = { typeSchemas: { entity: { ...typesOf(2, ten), last: typeOf(PLAIN) } } };
  const large = { typeSchemas: { entity: { ...typesOf(FULL_TYPES + 1, () => typeOf(FULL)), last: typeOf(OVER) } }, rules: { all: OVER } };

  it('is read whole', small(() => {
    for (const stored of [many, large]) {
      const read = readStoredMeta(stored);
      assert.deepEqual(read.skipped, []);
      assert.deepEqual(read.meta, stored);
      // In one parse: a body that refused it would be read type by type, with the same answer and a parse for each.
      assert.equal(readingStoredRules(() => SpaceMetaBody.safeParse(stored).success), true);
    }
  }));

  it('has rules that go on answering', small(() => {
    const compiled = compileRule('entity', 'type', new Set(), OVER.rule);
    assert.equal(compiled.ok, true);
    const view = (title) => ({ self: { title, type: 'thing', description: '', tags: [], properties: {} } });
    assert.deepEqual(['a'.repeat(20) + 'b'.repeat(16), 'a'].map(title => compiled.run(view(title))), [true, false]);
  }));

  it('takes an edit that adds no rule and no larger pattern, and refuses one that does', small(() => {
    const with_ = (stored, types, more = {}) => saved({ ...stored.typeSchemas.entity, ...types }, { rules: stored.rules, ...more }, { against: stored });
    assert.equal(with_(many, { last: { ...typeOf(PLAIN), description: 'edited' } }).ok, true);
    assert.equal(with_(many, { last: typeOf() }).ok, true);
    assert.equal(with_(large, { last: typeOf(FULL) }).ok, true);
    assert.equal(with_(large, {}, { usageNotes: 'edited' }).ok, true);
    const { t0, ...others } = large.typeSchemas.entity;
    assert.equal(saved({ ...others, renamed: t0 }, { rules: large.rules }, { against: large }).ok, true, 'a type that takes another name');
    const withAFact = { ...large, typeSchemas: { ...large.typeSchemas, fact: { moved: t0 } } };
    assert.equal(saved({ ...large.typeSchemas.entity, moved: t0 }, { rules: large.rules }, { against: withAFact }).ok, true, 'the one type of a kind, moved to another');
    for (const refused of [with_(many, { last: typeOf(PLAIN, PLAIN) }), with_(many, {}, { rules: { all: PLAIN } })]) {
      assert.equal(refused.ok, false);
      assert.match(refused.message, NUMBER);
    }
    assert.match(with_(large, { t0: typeOf(FULL, matching('a')) }).message, ALL_TYPES);
  }));

  it('gives up a space rule, takes other words, another name or fewer kinds for one, and refuses a rule that is new, reads otherwise or governs more', small(() => {
    const two = { ...PLAIN, kinds: ['entity', 'fact'] };
    const stored = { ...many, rules: { all: PLAIN, more: two } };
    const with_ = (rules) => saved(many.typeSchemas.entity, { rules }, { against: stored });
    const TAKEN = {
      'a rule less': { all: PLAIN },
      'no rule': {},
      'another message': { all: { ...PLAIN, message: 'edited' }, more: two },
      'another name': { all: PLAIN, renamed: two },
      'fewer kinds': { all: { ...PLAIN, kinds: ['chrono'] }, more: { ...PLAIN, kinds: ['fact'] } },
      'the same kinds in another order': { all: PLAIN, more: { ...PLAIN, kinds: ['fact', 'entity'] } },
      'an empty list for every kind': { all: { ...PLAIN, kinds: [] }, more: two },
      'the rule for fewer kinds first': { more: two, all: { ...PLAIN, message: 'edited' } },
      'one rule written as two': { all: { ...PLAIN, kinds: ['entity'] }, more: two, rest: { ...PLAIN, kinds: ['fact', 'chrono'] } },
    };
    for (const [what, rules] of Object.entries(TAKEN)) assert.equal(with_(rules).ok, true, what);
    const REFUSED = {
      'a rule more': { ...stored.rules, third: rule(`self.title != 'a'`) },
      'a rule held twice': { ...stored.rules, third: PLAIN },
      'another expression': { all: rule(`self.title != 'a'`), more: two },
      'one kind more': { all: PLAIN, more: { ...PLAIN, kinds: ['entity', 'fact', 'chrono'] } },
    };
    for (const [what, rules] of Object.entries(REFUSED)) {
      const refused = with_(rules);
      assert.equal(refused.ok, false, what);
      assert.match(refused.message, NUMBER, what);
    }
    const parts = { typeSchemas: { entity: typesOf(FULL_TYPES + 1, () => typeOf(FULL)) }, rules: stored.rules };
    assert.equal(saved(parts.typeSchemas.entity, { rules: { all: PLAIN } }, { against: parts }).ok, true);
    assert.match(saved(parts.typeSchemas.entity, { rules: { ...stored.rules, third: PLAIN } }, { against: parts }).message, ALL_TYPES);
  }));

  it('has the type that changes in the same save judged with the space rules that stay', () => underSmallerRuleLimits({ ...SMALL, schemaRules: 100 }, () => {
    const plain = (number) => typeOf(...Array.from({ length: number }, () => PLAIN));
    const stored = { typeSchemas: { entity: { ...typesOf(FULL_TYPES + 1, () => typeOf(FULL)), last: plain(50) } }, rules: { all: PLAIN, more: PLAIN } };
    const save = (last) => saved({ ...stored.typeSchemas.entity, last }, { rules: { all: PLAIN } }, { against: stored });
    assert.equal(save(plain(49)).ok, true);
    assert.match(save({ ...plain(50), description: 'edited' }).message, /51 rules apply to the entity type 'last'/);
  }));

  it('is told of the limit over all types once, whoever asks what applies to its records', small(() => {
    const OVER_BOTH = [
      [ALL_TYPES, { typeSchemas: { entity: typesOf(FULL_TYPES + 1, () => typeOf(FULL)) }, rules: { all: PLAIN } }],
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
  }));
});

describe('a schema inside the limits', () => {
  it('has all its types judged again when a space rule goes', () => {
    const twenty = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`s${i}`, PLAIN]));
    const stored = { typeSchemas: { entity: { thing: typeOf(...Array.from({ length: 50 }, () => PLAIN)) } }, rules: { ...twenty, large: PLAIN } };
    assert.match(saved(stored.typeSchemas.entity, { rules: twenty }, { against: stored }).message, /70 rules apply to the entity type 'thing'/);
  });
});

describe('the conditions of a conversion', () => {
  const type = { propertySchemas: {} };
  const meta = (...names) => ({ typeSchemas: { entity: Object.fromEntries(names.map(name => [name, type])) } });
  const froms = Array.from({ length: FULL_TYPES + 2 }, (_, i) => `from${i}`);
  const split = (from, ...whens) => ({ op: 'splitType', kind: 'entity', from, cases: whens.map(when => ({ when, to: 'aim' })), otherwise: from });
  const issuesOf = (steps) => conversionStepIssues(steps, meta(...froms), meta(...froms, 'aim')).map(({ step, code, message }) => [step, code, message]);

  it('have patterns of the size a rule may have', small(() => {
    assert.deepEqual(conditionIssues('entity', type, [FULL.rule]), []);
    const [issue, ...more] = conditionIssues('entity', type, [PLAIN.rule, OVER.rule]);
    assert.deepEqual([issue.path, more], [[1], []]);
    assert.match(issue.message, ONE_RULE);
  }));

  it('have patterns up to a limit together, over all splits, and the split that passes it says so', small(() => {
    assert.deepEqual(issuesOf(froms.slice(0, FULL_TYPES).map(from => split(from, FULL.rule))), []);
    const over = issuesOf(froms.map(from => split(from, FULL.rule)));
    assert.deepEqual(over.map(([step, code]) => [step, code]), [[FULL_TYPES, 'conditions_over_budget']]);
    assert.match(over[0][2], /the patterns of the conditions of one conversion have more than 200 parts together with every count written out/);
  }));
});

describe('the TypeScript of a schema over the limit for all types', () => {
  it('has every type, for each is judged by itself', small(() => {
    const { untranslated } = typesOfSpaceMeta({ typeSchemas: { entity: typesOf(FULL_TYPES + 1, () => typeOf(FULL)) } });
    assert.deepEqual(untranslated.filter(entry => entry.reason === 'type-skipped'), []);
  }));
});
