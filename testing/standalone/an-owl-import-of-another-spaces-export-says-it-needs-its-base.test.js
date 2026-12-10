/**
 * An OWL schema import of an export of another space, read with no `sourceBase`, names `sourceBase` in its refusal (Q-778 drive observation O1).
 *
 * ## What it prevents
 *
 * The export's terms sit under the exporting space's base. Read with the importing space's names and no `sourceBase`, none of them reads as a
 * term of the importing space, and the file was refused with a class-and-property contradiction on every label, in words that name neither the
 * other base nor the parameter that fixes it: a user could not tell what to change.
 *
 * ## The rows
 *
 * - The file's terms all sit under one base other than the space's, no `sourceBase` given: every refusal's text names that base and `sourceBase`.
 * - The same file read with `sourceBase` gives no refusal (the control).
 * - A refusal in a file whose terms sit under the space's own base does not name `sourceBase`.
 *
 * Run: node --test testing/standalone/an-owl-import-of-another-spaces-export-says-it-needs-its-base.test.js   (after the server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { META, BASE, VOCAB, read, exported } from './_schema-from-rdf-doors.mjs';

const OTHER_BASE = 'https://ythril.example.org/ld/space-2/';
const OTHER = { ...structuredClone(META), rdf: { ...META.rdf, base: OTHER_BASE, vocab: `${OTHER_BASE}vocab/` } };

describe('an OWL import of another space\'s export with no sourceBase', () => {
  it('names the base the file sits under and sourceBase, in every refusal', () => {
    const answer = read(exported(META), { meta: OTHER, from: ['declared'] });
    assert.ok(answer.refusals.length > 0, 'the premise: the file is refused read with another space\'s names');
    for (const refusal of answer.refusals) {
      assert.ok(refusal.message.includes(BASE), `the refusal does not name the file's base ${BASE}: ${refusal.message}`);
      assert.match(refusal.message, /sourceBase/, refusal.message);
    }
  });

  it('control: read with the source space\'s names (sourceBase), the file is not refused', () => {
    const answer = read(exported(META), { meta: OTHER, source: { base: BASE, vocab: VOCAB }, from: ['declared'] });
    assert.deepEqual(answer.refusals, []);
  });

  it('a refusal of a file under the space\'s own base does not name sourceBase', () => {
    const quads = exported(META);
    const knows = quads.find(q => q.subject.kind === 'iri' && q.subject.value === `${VOCAB}edge/knows` && q.object.kind === 'iri' && q.object.value.endsWith('ObjectProperty'));
    assert.ok(knows, 'the premise: the export declares knows as an object property');
    const twin = { ...knows, object: { kind: 'iri', value: 'http://www.w3.org/2002/07/owl#DatatypeProperty' } };
    const answer = read([...quads, twin], { from: ['declared'] });
    assert.ok(answer.refusals.length > 0, 'the premise: a property declared both a datatype and an object property is refused');
    for (const refusal of answer.refusals) assert.doesNotMatch(refusal.message, /sourceBase/, refusal.message);
  });
});
