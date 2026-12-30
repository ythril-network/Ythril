/**
 * What judging, keeping and running a rule costs follows the rule's own text, not the size of the type or the schema around it (Q-1255).
 *
 * ## What it prevents
 *
 * A verdict on a rule and its compiled form are kept and used again. What each is kept under has to tell two rules apart, and nothing more: written from
 * every property of a type, it would make each rule dearer with each property, and a type also has the properties of the types above it.
 *
 * ## What holds
 *
 * - One more property costs the same few steps for a type with rules, however many rules it has.
 * - What a verdict and a compiled rule are kept under does not grow with the properties, neither the first time nor when it is used again, and not with the
 *   length of an allowed value either.
 * - A pattern is built once while its rule is judged and once for a record, and not at all where its size is refused. Its parts count for each type that
 *   holds the rule, also where the verdict was kept.
 * - A save reads the patterns of the types it changes, and those of all types only where it adds to them or changes the rules of the space.
 *
 * The work is counted (`_counted-work.mjs`) and so are the characters of the keys; no clock is read, and every schema here is small.
 *
 * Run: node --test testing/standalone/a-rule-costs-what-its-own-text-costs.test.js   (requires a prior `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { RE2JS } from '@bufbuild/re2';
import { countedImport, workOf } from './_counted-work.mjs';

/** The most steps that one more property may cost: room to read its definition, none to name it again for each rule. */
const STEPS_FOR_A_PROPERTY = 30;
/** How much longer the keys of the larger schema may be: the numbers in its texts have a digit more. */
const ROOM = 1.1;
const RULES = 20;
const [FEW, MANY] = [50, 100];

let schema, internal, invalidRulesOf;
before(async () => {
  schema = await countedImport('../../schema/dist/index.js');
  internal = await countedImport('../../schema/dist/internal.js');
  ({ invalidRulesOf } = await import('../../server/dist/spaces/schema-rules.js'));
});

const many = (n, make) => Object.fromEntries(Array.from({ length: n }, (_, i) => make(i)));
const properties = (n) => many(n, i => [`p${i}`, { type: 'string' }]);
/** `n` rules that read one property each. `word` makes the texts new, so that nothing is kept of them yet. */
const rules = (n, word) => many(n, i => [`r${i}`, { rule: `self.properties.p${i} != "${word}"`, message: 'm' }]);
const type = (n, word) => ({ propertySchemas: properties(n), rules: rules(RULES, word) });
const typeWith = (rule) => ({ propertySchemas: properties(5), rules: { r: { rule, message: 'm' } } });

/** The characters `run` puts into, or asks of, a map as a key, for the keys `ours` says yes to. */
function keyText(run, ours) {
  const real = { get: Map.prototype.get, set: Map.prototype.set, has: Map.prototype.has };
  let characters = 0;
  for (const name of Object.keys(real)) {
    Map.prototype[name] = function (key, ...rest) {
      if (typeof key === 'string' && ours(key)) characters += key.length;
      return real[name].call(this, key, ...rest);
    };
  }
  try { run(); } finally { Object.assign(Map.prototype, real); }
  return characters;
}
const OF_A_VERDICT = (key) => key.startsWith('{"d":');
const OF_A_COMPILED_RULE = (key) => key.startsWith('entity\u0000type\u0000');

/** What one more property costs where `types` types hold it: the same rules beside FEW properties and beside MANY. `of(n)` gives the work for `n` properties. */
function aFurtherProperty(types, of) {
  const [few, more] = [FEW, MANY].map(n => workOf(of(n), url => url.includes('/schema/dist/')));
  const each = (more.most - few.most) / (types * (MANY - FEW));
  assert.ok(each <= STEPS_FOR_A_PROPERTY, `one more property costs ${each.toFixed(1)} steps, at most ${STEPS_FOR_A_PROPERTY} are allowed (${more.mostOf})`);
  return [few.value, more.value];
}
/** That the keys of the larger schema are as short as those of the smaller one, and that there were any. */
function asShort(what, few, more) {
  assert.ok(few > 0, `${what}: nothing was kept, so the keys changed their form and this case looks at nothing`);
  assert.ok(more <= few * ROOM, `${what}: ${few} characters of keys with ${FEW} properties, ${more} with ${MANY}`);
}

describe('the verdict on a rule', () => {
  it('costs no more for each rule where the type has more properties', () => {
    schema.typeRuleIssues('entity', type(RULES, 'the engine sets itself up at its first rule'));
    assert.deepEqual(aFurtherProperty(1, n => () => schema.typeRuleIssues('entity', type(n, `one type ${n}`))), [[], []]);
  });

  it('costs no more for each rule where the types inherit more properties', () => {
    const BELOW = 5;
    const save = (n) => {
      const entity = { Top: { propertySchemas: properties(n) }, ...many(BELOW, i => [`t${i}`, { subTypeOf: ['Top'], rules: rules(RULES, `${n} below ${i}`) }]) };
      return () => internal.typeSchemasRefusal({ entity }, { library: [], rdf: { before: true, after: true }, reserved: new Set() });
    };
    assert.deepEqual(aFurtherProperty(BELOW + 1, save), [null, null]);
  });

  it('is kept under a text that does not grow with the properties', () => {
    const kept = (n) => keyText(() => assert.deepEqual(schema.typeRuleIssues('entity', type(n, `kept ${n}`)), []), OF_A_VERDICT);
    asShort('a verdict', kept(FEW), kept(MANY));
  });

  it('is kept under a short text, however long an allowed value of a property is', () => {
    const kept = (n) => keyText(() => {
      const propertySchemas = { one: { type: 'string', enum: ['v'.repeat(n), 'w'.repeat(n)] } };
      assert.deepEqual(schema.typeRuleIssues('entity', { propertySchemas, rules: { r: { rule: `self.properties.one != 'value ${n}'`, message: 'm' } } }), []);
    }, OF_A_VERDICT);
    const [short, long, longer] = [100, 1_000, 3_000].map(kept);
    assert.ok(short > 0, 'nothing was kept, so the keys changed their form and this case looks at nothing');
    assert.ok(longer <= long * ROOM, `${long} characters of keys for a value of 1,000 characters, ${longer} for one of 3,000`);
  });

  it('is kept nowhere for a text over the length of a rule', () => {
    const tooLong = { propertySchemas: {}, rules: { r: { rule: `self.title == '${'t'.repeat(1_500)}'`, message: 'm' } } };
    let issues;
    const kept = keyText(() => { issues = schema.typeRuleIssues('entity', tooLong); }, key => key.includes('t'.repeat(1_000)));
    assert.equal(kept, 0, `${kept} characters of keys for a text of 1,500 characters`);
    assert.match(issues.map(i => i.message).join('\n'), /longer than the 1000 characters/);
  });
});

describe('a pattern', () => {
  /** How often the regex engine builds a pattern while `run` runs. */
  function builds(run) {
    const real = RE2JS.compile;
    let built = 0;
    RE2JS.compile = function (...args) { built++; return real.apply(this, args); };
    try { run(); } finally { RE2JS.compile = real; }
    return built;
  }

  it('is built once while its rule is judged, however often the rule uses it, and not again for a verdict that is kept', () => {
    const five = Array.from({ length: 5 }, (_, i) => `(has(self.properties.p${i}) && self.properties.p${i}.matches('^a{8}$'))`).join(' || ');
    assert.deepEqual([1, 2].map(() => builds(() => assert.deepEqual(schema.typeRuleIssues('entity', typeWith(five)), []))), [1, 0]);
    const ofASpace = { r: { rule: `self.tags.all(t, t.matches('^b{8}$'))`, message: 'm' } };
    assert.equal(builds(() => assert.deepEqual(schema.spaceRuleIssues(ofASpace), [])), 1, 'a rule of a space, judged for every kind');
  });

  it('is built once for a record, however many tags the record has', () => {
    const compiled = internal.compileRule('entity', 'type', new Set(), `self.tags.all(t, t.matches('^c{8}$'))`);
    for (const tags of [1, 40]) {
      const self = { title: 'x', type: 't', description: '', tags: Array.from({ length: tags }, () => 'cccccccc'), properties: {} };
      assert.equal(builds(() => assert.equal(compiled.run({ self }), true)), 1, `${tags} tags`);
    }
  });

  it('is not built where its rule is over the size, nor where the types together are over theirs', () => {
    const judged = (rule, left) => {
      let issues;
      const built = builds(() => { issues = schema.typeRuleIssues('entity', typeWith(rule), undefined, left); });
      return { built, refusals: issues.length };
    };
    const rule = `self.title.matches('^d{20}$')`;
    assert.deepEqual(internal.underSmallerRuleLimits({ rulePatternParts: 20 }, () => judged(rule)), { built: 0, refusals: 1 });
    assert.deepEqual(judged(rule, { parts: 3 }), { built: 0, refusals: 1 });
    assert.deepEqual(judged(rule, { parts: -1 }), { built: 0, refusals: 0 }, 'a type after the one that said it');
  });

  it('counts for each type that holds its rule, also where the verdict was kept', () => {
    const left = { parts: 40 };
    const judged = () => schema.typeRuleIssues('entity', typeWith(`self.title.matches('^f{20}$')`), undefined, left).map(i => i.message);
    assert.deepEqual(judged(), []);
    const [said, ...more] = judged();
    assert.match(said, /the patterns of the rules of all types/);
    assert.deepEqual(more, []);
  });
});

describe('a save', () => {
  it('reads the patterns of the types it changes, and those of all types only where it adds to them', () => {
    const TYPES = 5;
    const matching = (letters) => typeWith(`self.title.matches('^e{${letters}}$')`);
    const entity = many(TYPES, i => [`t${i}`, matching(i + 2)]);
    const stored = { usageNotes: 'before', typeSchemas: { entity } };
    /** How many rule texts are looked up while `change` is saved. */
    const read = (change) => {
      const texts = new Set();
      const save = () => assert.equal(internal.parseSpaceMeta({ ...stored, ...change }, { against: stored }).ok, true);
      keyText(save, key => { if (key.startsWith('self.title.matches(')) texts.add(key); return false; });
      return texts.size;
    };
    const withLast = (last) => ({ typeSchemas: { entity: { ...entity, [`t${TYPES - 1}`]: last } } });
    assert.equal(read({ usageNotes: 'after' }), 0);
    assert.equal(read(withLast(matching(1))), 2, 'the rule as it was and as it is');
    assert.equal(read(withLast({ propertySchemas: {} })), 1, 'the rule that goes');
    const { [`t${TYPES - 1}`]: _gone, ...others } = entity;
    assert.equal(read({ typeSchemas: { entity: others } }), 1, 'the type that goes');
    assert.equal(read(withLast(matching(9))), TYPES + 1, 'a larger pattern is judged with those of all types');
  });
});

describe('a compiled rule', () => {
  it('is kept under a text that does not grow with the properties, also when it is used again', () => {
    const kept = (n) => {
      const meta = { validationMode: 'strict', typeSchemas: { entity: { thing: type(n, `compiled ${n}`) } } };
      return [1, 2].map(() => keyText(() => assert.deepEqual(invalidRulesOf(meta), []), OF_A_COMPILED_RULE));
    };
    const [few, more] = [kept(FEW), kept(MANY)];
    for (const [i, when] of ['the first time', 'again'].entries()) asShort(when, few[i], more[i]);
  });

  it('is kept once for all types that hold it', () => {
    const shared = rules(RULES, 'held by several types');
    const held = (n) => {
      const entity = many(n, i => [`t${i}`, { propertySchemas: { ...properties(RULES), [`own${i}`]: { type: 'string' } }, rules: shared }]);
      const keys = new Set();
      keyText(() => assert.deepEqual(invalidRulesOf({ validationMode: 'strict', typeSchemas: { entity } }), []), key => { if (OF_A_COMPILED_RULE(key)) keys.add(key); return false; });
      return keys.size;
    };
    assert.deepEqual([held(1), held(5)], [RULES, RULES]);
  });
});
