/**
 * The sentence of a schema refusal names the ancestor that makes a requirement the record misses (drive finding DR2).
 *
 * ## What it prevents
 *
 * A `Cat` below `Animal` is refused for the `legs` that `Animal` requires. The row carries `inheritedFrom: 'Animal'`, but the sentence said
 * only `properties.legs`, and most MCP clients show an error's text alone, so an agent never learned WHICH type to read to fix the record.
 * REST has the structured row in its body; the sentence is what the MCP text and a batch row carry, so the sentence names the ancestor too
 * (`describeUpdateViolations`, the one place it is made, and the batch row's reason that joins the rows' own reasons).
 *
 * ## What holds
 *
 * - A required property an ancestor makes is said "Required by Animal: legs.", grouped by ancestor; an own requirement says nothing more
 *   than the field, as before.
 * - Any other inherited row says where it is inherited from, so an unresolved reference an ancestor brought is not blamed on the type.
 * - Pre-existing rows are reported as before, with no ancestor line.
 *
 * Run: node --test testing/standalone/a-refusal-sentence-names-the-ancestor-that-requires.test.js   (after `npm run build:server`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const DIST = '../../server/dist/';
const { describeUpdateViolations, inheritedNote } = await import(`${DIST}brain/write-validation.js`);
const { schemaViolation } = await import(`${DIST}spaces/schema-violation-codes.js`);

const required = (property, inheritedFrom) => schemaViolation('required', { missingProperty: property },
  { field: `properties.${property}`, value: null, ...(inheritedFrom ? { inheritedFrom } : {}) });

describe('the sentence of a refusal names the ancestor that requires', () => {
  it('a requirement of Animal: the sentence says "Required by Animal: legs"', () => {
    const text = describeUpdateViolations([required('legs', 'Animal')], []);
    assert.match(text, /^The change violates this space's schema: properties\.legs\./);
    assert.match(text, /Required by "?Animal"?: legs\./);
  });

  it('two ancestors: one clause each, the properties of one ancestor together', () => {
    const text = describeUpdateViolations([required('legs', 'Animal'), required('name', 'Thing'), required('tail', 'Animal')], []);
    assert.match(text, /Required by "?Animal"?: legs, tail\./);
    assert.match(text, /Required by "?Thing"?: name\./);
  });

  it('an own requirement is the sentence it always was', () => {
    assert.equal(describeUpdateViolations([required('colour')], []), "The change violates this space's schema: properties.colour.");
    assert.equal(inheritedNote([required('colour')]), '');
  });

  it('an inherited row that is no requirement says where it is inherited from', () => {
    const row = schemaViolation('ref_unresolved', { entry: 'library:ghost' }, { field: '$ref', value: 'library:ghost', inheritedFrom: 'Animal' });
    const text = describeUpdateViolations([row], []);
    assert.match(text, /Inherited from "?Animal"?: \$ref\./);
    assert.doesNotMatch(text, /Required by/);
  });

  it('a pre-existing row is reported as before, with no ancestor line', () => {
    const text = describeUpdateViolations([], [required('legs', 'Animal')]);
    assert.doesNotMatch(text, /Required by/);
  });

  it('introduced and pre-existing together name the ancestor of the introduced row only', () => {
    const text = describeUpdateViolations([required('legs', 'Animal')], [required('name', 'Thing')]);
    assert.match(text, /Required by "?Animal"?: legs\./);
    assert.doesNotMatch(text, /Required by "?Thing/);
  });

  it('the note is the one the batch row reuses: the rows\' own reasons, then the same clause', () => {
    assert.equal(typeof inheritedNote, 'function', 'inheritedNote is not exported: the batch row would spell the clause again');
    assert.match(inheritedNote([required('legs', 'Animal')]), /Required by "?Animal"?: legs\./);
  });
});
