/**
 * A stored rule runs for a type that declares every property its text names, and is skipped for a type that does not (Q-1256).
 *
 * ## What it prevents
 *
 * A compiled rule is kept and used again: by other types with the same rule, and by the same type after its properties changed. Kept
 * under too little, a rule would run for a type that does not declare what it reads, or stay dead for a type that does.
 *
 * ## What holds
 *
 * Whichever type is asked first, the answer for each is the same: a rule is alive where every property it names is declared, by value or by
 * presence, and dead where one is missing. What else a type declares changes nothing. A rule of a space reads an open map, so it runs
 * whatever a type declares, also when a type has a rule of the same text. Only a rule of a space may compute the name it reads.
 *
 * Run: node --test testing/standalone/a-stored-rule-runs-for-each-type-that-declares-what-it-names.test.js   (requires a prior `npm run build` in server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { rule, strictMeta, recordOf, ruleRows, validateRecord, schemaRules } from './_cel-rules.mjs';

const RULE = 'rules.r';
const text = { type: 'string' };

/** Whether `expression` is alive on a type with `propertySchemas`: it speaks on a record that breaks it, and only a dead one is reported. */
async function isAlive(expression, propertySchemas, properties) {
  const meta = strictMeta({ rules: { r: rule(expression, 'the rule speaks') }, propertySchemas });
  const spoke = ruleRows(await validateRecord(meta, 'entity', recordOf.entity({ tags: ['a tag'], properties }))).some(r => r.field === RULE);
  const reportedDead = (await schemaRules()).invalidRulesOf(meta).length > 0;
  assert.equal(spoke, !reportedDead, `${expression}: spoke ${spoke}, reported dead ${reportedDead}`);
  return spoke;
}

/** Each expression is broken by a record on which `one` and `two` are `x`; `word` makes the text new, so nothing is kept of it yet. */
const READS = [
  ['a value', word => `self.properties.one == '${word}'`, ['one']],
  ['a presence', word => `!has(self.properties.one) && self.title != '${word}'`, ['one']],
  ['a name in brackets', word => `self.properties["one"] == '${word}'`, ['one']],
  ['a name spelled with an escaped letter', word => `self.properties["\\u006fne"] == '${word}'`, ['one']],
  ['a value inside a loop', word => `self.tags.all(t, t == self.properties.one + '${word}')`, ['one']],
  ['two values', word => `self.properties.one == '${word}' && self.properties.two == '${word}'`, ['one', 'two']],
  ['a value and a presence', word => `self.properties.one == '${word}' && has(self.properties.two)`, ['one', 'two']],
];
const PROPERTIES = { one: 'x', two: 'x', other: 'x' };
const declaring = names => Object.fromEntries(names.map(name => [name, text]));

describe('a stored rule is alive where the type declares what it names', () => {
  for (const [what, expression, names] of READS) {
    const full = declaring(names);
    const lacking = names.map(gone => declaring([...names.filter(n => n !== gone), 'other']));
    it(`reading ${what}: asked first where a property is missing, and then where it is declared`, async () => {
      const rule1 = expression('first');
      for (let round = 0; round < 2; round++) {
        for (const less of lacking) assert.equal(await isAlive(rule1, less, PROPERTIES), false, `${rule1} runs on a type with ${Object.keys(less)}`);
        assert.equal(await isAlive(rule1, full, PROPERTIES), true, `${rule1} is skipped on a type with ${Object.keys(full)}`);
      }
    });
    it(`reading ${what}: asked first where it is declared, and then where a property is missing`, async () => {
      const rule2 = expression('second');
      for (let round = 0; round < 2; round++) {
        assert.equal(await isAlive(rule2, { ...full, other: text }, PROPERTIES), true, `${rule2} is skipped on a type that declares more than it names`);
        for (const less of lacking) assert.equal(await isAlive(rule2, less, PROPERTIES), false, `${rule2} runs on a type with ${Object.keys(less)}`);
      }
    });
  }

  it('two types of one space with the same rule and different properties each get their own answer', async () => {
    const r = rule(`self.properties.one == 'side by side'`, 'the rule speaks');
    const meta = { validationMode: 'strict', typeSchemas: { entity: {
      left: { propertySchemas: { one: text }, rules: { r } },
      right: { propertySchemas: { other: text }, rules: { r } },
    } } };
    assert.deepEqual((await schemaRules()).invalidRulesOf(meta), ['typeSchemas.entity.right.rules.r']);
    const spoke = async type => ruleRows(await validateRecord(meta, 'entity', recordOf.entity({ type, properties: { one: 'x' } }))).map(row => row.field);
    assert.deepEqual([await spoke('left'), await spoke('right')], [[RULE], []]);
  });

  it('a rule of the space runs whatever the type declares, beside a dead rule of the type with the same text', async () => {
    const r = rule(`self.properties.one == 'one text at both levels'`, 'the rule speaks');
    for (const [propertySchemas, spoken] of [[{ other: text }, ['meta.rules.r']], [{ one: text }, ['meta.rules.r', RULE]]]) {
      const meta = strictMeta({ rules: { r }, spaceRules: { r }, propertySchemas });
      const rows = ruleRows(await validateRecord(meta, 'entity', recordOf.entity({ properties: { one: 'x' } }))).map(row => row.field);
      assert.deepEqual(rows.sort(), spoken);
    }
  });

  it('a rule that computes the name it reads runs for the space and never for a type, whichever is asked first', async () => {
    const record = recordOf.entity({ name: 'one', properties: { one: 'x' } });
    for (const order of [['space', 'type'], ['type', 'space']]) {
      const r = rule(`self.properties[self.title] == 'the ${order[0]} first'`, 'the rule speaks');
      for (const level of [...order, ...order]) {
        const meta = strictMeta({ ...(level === 'space' ? { spaceRules: { r } } : { rules: { r } }), propertySchemas: { one: text } });
        const rows = ruleRows(await validateRecord(meta, 'entity', record)).map(row => row.field);
        assert.deepEqual(rows, level === 'space' ? ['meta.rules.r'] : [], `${r.rule}, asked for a ${level}`);
      }
    }
  });

  it('a rule that reads a field only some kinds have is alive for those kinds alone', async () => {
    const r = rule(`self.title != 'x' && self.properties.one == 'by kind'`, 'the rule speaks');
    const types = { thing: { propertySchemas: { one: text }, rules: { r } } };
    assert.deepEqual((await schemaRules()).invalidRulesOf({ validationMode: 'strict', typeSchemas: { entity: types, edge: types } }), ['typeSchemas.edge.thing.rules.r']);
  });
});
