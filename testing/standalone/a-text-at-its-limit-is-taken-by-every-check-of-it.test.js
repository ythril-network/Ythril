/**
 * A text at its limit is taken by every check that knows the limit, and one character more is refused by each: an emoji is one character.
 *
 * ## What it prevents
 *
 * The body a text is saved with counts characters. A second check that counted an emoji as two would refuse what was saved:
 *
 * - a pattern is stored, and then every record of its type is refused, because the check of the record declines to run it;
 * - a pattern, a rule, a message or a property is stored and exported, and the import of that same file leaves it out;
 * - a condition is taken by the body of a conversion and refused by the check behind it;
 * - a source address arrives from a member, and the next import that meets its record ends in an error;
 * - a note is taken by the body of a sync and refused by the queue;
 * - a fact arrives from a member, and nobody here can save one of that length or change that one;
 * - a type is inferred from a data file, and the edges to it lose the end that names it.
 *
 * So each text has one row here: how it is saved, and every other check of it. A type name has a file of its own
 * (`a-type-name-has-one-length-rule-for-every-check.test.js`).
 *
 * Run: node --test testing/standalone/a-text-at-its-limit-is-taken-by-every-check-of-it.test.js (requires a prior server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  conversionStepIssues, ConvertRecordsZ, MAX_MESSAGE_LENGTH, MAX_PATTERN_LENGTH, MAX_RULE_LENGTH, TYPE_NAME_MAX,
} from '../../schema/dist/internal.js';
import { factTextError } from '../../server/dist/brain/record-checks.js';
import { recordViewOf } from '../../server/dist/brain/record-view.js';
import { trustedPlan } from '../../server/dist/brain/write-plan/trust.js';
import { shapeError } from '../../server/dist/brain/write-shape.js';
import { gatherClasses, inferFromData } from '../../server/dist/rdf/schema-from-data.js';
import { schemaFromRdf } from '../../server/dist/rdf/schema-from-rdf.js';
import { schemaGraph } from '../../server/dist/rdf/schema-owl-shacl.js';
import { sourceAddressRefusal } from '../../server/dist/rdf/source-address.js';
import { addressNames } from '../../server/dist/rdf/term-reverse.js';
import { SpaceMetaBody } from '../../server/dist/spaces/body-schemas.js';
import { validateEntity } from '../../server/dist/spaces/schema-validation.js';
import { MAX_NOTE_CHARS, queueChangeNote, SyncNoteBody } from '../../server/dist/sync/change-notes.js';
import { IncomingFactDoc } from '../../server/dist/sync/incoming-schemas.js';
import { MAX_FACT_LENGTH, MAX_SOURCE_ADDRESS_LENGTH } from '../../server/dist/util/request-bounds.js';
import { iri, lit, q } from './_rdf-import-spool-doors.mjs';

const GRIN = '\u{1F600}';
const BASE = 'https://ythril.example.org/ld/space-limits/';
const RDF = { enabled: true, base: BASE, vocab: `${BASE}vocab/`, baseEpoch: 0 };
const FINGERPRINT = 'ab12'.repeat(16);

/** A schema of one type `Person`, whose definition holds the text under test. */
const schemaOf = (person) => ({
  validationMode: 'strict',
  typeSchemas: { entity: { Person: { ...person, propertySchemas: { title: { type: 'string' }, ...person.propertySchemas } } } },
});
const saved = (person) => SpaceMetaBody.safeParse(schemaOf(person)).success;
/** `Person` after an export of its schema as RDF was read back into an empty space. */
const readBack = (person) => schemaFromRdf(schemaGraph({ ...schemaOf(person), rdf: RDF }, FINGERPRINT).quads, {
  from: ['declared', 'shacl'], mode: 'generate', names: addressNames({ rdf: RDF }),
}).typeSchemas.entity?.Person;
/** Did the check of a record run the pattern, whether it matched or not? */
const ran = (person, code) => !validateEntity(schemaOf(person), recordViewOf('entity', { name: 'x', type: 'Person', properties: { title: 'x', code: 'x' } }))
  .some(v => v.code === code);

const repeated = (char, count) => char.repeat(count);
/** An expression of `count` characters that compares the title with a long text. */
const expression = (char, count) => {
  const head = 'self.properties.title != "';
  return `${head}${char.repeat(count - head.length - 1)}"`;
};
const address = (char, count) => {
  const head = 'https://example.org/';
  return `${head}${char.repeat(count - head.length)}`;
};

const property = (pattern) => ({ propertySchemas: { code: { type: 'string', pattern } } });
const rule = (text) => ({ rules: { limits: { rule: text, message: 'a title' } } });
const message = (text) => ({ rules: { limits: { rule: 'self.properties.title != ""', message: text } } });
const keyed = (key) => ({ propertySchemas: { [key]: { type: 'string' } } });
const split = (when) => ({ op: 'splitType', kind: 'entity', from: 'Person', cases: [{ when, to: 'Titled' }], otherwise: 'Person' });
const AFTER_SPLIT = { typeSchemas: { entity: { Person: { propertySchemas: { title: { type: 'string' } } }, Titled: { propertySchemas: { title: { type: 'string' } } } } } };
/** An end of an edge, as a schema names a type whose name holds a colon: `entity:` before the name. */
const KIND = 'entity:';
const end = (char, count) => {
  const head = `${KIND}a:`;
  return `${head}${char.repeat(count - head.length)}`;
};
/** The ends of the edge that a data file shows between two subjects of one class, whose label is the type's name. */
async function inferredEnds(label) {
  const person = iri('https://vocab.example/Person');
  const knows = iri('https://vocab.example/knows');
  const [ann, bob] = ['ann', 'bob'].map(name => iri(`https://people.example/${name}`));
  const groups = [
    [q(person, iri('http://www.w3.org/2000/01/rdf-schema#label'), lit(label))],
    ...[[ann, bob], [bob, ann]].map(([one, other]) => [q(one, iri('http://www.w3.org/1999/02/22-rdf-syntax-ns#type'), person), q(one, knows, other)]),
  ].map(quads => ({ key: quads[0].subject.value, subject: quads[0].subject, quads }));
  const names = addressNames({ rdf: RDF });
  const source = { groups: async function* () { yield* groups; }, skip: new Set(), namesOf: () => names, blankNodes: 'refuse' };
  const classes = await gatherClasses(source, { predicates: 10, classes: 10 });
  const { built } = await inferFromData(source, classes, { typeSchemas: {}, names }, { minSupport: 1, minConfidence: 0, functional: false, maxPredicates: 10, maxPairs: 10 });
  assert.deepEqual(built.map(b => b.kind).sort(), ['edge', 'entity'], 'the file shows one type and one edge, whatever its ends are called');
  return built.find(b => b.kind === 'edge').def.endpoints;
}
const PUBLISHER = { id: 'net-limits', label: 'limits', type: 'pubsub', spaces: ['general'], members: [{ instanceId: 'below', direction: 'push' }] };

/** Each text: its limit, how one of a given length is written, and each check of it as "does it take this text". The first is how it is saved. */
const TEXTS = {
  'a property\'s pattern': {
    max: MAX_PATTERN_LENGTH, write: repeated, checks: {
      'the body a schema is saved with': (t) => saved(property(t)),
      'the check of a record': (t) => ran(property(t), 'pattern_not_evaluated'),
      'the import of its export': (t) => readBack(property(t))?.propertySchemas?.code?.pattern === t,
    },
  },
  'a type\'s naming pattern': {
    max: MAX_PATTERN_LENGTH, write: repeated, checks: {
      'the body a schema is saved with': (t) => saved({ namingPattern: t }),
      'the check of a record': (t) => ran({ namingPattern: t }, 'naming_pattern_not_evaluated'),
      'the import of its export': (t) => readBack({ namingPattern: t })?.namingPattern === t,
    },
  },
  'a rule\'s expression': {
    max: MAX_RULE_LENGTH, write: expression, checks: {
      'the body a schema is saved with': (t) => saved(rule(t)),
      'the import of its export': (t) => readBack(rule(t))?.rules?.limits?.rule === t,
    },
  },
  'a rule\'s message': {
    max: MAX_MESSAGE_LENGTH, write: repeated, checks: {
      'the body a schema is saved with': (t) => saved(message(t)),
      'the import of its export': (t) => readBack(message(t))?.rules?.limits?.message === t,
    },
  },
  // As long as a type name: the key bound of a type's properties.
  'a property\'s name': {
    max: TYPE_NAME_MAX, write: repeated, checks: {
      'the body a schema is saved with': (t) => saved(keyed(t)),
      'the import of its export': (t) => Object.hasOwn(readBack(keyed(t))?.propertySchemas ?? {}, t),
    },
  },
  'the condition of a conversion': {
    max: MAX_RULE_LENGTH, write: expression, checks: {
      'the body of a conversion': (t) => ConvertRecordsZ.safeParse({ steps: [split(t)] }).success,
      'the check against both schemas': (t) => conversionStepIssues([split(t)], schemaOf({}), AFTER_SPLIT).length === 0,
    },
  },
  'a source address': {
    max: MAX_SOURCE_ADDRESS_LENGTH, write: address, checks: {
      'a record from a member': (t) => IncomingFactDoc.shape.sourceAddresses.safeParse([t]).success,
      'the import that would keep it': (t) => sourceAddressRefusal(t, []) === null,
      'the plan of a write to its record': (t) => { try { trustedPlan('general', { sourceAddresses: [t] }); return true; } catch { return false; } },
    },
  },
  'a change note': {
    max: MAX_NOTE_CHARS, write: repeated, checks: {
      'the body of a sync': (t) => SyncNoteBody.safeParse({ note: t }).success,
      // Past its checks the queue asks for a database, which this file has none of: that error says that the note was taken.
      'the queue of a network': (t) => queueChangeNote(PUBLISHER, { note: t, author: 'limits' }).then(a => !('refusal' in a), () => true),
    },
  },
  'a fact': {
    max: MAX_FACT_LENGTH, write: repeated, checks: {
      'the doors that save one': (t) => factTextError(t) === null,
      'the door that changes one': (t) => shapeError('fact', { fact: t }) === null,
      'a record from a member': (t) => IncomingFactDoc.shape.fact.safeParse(t).success,
    },
  },
  // As long as a type name, with the kind before it.
  'an end of an edge': {
    max: TYPE_NAME_MAX, write: end, checks: {
      'the body a schema is saved with': (t) => SpaceMetaBody.safeParse({ typeSchemas: { edge: { knows: { endpoints: { from: [t] } } } } }).success,
      'the schema inferred from a data file': async (t) => (await inferredEnds(t.slice(KIND.length)))?.from?.includes(t) === true,
    },
  },
};

for (const [text, { max, write, checks }] of Object.entries(TEXTS)) {
  describe(`${text} has one limit`, () => {
    const lengths = {
      'letters, at the limit': [write('x', max), true],
      'letters, one over': [write('x', max + 1), false],
      'emoji, at the limit': [write(GRIN, max), true],
      'emoji, one over': [write(GRIN, max + 1), false],
    };
    for (const [check, takes] of Object.entries(checks)) {
      for (const [what, [value, taken]] of Object.entries(lengths)) {
        it(`${check}: ${what} is ${taken ? 'taken' : 'refused'}`, async () => {
          assert.equal(await takes(value), taken);
        });
      }
    }
  });
}
