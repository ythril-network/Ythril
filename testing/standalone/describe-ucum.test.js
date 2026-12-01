/**
 * `describeUcum` says what a usual unit is, from the UCUM table alone: its name, UCUM's property and units of its kind (Q-1005, design Q8).
 *
 * ## The defect this prevents
 *
 * The schema editor checks a quantity's usual unit while it is typed ("kilogram. Values in g or [lb_av] are converted for comparing."). No
 * export gave a unit's name or the units of its kind: `readUcum('kg')` answers code, magnitude, dimension, kind and property, and the units of
 * a kind came out only of a refusal. A client reading names out of the XML itself would be a second table reader.
 *
 * ## What is held
 *
 * - `kg`: name `kilogram` (the prefix's name and the atom's), property `mass`, examples of the mass kind without `kg` itself.
 * - `m/s`: a compound code has no name, but its property and kind.
 * - `{rbc}`: an annotated unit is compared only with itself (`kind: 'annotated'`).
 * - `kilo`: the refusal `readUcum` gives, with its sentence.
 * - The browser entry (`./units`) exports the same function, which takes the table it is passed.
 *
 * Run: node --test testing/standalone/describe-ucum.test.js   (needs `npm run build` in schema/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as schema from '../../schema/dist/index.js';
import * as units from '../../schema/dist/units.js';

describe('describeUcum', () => {
  it('kg is a kilogram, a mass, compared with g and [lb_av]', () => {
    const d = schema.describeUcum('kg');
    assert.equal(d.code, 'kg');
    assert.equal(d.name, 'kilogram');
    assert.equal(d.property, 'mass');
    assert.equal(d.kind, 'ordinary');
    assert.deepEqual(d.examples, ['g', '[lb_av]']);
  });

  it('g is a gram; m is a meter', () => {
    assert.equal(schema.describeUcum('g').name, 'gram');
    assert.deepEqual(schema.describeUcum('g').examples, ['kg', '[lb_av]']);
    assert.equal(schema.describeUcum('m').name, 'meter');
  });

  it('a compound code has no name, but its property', () => {
    const d = schema.describeUcum('m/s');
    assert.equal(d.name, undefined);
    assert.equal(d.kind, 'ordinary');
    assert.equal(typeof d.property, 'string');
  });

  it('an annotated unit is compared only with itself', () => {
    assert.equal(schema.describeUcum('{rbc}').kind, 'annotated');
  });

  it('a code that is no unit is the refusal readUcum gives', () => {
    const d = schema.describeUcum('kilo');
    assert.equal(d.refused, true);
    assert.equal(d.sentence, schema.readUcum('kilo').sentence);
  });

  it('the browser entry exports it and reads the table it is passed', () => {
    assert.equal(units.describeUcum, schema.describeUcum);
    const table = units.readUcumTable(readFileSync('schema/ucum/ucum-essence.xml', 'utf8'));
    assert.equal(units.describeUcum('kg', table).name, 'kilogram');
  });
});
