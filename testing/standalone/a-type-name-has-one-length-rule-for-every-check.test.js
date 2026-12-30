/**
 * Every check of a type name's length takes the same names: at most `TYPE_NAME_MAX` characters, an emoji counted as one.
 *
 * ## What it prevents
 *
 * The body a schema is saved with counts characters. A second check that counted an emoji as two would refuse a name the schema holds: the
 * type could be declared, and then not be converted, not be listed among the types a schema may declare, or lose its earlier names when an
 * RDF schema is read. So each check is asked for the same names here, and its answer compared with the body's.
 *
 * The door that reads one type's versions is asked in `a-type-history-groups-versions-into-definitions-db.test.js`, which has a database.
 *
 * Run: node --test testing/standalone/a-type-name-has-one-length-rule-for-every-check.test.js (requires a prior server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { conversionStepIssues, ConvertRecordsZ, isDeclarableTypeName, TYPE_NAME_MAX } from '../../schema/dist/internal.js';
import { SpaceMetaBody } from '../../server/dist/spaces/body-schemas.js';
import { Store } from '../../server/dist/rdf/schema-from-rdf-store.js';

const GRIN = '\u{1F600}';
const NAMES = {
  'one letter': ['x', true],
  'letters, at the bound': ['x'.repeat(TYPE_NAME_MAX), true],
  'letters, one over': ['x'.repeat(TYPE_NAME_MAX + 1), false],
  'emoji, at the bound': [GRIN.repeat(TYPE_NAME_MAX), true],
  'emoji, one over': [GRIN.repeat(TYPE_NAME_MAX + 1), false],
  'no character': ['', false],
};

const declaring = (name) => ({ typeSchemas: { entity: { [name]: { propertySchemas: { title: { type: 'string' } } } } } });
const renameFrom = (name) => ({ op: 'renameType', kind: 'entity', from: name, to: 'organisation' });

/** The earlier names the reader of a schema file finds in one statement that lists `names`; `null` when it takes none of them. */
const earlierNamesOf = (names) => {
  const iri = (value) => ({ kind: 'iri', value });
  const store = new Store();
  store.add({ subject: iri('https://ext.example.org/T'), predicate: iri('https://ext.example.org/earlier'), object: { kind: 'literal', value: JSON.stringify(names) } });
  return store.literals.earlierNames(store.all.first().object);
};

/** Each check, as "does it take this name". The first is the body a schema is saved with. */
const CHECKS = {
  'the body a schema is saved with': (name) => SpaceMetaBody.safeParse(declaring(name)).success,
  'the question whether a schema could declare it': (name) => isDeclarableTypeName(name),
  'the body of a conversion': (name) => ConvertRecordsZ.safeParse({ steps: [renameFrom(name)] }).success,
  'the check of a conversion against both schemas': (name) => conversionStepIssues([renameFrom(name)], declaring(name), declaring('organisation')).length === 0,
  'the earlier names read from RDF': (name) => earlierNamesOf([name]) !== null,
};

describe('a type name has one length rule', () => {
  for (const [check, takes] of Object.entries(CHECKS)) {
    for (const [what, [name, taken]] of Object.entries(NAMES)) {
      it(`${check}: ${what} is ${taken ? 'taken' : 'refused'}`, () => {
        assert.equal(takes(name), taken);
      });
    }
  }
});
