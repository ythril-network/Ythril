/**
 * A rule of a type is judged by the properties its text names, and by no other the type has (Q-1256).
 *
 * ## What it prevents
 *
 * The verdict on a rule is kept and given again. Kept under too little, a verdict is given for a type it does not hold for.
 *
 * ## What holds
 *
 * The verdict is kept under what the verdict reads, and nothing else. It follows everything a rule reads of a property: whether it is declared, its type, its
 * first and its last allowed value, however long; also of a property the text spells in another way than the schema.
 *
 * A text over the length of a rule is refused for its length, and nothing else is said of it.
 *
 * Run: node --test testing/standalone/a-cel-rule-is-judged-by-the-properties-it-names.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let schema;
before(async () => { schema = await import('../../schema/dist/index.js'); });

describe('the verdict on a rule', () => {
  const judged = (rule, propertySchemas) => schema.typeRuleIssues('entity', { propertySchemas, rules: { r: { rule, message: 'm' } } }).map(i => i.message);
  const other = { other: { type: 'number' } };
  const LONG = 'v'.repeat(10_000);
  /** The same text over types that differ in one thing it reads. Each is asked twice, so a kept verdict of the one would be given for the other. */
  const CASES = [
    ['the type of a property', 'self.properties.flag', { flag: { type: 'boolean' } }, { flag: { type: 'string' } }, /answers a string/],
    ['the first allowed value', 'self.properties.flag', { flag: { enum: [true, false] } }, { flag: { enum: ['yes', false] } }, /answers a string/],
    ['the last allowed value', 'self.properties.flag', { flag: { enum: [true, false] } }, { flag: { enum: [true, 'no'] } }, /answers a string/],
    ['a long allowed value', 'self.properties.flag', { flag: { enum: [true, false] } }, { flag: { enum: [LONG, false] } }, /answers a string/],
    ['the last character of a long allowed value', 'self.properties.flag.endsWith("b") ? "text" : true',
      { flag: { enum: [`${'v'.repeat(999)}a`] } }, { flag: { enum: [`${'v'.repeat(999)}b`] } }, /answers a string/],
    ['an allowed value beside a long one', 'self.properties.long == "x" ? true : self.properties.flag',
      { long: { enum: [LONG] }, flag: { enum: [true, false] } }, { long: { enum: [LONG] }, flag: { enum: ['yes', false] } }, /answers a string/],
    ['whether the property is declared', 'self.properties.flag == true', { flag: { type: 'boolean' } }, {}, /reads self\.properties\.flag, which this type does not declare/],
    ['whether a property is declared whose presence alone it asks for', 'has(self.properties.flag)', { flag: { type: 'boolean' } }, {}, /reads self\.properties\.flag, which this type does not declare/],
    ['a property the text spells with an escaped letter', 'self.properties["fl\\u0061g"]', { flag: { type: 'boolean' } }, { flag: { type: 'string' } }, /answers a string/],
    ['a property read inside a loop', 'self.tags.all(t, t != "x" && self.properties.flag)', { flag: { type: 'boolean' } }, {}, /reads self\.properties\.flag, which this type does not declare/],
  ];
  for (const [what, rule, holds, fails, words] of CASES) {
    it(`follows ${what}`, () => {
      for (let round = 0; round < 2; round++) {
        assert.deepEqual(judged(rule, { ...other, ...holds }), [], `${rule} is refused for a type it holds for`);
        const issues = judged(rule, { ...other, ...fails });
        assert.equal(issues.length, 1, `${rule} is accepted for a type it does not hold for`);
        assert.match(issues[0], words);
      }
    });
  }

  it('is, from the first character over the length of a rule, that the text is too long, and nothing else', () => {
    const undeclared = (length) => 'self.properties.flag == true'.padEnd(length);
    for (let round = 0; round < 2; round++) {
      assert.match(judged(undeclared(1_000), other).join('\n'), /reads self\.properties\.flag, which this type does not declare/);
      assert.deepEqual(judged(undeclared(1_001), other), [`rule 'r' is longer than the 1000 characters a rule may have`]);
    }
  });
});
