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
 * - What a verdict and a compiled rule are kept under does not grow with the properties, neither the first time nor when it is used again.
 *
 * The work is counted (`_counted-work.mjs`) and so are the characters of the keys; no clock is read, and every schema here is small.
 *
 * Run: node --test testing/standalone/a-rule-costs-what-its-own-text-costs.test.js   (requires a prior `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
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
