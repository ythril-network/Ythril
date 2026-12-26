/**
 * A pattern that a schema was saved with is run on the records of its type, also when it is as long as a pattern may be: an emoji is one
 * character in both checks.
 *
 * ## What it prevents
 *
 * The body a schema is saved with counts characters. If the check of a record counted an emoji as two, it would decline to run a pattern the
 * save had taken, and every record of that type would be refused from then on.
 *
 * Run: node --test testing/standalone/a-pattern-at-its-limit-is-run-on-every-record.test.js (requires a prior server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { recordViewOf } from '../../server/dist/brain/record-view.js';
import { SpaceMetaBody } from '../../server/dist/spaces/body-schemas.js';
import { validateEntity } from '../../server/dist/spaces/schema-validation.js';
import { MAX_PATTERN_LENGTH } from '../../server/dist/util/redos.js';

const GRIN = '\u{1F600}';
const schemaOf = (person) => ({ validationMode: 'strict', typeSchemas: { entity: { Person: person } } });
const PATTERNS = {
  'a property\'s pattern': (pattern) => schemaOf({ propertySchemas: { code: { type: 'string', pattern } } }),
  'a type\'s naming pattern': (namingPattern) => schemaOf({ namingPattern }),
};
/** What the check of a record says about a value that is not `pattern`: it does not match, or the pattern was not run. */
const said = (schema) => validateEntity(schema, recordViewOf('entity', { name: 'x', type: 'Person', properties: { code: 'x' } })).map(v => v.reason).join('\n');

for (const [name, schemaWith] of Object.entries(PATTERNS)) {
  describe(name, () => {
    for (const [what, char] of [['letters', 'y'], ['emoji', GRIN]]) {
      it(`of as many ${what} as the limit is saved, and run on a record`, () => {
        const schema = schemaWith(char.repeat(MAX_PATTERN_LENGTH));
        assert.equal(SpaceMetaBody.safeParse(schema).success, true, 'the save refuses it');
        assert.match(said(schema), /does not match/);
        assert.doesNotMatch(said(schema), /not evaluated/);
      });
      it(`of one of ${what} more is not saved, and not run`, () => {
        const schema = schemaWith(char.repeat(MAX_PATTERN_LENGTH + 1));
        assert.equal(SpaceMetaBody.safeParse(schema).success, false, 'the save takes it');
        assert.match(said(schema), /not evaluated/);
      });
    }
  });
}
