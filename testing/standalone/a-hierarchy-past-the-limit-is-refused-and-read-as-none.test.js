/**
 * A hierarchy whose types inherit more than the limit in all is refused at a save, and kept but not read when it is there already (Q-1256).
 *
 * ## What it prevents
 *
 * What all types of a kind inherit together can be far larger than the schema that says it, and every check, the fold and each member of the network has to
 * hold it, so it has a limit. With the limit in the wrong place an honest ontology is refused, a member's schema loses for good what a later release could
 * read, or a space that is past the limit can no longer be repaired.
 *
 * ## What holds
 *
 * - The limit (`HIERARCHY_SIZE_MAX`) is on the size of the result, for each kind and for the edge labels. At the limit a save is accepted, one type
 *   more and it is refused with a code and rows that name the types, whatever the order of the keys.
 * - Class trees of the shape of published ontologies stay under a fifth of it.
 * - A schema from a member is kept as it was sent. What the space runs reads no hierarchy of that kind, says so, and reads everything else.
 * - Whether a sub-label's ends lie within its parent's is not judged while the entity types are too large to say.
 * - A space past the limit can be brought under it, and only what the save itself touches can refuse that.
 *
 * Run: node --test testing/standalone/a-hierarchy-past-the-limit-is-refused-and-read-as-none.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { chain, ontology, turned } from './_made-up-hierarchies.mjs';

const ON = Object.freeze({ before: true, after: true });
const ROWS = 1_000;
const REASON = 'hierarchy-too-large';

let schema, most;
before(async () => {
  schema = await import('../../schema/dist/internal.js');
  assert.ok(Number.isInteger(schema.HIERARCHY_SIZE_MAX), 'the package names no limit for the size of a hierarchy');
  // In a line the type at depth i inherits from i types, which name i - 1 parents: n types count (n - 1) squared. So many fit, and one more does not.
  most = Math.floor(Math.sqrt(schema.HIERARCHY_SIZE_MAX)) + 1;
});

const labelsOf = (map) => Object.fromEntries(Object.entries(map).map(([l, { subTypeOf }]) => [l, subTypeOf ? { subLabelOf: subTypeOf } : {}]));
const saved = (after, before) => schema.typeSchemasRefusal(after, { library: [], rdf: ON, reserved: new Set(), ...(before ? { before } : {}) });
const without = (map, ...names) => Object.fromEntries(Object.entries(map).filter(([t]) => !names.includes(t)));

describe('at a save', () => {
  it('types at the limit are accepted, one type more is refused: the code, at most 1,000 rows and their full number', () => {
    for (const order of [map => map, turned]) {
      assert.equal(saved({ entity: order(chain(most)) }), null, 'a hierarchy exactly under the limit was refused');
      const refusal = saved({ entity: order(chain(most + 1)) });
      assert.equal(refusal?.code, 'type_relation_refused', `${most + 1} types in one line were not refused`);
      assert.equal(refusal.causes.total, most, 'every type that names a parent is counted');
      assert.equal(refusal.causes.relations.length, ROWS);
      assert.equal(new Set(refusal.causes.relations.map(c => c.type)).size, ROWS, 'one row for each type');
      for (const c of refusal.causes.relations) assert.deepEqual(c, { kind: 'entity', type: c.type, field: 'subTypeOf', reason: REASON });
    }
  });

  it('the refusal says what was counted, the limit and how to come under it, in one sentence for all types', () => {
    const { message, failed } = saved({ entity: chain(most + 1) });
    assert.match(message, new RegExp(schema.HIERARCHY_SIZE_MAX.toLocaleString('en-US')), 'the limit is not in the sentence');
    assert.match(message, /entity types/);
    assert.match(message, /split the types over two spaces/);
    assert.ok(message.length < 600, `the sentence has ${message.length} characters`);
    assert.ok(failed.length <= ROWS, `${failed.length} failed parts are named`);
  });

  it('edge labels have the same limit under their own code', () => {
    assert.equal(saved({ edge: labelsOf(chain(most)) }), null);
    const refusal = saved({ edge: labelsOf(chain(most + 1)) });
    assert.equal(refusal?.code, 'label_declaration_refused');
    assert.deepEqual([refusal.causes.total, refusal.causes.labels.length], [most, ROWS]);
    for (const c of refusal.causes.labels) assert.deepEqual(c, { label: c.label, field: 'subLabelOf', reason: REASON });
    assert.match(refusal.message, /edge labels/);
  });

  it('types and labels past the limit together name 1,000 rows and count all of them', () => {
    const refusal = saved({ entity: chain(most + 1), edge: labelsOf(chain(most + 1)) });
    assert.equal(refusal?.code, 'label_declaration_refused');
    assert.equal(refusal.causes.total, 2 * most);
    assert.equal(refusal.causes.labels.length + (refusal.causes.relations?.length ?? 0), ROWS);
  });

  it('the types above the ends of a sub-label count to the size of the labels', () => {
    // Each sub-label has twenty ends deep in a line of a thousand types: the labels hang on one parent, and only their ends make the size.
    const entity = chain(1_000), ends = Array.from({ length: 20 }, (_, i) => `t${999 - i}`);
    const labels = (n) => ({ all: { endpoints: { to: ['t0'] } }, ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`l${i}`, { subLabelOf: ['all'], endpoints: { to: ends } }])) });
    const each = 20 * 1_000, fit = Math.floor(schema.HIERARCHY_SIZE_MAX / each);
    assert.equal(saved({ entity, edge: labels(Math.floor(fit / 2)) }), null);
    const refusal = saved({ entity, edge: labels(fit * 2) });
    assert.equal(refusal?.code, 'label_declaration_refused');
    assert.deepEqual([...new Set(refusal.causes.labels.map(c => c.reason))], [REASON]);
  });

  for (const [name, shape] of [
    ['1,016 classes in 6 levels, 22 properties each', { n: 1_016, depth: 6, parents: 1.25, props: 22 }],
    ['2,395 classes in 12 levels, 4 properties each', { n: 2_395, depth: 12, parents: 1.05, props: 4 }],
    ['38,092 classes in 17 levels', { n: 38_092, depth: 17, parents: 1.05 }],
  ]) {
    it(`a class tree as a published ontology has one is accepted and under a fifth of the limit: ${name}`, () => {
      const entity = ontology(shape);
      assert.equal(saved({ entity }), null);
      const size = schema.typeClosure({ entity }, true).sizeOf('entity');
      assert.ok(size > shape.n && size < schema.HIERARCHY_SIZE_MAX / 5, `its size is ${size}`);
    });
  }
});

describe('in a schema that is there', () => {
  /** Entity types past the limit, fact types that are not, and a sub-label whose end only the entity types can place. */
  const merged = () => ({
    entity: { ...chain(most + 1), Apart: { disjointWith: ['Other'] }, Other: {} },
    fact: { Seen: { propertySchemas: { by: { type: 'string', required: true } } }, Heard: { subTypeOf: ['Seen'] } },
    edge: { all: { endpoints: { to: ['t0'] } }, some: { subLabelOf: ['all'], endpoints: { to: ['t5'] } } },
  });

  it('a layer from a member keeps every field it was sent with', () => {
    for (const turn of [types => types, types => Object.fromEntries(Object.entries(types).map(([kind, map]) => [kind, turned(map)]))]) {
      const typeSchemas = turn(merged());
      const { meta, dropped } = schema.withoutContradictoryDeclarations({ typeSchemas }, new Set());
      assert.deepEqual(dropped, [], 'the limit belongs to this release and not to the schema: nothing goes');
      assert.deepEqual(meta, { typeSchemas });
    }
  });

  it('the space reads no hierarchy of the kind that is too large, says so, and reads the others', () => {
    const types = merged(), closure = schema.typeClosure(types, true);
    assert.deepEqual([...closure.tooLarge], ['entity']);
    assert.deepEqual([closure.ancestorsOf('entity', 't9'), closure.subtypesOf('entity', 't0'), closure.readingOf('entity', 't0')], [[], [], ['t0']]);
    assert.equal(closure.disjoint('entity', 'Apart', 'Other'), true, 'a disjointness between two types needs no hierarchy');
    assert.deepEqual(closure.ancestorsOf('fact', 'Heard'), ['Seen']);
    assert.ok(closure.ignored.includes('entity:t9.subTypeOf') && !closure.ignored.includes('entity:Apart.disjointWith'), 'what is not read is named');
    const folded = schema.effectiveTypeSchemas(types, true);
    assert.equal(folded.entity.t9, types.entity.t9, 'a type of that kind is held to its own definition');
    assert.equal(folded.fact.Heard.propertySchemas.by.required, true);
    assert.deepEqual([...schema.typeClosure({ entity: chain(most) }, true).tooLarge], []);
  });

  it('a sub-label whose end lies below its parent\'s is neither refused nor ignored while the types cannot say so', () => {
    const { entity, edge } = merged(), up = schema.entityAncestorsIn({ entity }, true);
    assert.deepEqual(schema.labelDeclarationIssues(edge, new Set(), up), []);
    const readings = schema.labelReadings(edge, new Set(), up);
    assert.deepEqual([readings.superOf('some'), [...readings.ignored]], [['all'], []]);
    // Once the types can be read the question is asked again, and an end outside the parent's is found.
    const under = schema.entityAncestorsIn({ entity: chain(10) }, true);
    assert.deepEqual(schema.labelDeclarationIssues(edge, new Set(), under), []);
    assert.deepEqual(schema.labelDeclarationIssues({ ...edge, some: { subLabelOf: ['all'], endpoints: { to: ['Other'] } } }, new Set(), under).map(i => i.reason), ['endpoints-outside-parent']);
  });

  it('labels past the limit read as themselves, and say so', () => {
    const readings = schema.labelReadings(labelsOf(chain(most + 1)), new Set(), () => []);
    assert.equal(readings.tooLarge, true);
    assert.deepEqual([readings.superOf('t9'), readings.readingOf('t0')], [[], ['t0']]);
    assert.equal(schema.labelReadings(labelsOf(chain(9)), new Set(), () => []).tooLarge, false);
  });
});

describe('a space that holds a contradiction', () => {
  /** `Hub` joins two lines and contradicts itself besides, so it loses its parents; what the lines say of `q` is then compared at each of the `n` types below. */
  const joined = (n) => {
    const line = (mark, first) => Object.fromEntries(Object.entries(chain(120, i => ({ propertySchemas: { q: i === 0 ? first : { type: 'string', maximum: 1_000 - i } } })))
      .map(([t, s]) => [`${mark}${t}`, { ...s, ...(s.subTypeOf ? { subTypeOf: s.subTypeOf.map(x => `${mark}${x}`) } : {}) }]));
    const says = (type) => ({ propertySchemas: { z: { type } } }), ends = ['at119', 'bt119'];
    return { ...line('a', { maximum: 1_000 }), ...line('b', { type: 'string', maximum: 1_000 }), Number: says('number'), Text: says('string'), Hub: { subTypeOf: [...ends, 'Number', 'Text'] },
      ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`leaf${i}`, { subTypeOf: ['Hub', ...ends] }])) };
  };

  it('is refused the save after which nothing of its hierarchy could be read, and no save before it', () => {
    const counts = (n) => schema.typeClosure({ entity: joined(n) }, true).sizeOf('entity');
    const fit = 1 + Math.floor((schema.HIERARCHY_SIZE_MAX - counts(1)) / (counts(2) - counts(1)));
    const [less, full, past] = [fit - 1, fit, fit + 1].map(n => ({ entity: joined(n) }));
    assert.deepEqual([less, full, past].map(types => [...schema.typeClosure(types, true).tooLarge]), [[], [], ['entity']], 'fixture: the limit does not lie between the two');
    assert.equal(saved(full, less), null, 'the contradiction the space held before refuses a save that fits');
    const refusal = saved(past, full);
    assert.equal(refusal?.code, 'type_relation_refused');
    assert.deepEqual([...new Set(refusal.causes.relations.map(c => c.reason))], [REASON]);
    assert.equal(refusal.causes.total, 2 * 119 + 1 + fit + 1, 'every type that names a parent is counted');
    // Past it already, by what a network sent: it can be changed as any space past the limit.
    assert.equal(saved({ entity: { ...past.entity, Text: { ...past.entity.Text, description: 'words' } } }, past), null);
  });
});

describe('a space that is past the limit', () => {
  /** A contradiction that nobody could see while the types were too many: `Low` says otherwise what `High` says. */
  const hidden = { High: { propertySchemas: { p: { type: 'number' } } }, Low: { subTypeOf: ['High'], propertySchemas: { p: { type: 'string' } } } };
  const held = () => ({ entity: { ...chain(most + 1), ...hidden } });
  /** The same without the ten types at the end of the line: under the limit, with room for a type or two. */
  const shortened = ({ entity }) => without(entity, ...Array.from({ length: 10 }, (_, i) => `t${most - i}`));

  it('can be changed while it stays there', () => {
    const before = held();
    assert.equal(saved({ entity: { ...before.entity, t3: { ...before.entity.t3, description: 'words' } } }, before), null);
    assert.equal(saved({ entity: without(before.entity, 'Low') }, before), null);
  });

  it('can be brought under the limit, also when that uncovers a contradiction it held', () => {
    const before = held();
    assert.equal(saved({ entity: shortened(before) }, before), null, 'a contradiction the space held before refuses its repair');
  });

  it('can be made smaller by a type that loses its parent and keeps an equivalent', () => {
    // The rows of a type past the limit stand at its parents, and at its equivalents once it has no parent.
    const linked = (parent, equivalent) => ({ ...Object.fromEntries(Object.entries(chain(most + 40)).map(([t, { subTypeOf }]) => [t, subTypeOf ? { [parent]: subTypeOf } : {}])),
      Twin: {}, Both: { [parent]: ['t5'], [equivalent]: ['Twin'] } });
    for (const [kind, parent, equivalent] of [['entity', 'subTypeOf', 'equivalentTo'], ['edge', 'subLabelOf', 'equivalentLabel']]) {
      const before = linked(parent, equivalent);
      assert.equal(saved({ [kind]: { ...before, Both: { [equivalent]: ['Twin'] } } }, { [kind]: before }), null, kind);
    }
  });

  it('can be brought under the limit, also when its labels pass theirs once the types above their ends can be read', () => {
    const under = chain(most - 5), ends = Array.from({ length: 4 }, (_, i) => `t${most - 6 - i}`);
    const edge = { all: { endpoints: { to: ['t0'] } }, ...Object.fromEntries(Array.from({ length: 700 }, (_, i) => [`l${i}`, { subLabelOf: ['all'], endpoints: { to: ends } }])) };
    const before = { entity: chain(most + 1), edge }, reasons = (after, from) => saved(after, from)?.causes?.labels?.map(c => [c.label, c.reason]);
    assert.equal(reasons({ entity: under, edge }, { entity: under })?.length, 700, 'fixture: these labels are not past their limit');
    assert.equal(saved({ entity: under, edge }, before), null, 'the labels nobody touched refuse the repair of the types');
    // A label the save changes answers for itself.
    assert.deepEqual(reasons({ entity: under, edge: { ...edge, l3: { ...edge.l3, description: 'words' } } }, before), [['l3', REASON]]);
  });

  it('is refused a contradiction of the save\'s own on the way', () => {
    const before = held(), after = { ...shortened(before), Mine: { subTypeOf: ['High'], propertySchemas: { p: { type: 'boolean' } } } };
    assert.deepEqual(saved({ entity: after }, before)?.causes?.relations, [{ kind: 'entity', type: 'Mine', field: 'propertySchemas.p', reason: 'redefined-type', other: 'High' }]);
    // A type the save changes answers for itself, also where it contradicted before.
    const changed = { ...shortened(before), Low: { ...hidden.Low, description: 'words' } };
    assert.deepEqual(saved({ entity: changed }, before)?.causes?.relations.map(c => c.type), ['Low']);
  });

  it('a contradiction between two parents belongs to a save that changes either of them', () => {
    const says = (type) => ({ propertySchemas: { p: { type } } });
    const before = { entity: { ...chain(most + 1), First: says('number'), Second: says('string'), Low: { subTypeOf: ['First', 'Second'] } } };
    assert.equal(saved({ entity: shortened(before) }, before), null, 'nobody changed one of the three');
    for (const parent of ['First', 'Second']) {
      const after = { ...shortened(before), [parent]: { ...before.entity[parent], description: 'words' } };
      assert.deepEqual(saved({ entity: after }, before)?.causes?.relations.map(({ type, field }) => [type, field]), [['Low', 'propertySchemas.p']], `${parent} was changed`);
    }
  });
});
