/**
 * A schema inferred from an RDF data file chooses the name of a predicate once, however many types state it.
 *
 * The name comes from the predicate's labels alone, so it is the same for every type. Read again for each type, a file with many labels on one
 * predicate and many types costs their product, and the server answers nobody else meanwhile. The work is counted, never timed: each label that is
 * read from the predicate's list adds one.
 *
 * What stays per type is the free spelling: a type that already has the name gets a numbered one.
 *
 * Run: node --test testing/standalone/a-name-is-chosen-once-for-a-predicate-however-many-types-state-it.test.js (server build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { namesAt } from './_rdf-import-spool-doors.mjs';

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const VOCAB = 'https://vocab.example/';
const iri = (value) => ({ kind: 'iri', value });
const text = (value) => ({ kind: 'literal', value });
/** A text no property may have as its name: a name is at most 200 characters. */
const TOO_LONG = 'a'.repeat(201);
const OPTIONS = { minSupport: 1, minConfidence: 0, functional: false, maxPredicates: 1000, maxPairs: 100_000 };

/** One subject as the import hands it over: its address and its statements (`[predicate, object]`). */
const group = (subject, statements) => ({ key: subject, subject: iri(subject), quads: statements.map(([p, object]) => ({ subject: iri(subject), predicate: iri(p), object })) });
/** A subject of the class `type` that states each of `predicates` with a text. */
const thing = (n, type, predicates) => group(`https://people.example/s${n}`, [[RDF_TYPE, iri(VOCAB + type)], ...predicates.map(p => [VOCAB + p, text('v')])]);
/** The labels of an address, which the file describes by them alone. */
const labelled = (name, labels) => group(VOCAB + name, labels.map(l => [RDFS_LABEL, text(l)]));

/** `list`, with every element read from it counted, by whatever way it is walked. */
function counting(list, onRead) {
  return new Proxy(list, { get(target, key, receiver) { if (typeof key === 'string' && /^\d+$/.test(key)) onRead(); return Reflect.get(target, key, receiver); } });
}

describe('a predicate\'s name is chosen once, however many types state it', () => {
  let infer, names;
  before(async () => {
    infer = await import('../../server/dist/rdf/schema-from-data.js');
    names = await namesAt('https://data.example.org/ld/names/');
  });

  /** The inference over `groups`: its answer, and how many labels of `of` it read. */
  async function run(groups, of) {
    const source = { groups: async function* () { yield* groups; }, skip: new Set(), namesOf: () => names, blankNodes: 'refuse' };
    const classes = await infer.gatherClasses(source, { predicates: 1000, classes: 1000 });
    assert.equal(classes.kind, 'classes', JSON.stringify(classes).slice(0, 200));
    let read = 0;
    const held = classes.labelGroups.get(VOCAB + of);
    if (held !== undefined) held.labels = counting(held.labels, () => { read += 1; });
    const out = await infer.inferFromData(source, classes, { typeSchemas: {}, names }, OPTIONS);
    const keys = Object.fromEntries(out.inferred.properties.map(p => [`${p.type}.${p.iri.slice(VOCAB.length)}`, p.prop]));
    return { read, keys, out };
  }

  it('1,000 labels on one predicate that 200 types state are read a few times, not once for each type', async () => {
    const LABELS = 1000;
    const TYPES = 200;
    const labels = Array.from({ length: LABELS }, (_, n) => `weight${String(LABELS - n).padStart(5, '0')}`);
    const { read, keys } = await run([labelled('w', labels), ...Array.from({ length: TYPES }, (_, n) => thing(n, `Class${n}`, ['w']))], 'w');
    assert.equal(Object.keys(keys).length, TYPES, 'fixture: every type has the property');
    assert.deepEqual([...new Set(Object.values(keys))], ['weight00001'], 'the smallest label is the name, on every type');
    assert.ok(read >= LABELS, 'fixture: the labels were read through the counted list');
    assert.ok(read <= 4 * LABELS, `${read} labels read for ${LABELS} labels and ${TYPES} types; once for each type is ${LABELS * TYPES}`);
  });

  it('two predicates with one label: the type that states both numbers the second, the type that states one does not', async () => {
    const { keys } = await run([labelled('p', ['weight']), labelled('q', ['weight']), thing(1, 'Both', ['p', 'q']), thing(2, 'Only', ['q'])], 'q');
    assert.deepEqual(keys, { 'Both.p': 'weight', 'Both.q': 'weight_2', 'Only.q': 'weight' });
  });

  it('1,000 labels of which none is a valid name, on an address without a last part: the missing name is found once, not once for each type', async () => {
    const LABELS = 1000;
    const TYPES = 200;
    const labels = Array.from({ length: LABELS }, (_, n) => `${TOO_LONG}${n}`);
    const { read, keys, out } = await run([labelled('w/', labels), ...Array.from({ length: TYPES }, (_, n) => thing(n, `Class${n}`, ['w/']))], 'w/');
    assert.deepEqual(keys, {});
    assert.equal(out.inferred.notInferred.filter(n => n.why === 'no-name').length, TYPES, 'every type says that the predicate has no name');
    assert.ok(read >= LABELS, 'fixture: the labels were read through the counted list');
    assert.ok(read <= 4 * LABELS, `${read} labels read for ${LABELS} labels and ${TYPES} types; once for each type is ${LABELS * TYPES}`);
  });

  for (const [what, labels, expected] of [
    ['only the last label is a valid name', ['', TOO_LONG, 'good'], 'good'],
    ['no label is a valid name', ['', TOO_LONG], 'height'],
    ['there is no label', [], 'height'],
  ]) {
    it(`${what}: the name is ${expected}`, async () => {
      const described = labels.length > 0 ? [labelled('height', labels)] : [];
      const { keys } = await run([...described, thing(1, 'Chair', ['height']), thing(2, 'Table', ['height'])], 'height');
      assert.deepEqual(keys, { 'Chair.height': expected, 'Table.height': expected });
    });
  }
});
