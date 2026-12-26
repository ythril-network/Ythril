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
 * - A space past the limit can be brought under it. No contradiction that only the hierarchy shows refuses that save, since nobody can say whether it was
 *   there: it is left out and named. A cycle the save adds refuses it, and from the next save on a new contradiction is refused as ever.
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
const unread = (types) => [...schema.typeClosure(types, true).tooLarge];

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

  /** How many leaves the hierarchy can still be read with. */
  const mostLeaves = () => {
    const counts = (n) => schema.typeClosure({ entity: joined(n) }, true).sizeOf('entity');
    return 1 + Math.floor((schema.HIERARCHY_SIZE_MAX - counts(1)) / (counts(2) - counts(1)));
  };

  it('is refused the save after which nothing of its hierarchy could be read, and no save before it', () => {
    const fit = mostLeaves(), [less, full, past] = [fit - 1, fit, fit + 1].map(n => ({ entity: joined(n) }));
    assert.deepEqual([less, full, past].map(unread), [[], [], ['entity']], 'fixture: the limit does not lie between the two');
    assert.equal(saved(full, less), null, 'the contradiction the space held before refuses a save that fits');
    const refusal = saved(past, full);
    assert.equal(refusal?.code, 'type_relation_refused');
    assert.deepEqual([...new Set(refusal.causes.relations.map(c => c.reason))], [REASON]);
    assert.equal(refusal.causes.total, 2 * 119 + 1 + fit + 1, 'every type that names a parent is counted');
    // Past it already, by what a network sent: it can be changed as any space past the limit.
    assert.equal(saved({ entity: { ...past.entity, Text: { ...past.entity.Text, description: 'words' } } }, past), null);
  });

  it('is not refused the repair of the contradiction where nothing was read before it, also when what is left is still too much', () => {
    const past = { entity: joined(mostLeaves() + 10) }, mended = { entity: { ...past.entity, Hub: {} } };
    assert.deepEqual([past, mended].map(unread), [['entity'], ['entity']], 'fixture: one of the two can be read');
    assert.equal(saved(mended)?.causes?.relations?.[0]?.reason, REASON, 'fixture: what is left is not past the limit as it is written');
    assert.equal(saved(mended, past), null, 'the space read nothing before and the repair is refused for it');
    // A type the save adds to what is too much answers for itself, and for no other.
    const more = { entity: { ...mended.entity, one: { subTypeOf: ['at119', 'bt119'] } } };
    assert.deepEqual(saved(more, past)?.causes?.relations, [{ kind: 'entity', type: 'one', field: 'subTypeOf', reason: REASON }]);
  });

  it('is refused each type the save adds while what is left without the contradiction stays too much', () => {
    const past = { entity: joined(mostLeaves() + 1) }, added = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`new${i}`, { subTypeOf: ['at119'] }]));
    const stated = { entity: { ...past.entity, ...Object.fromEntries(Object.entries(chain(most + 1)).map(([t, { subTypeOf }]) => [`z${t}`, subTypeOf ? { subTypeOf: subTypeOf.map(p => `z${p}`) } : {}])) } };
    assert.deepEqual([past, stated].map(unread), [['entity'], ['entity']], 'fixture: one of the two can be read');
    // The space read nothing before: for what is left without the contradiction, or for what is written.
    for (const before of [past, stated]) {
      const after = { entity: { ...past.entity, ...added(3) } };
      assert.deepEqual(saved(after, before)?.causes?.relations.map(c => [c.type, c.reason]), [['new0', REASON], ['new1', REASON], ['new2', REASON]]);
      assert.equal(saved(past, before), null, 'a type that stood answers for what is too much');
    }
  });

  it('is brought under the limit although that uncovers more rules than may apply to a type nobody touched', () => {
    const rules = (n) => ({ rules: Object.fromEntries(Array.from({ length: n }, (_, i) => [`r${i}`, { rule: 'true', message: 'm' }])) });
    const ruled = { Ruled: rules(schema.MAX_APPLICABLE_RULES), Under: { subTypeOf: ['Ruled'], ...rules(1) } }, fit = mostLeaves();
    const past = { entity: { ...joined(fit + 1), ...ruled } }, less = { entity: { ...joined(fit - 1), ...ruled } };
    assert.deepEqual([past, less].map(unread), [['entity'], []], 'fixture: the limit does not lie between the two');
    assert.equal(saved(less, past), null, 'the rules of a type nobody touched refuse the repair');
    // Once the space reads them, a rule too much is refused, also at a type below that nobody touched.
    const fewer = { entity: { ...less.entity, Ruled: rules(schema.MAX_APPLICABLE_RULES - 1) } };
    assert.equal(saved(fewer, less), null, 'fixture: the rules are too many without the change');
    assert.deepEqual(saved(less, fewer)?.failed, ['entity:Under — rules'], 'a parent got the rule that is too much, and it is accepted');
    assert.deepEqual(saved({ entity: { ...less.entity, Mine: { subTypeOf: ['Under'] } } }, less)?.failed, ['entity:Mine — rules'], 'a type the save adds');
  });

  it('is brought under the limit although types nobody touched then tell what the contradiction told before', () => {
    // At `Hub` the two lines disagree in `w`, so the leaves below it have nothing to tell. Without its parents they have, and none of them was changed.
    const parted = (n) => {
      const map = joined(n), says = (type, w) => ({ propertySchemas: { ...map[type].propertySchemas, w: { type: w } } });
      return { ...map, at0: says('at0', 'number'), bt0: says('bt0', 'string') };
    };
    const past = { entity: parted(400) }, mended = { entity: { ...parted(3), Hub: {} } };
    assert.deepEqual([past, mended].map(unread), [['entity'], []], 'fixture: the limit does not lie between the two');
    assert.ok(saved(mended)?.causes?.relations?.some(c => c.type === 'leaf0'), 'fixture: the leaves tell nothing');
    assert.equal(saved(mended, past), null);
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
    // A type that stood alone and gets a parent makes it larger, and no other answers for it.
    const joining = { entity: { ...before.entity, High: { ...before.entity.High, subTypeOf: ['t5'] } } };
    assert.deepEqual(saved(joining, before)?.causes?.relations, [{ kind: 'entity', type: 'High', field: 'subTypeOf', reason: REASON }]);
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
    const described = { ...edge, all: { ...edge.all, description: 'words' }, l3: { ...edge.l3, description: 'words' } };
    assert.equal(saved({ entity: under, edge: described }, before), null, 'a change that makes the labels no larger refuses the repair');
    // A label the save adds answers for itself.
    assert.deepEqual(reasons({ entity: under, edge: { ...edge, mine: edge.l3 } }, before), [['mine', REASON]]);
    // With the ends the label above had they would fit: the save that narrows them brings the labels past the limit, though it changes none of those below.
    const wide = { ...edge, all: { endpoints: { to: ends } } };
    assert.equal(saved({ entity: under, edge: wide }, { entity: under }), null, 'fixture: the labels are past their limit without the change');
    assert.equal(reasons({ entity: under, edge }, { ...before, edge: wide })?.length, 700, 'the labels are past their limit by the save, and it is accepted');
  });

  it('is not refused for its labels when these pass their limit by what now lies above their ends, and says so', () => {
    const ends = ['E0', 'E1', 'E2', 'E3'], hung = (parent) => Object.fromEntries(ends.map(e => [e, parent ? { subTypeOf: [parent] } : {}]));
    const edge = { all: { endpoints: { to: ['t0'] } }, ...Object.fromEntries(Array.from({ length: 700 }, (_, i) => [`l${i}`, { subLabelOf: ['all'], endpoints: { to: ['t0', ...ends] } }])) };
    const after = { entity: { ...chain(1_800), ...hung('t1799') }, edge }, before = (parent) => ({ entity: { ...chain(most + 1), ...hung(parent) }, edge });
    // Whether the ends lay there before or the save hung them there: the types could not be read, so nobody can say it.
    for (const parent of ['t1799', undefined]) assert.equal(saved(after, before(parent)), null);
    assert.equal(schema.labelReadings(edge, new Set(), schema.entityAncestorsIn(after, true)).tooLarge, true);
  });

  it('is refused a save after which its labels, which it could read, are past their limit', () => {
    // 50 labels that one more holds equivalent are one group; told apart, each label below inherits from all of them one by one.
    const names = (mark, n) => Array.from({ length: n }, (_, i) => `${mark}${i}`), each = (labels, def) => Object.fromEntries(labels.map(l => [l, def]));
    const above = names('x', 50), middle = names('c', 50);
    const apart = { ...each(above, {}), ...each(middle, { subLabelOf: above }), ...each(names('d', 1_200), { subLabelOf: middle }) }, joinedUp = { ...apart, Same: { equivalentLabel: above } };
    assert.equal(saved({ edge: joinedUp }), null, 'fixture: the labels are past their limit while they are one group');
    const reasons = (after, from) => [...new Set(saved(after, from)?.causes?.labels?.map(c => c.reason))];
    for (const types of [chain(most + 1), chain(most - 5)]) {
      assert.deepEqual(reasons({ entity: types, edge: apart }, { entity: chain(most + 1), edge: joinedUp }), [REASON], 'the labels are read no longer, and nobody says it');
    }
  });

  /** `types` beside a line past the limit, and beside one that leaves room for a few types. */
  const past = (types) => ({ entity: { ...chain(most + 1), ...types } }), under = (types) => ({ entity: { ...chain(most - 10), ...types } });
  const clash = (kind, type, other) => [{ kind, type, field: 'propertySchemas.p', reason: 'redefined-type', other }];

  it('is brought under the limit whatever the save does to the lines of a contradiction, and names what it leaves out', () => {
    // `Low` lies below `High` over two types. Nobody could see that before, and a type moved or renamed between them leaves the contradiction at another place.
    const { High, Low } = hidden, below = (...parents) => ({ ...Low, subTypeOf: parents });
    const line = { High, Mid: { subTypeOf: ['High'] }, Other: { subTypeOf: ['High'] }, K: { subTypeOf: ['Mid'] }, Low: below('K') };
    const saves = {
      'nothing': line,
      'a type between them moved': { ...line, K: { subTypeOf: ['Other'] } },
      'a type between them renamed': { ...without(line, 'Mid'), Mid2: { subTypeOf: ['High'] }, K: { subTypeOf: ['Mid2'] } },
      'a type put between them': { ...line, New: { subTypeOf: ['K'] }, Low: below('New') },
      'a type between them made equivalent': { ...line, Mid: { equivalentTo: ['High'] } },
      'a type between them taken out': { ...without(line, 'K'), Low: below('Mid') },
      'the two described': { ...line, High: { ...High, description: 'words' }, Low: { ...below('K'), description: 'words' } },
    };
    for (const [what, types] of Object.entries(saves)) {
      assert.equal(saved(under(types), past(line)), null, what);
      assert.ok(schema.typeClosure(under(types), true).ignored.includes('entity:Low.subTypeOf'), `${what}: the relation that is left out is not named`);
    }
    // The same for a contradiction the save makes itself: which of the two it is, nobody can say.
    const apart = { A: { disjointWith: ['B'] }, B: {}, M: {}, C: { subTypeOf: ['A', 'M'] } }, joined = under({ ...apart, M: { subTypeOf: ['B'] } });
    assert.equal(saved(joined, past(apart)), null);
    assert.ok(schema.typeClosure(joined, true).ignored.includes('entity:A.disjointWith'));
  });

  it('is refused a new contradiction from the next save on, and nothing for the one it holds', () => {
    const before = { entity: shortened(held()) };
    assert.equal(saved(before, held()), null, 'fixture: the save that brings it under the limit');
    assert.equal(saved({ entity: { ...before.entity, t3: { ...before.entity.t3, description: 'words' } } }, before), null, 'an unrelated change');
    const more = { entity: { ...before.entity, Mine: { subTypeOf: ['High'], propertySchemas: { p: { type: 'boolean' } } } } };
    assert.deepEqual(saved(more, before)?.causes?.relations, clash('entity', 'Mine', 'High'));
  });

  it('is refused a cycle the save adds, and none that stood', () => {
    const two = { A: { subTypeOf: ['B'] }, B: { subTypeOf: ['A'] } }, three = { A: { subTypeOf: ['B'] }, B: { subTypeOf: ['A', 'C'] }, C: { subTypeOf: ['B'] } };
    for (const [kind, map, reason] of [['entity', types => types, 'cycle'], ['edge', labelsOf, 'sub-label-cycle']]) {
      const at = (n) => (types) => ({ [kind]: map({ ...chain(n), ...types }) }), before = at(most + 1);
      // Brought under the limit by the save, and left past it.
      for (const after of [at(most - 10), before]) {
        const found = (now, then) => {
          const { relations = [], labels = [] } = saved(after(now), before(then))?.causes ?? {};
          return [...relations, ...labels].filter(c => c.reason === reason).map(c => c.type ?? c.label);
        };
        assert.deepEqual(found(two, { A: {}, B: {} }), ['A', 'B'], `${kind}: a cycle the save adds`);
        assert.equal(saved(after(three), before(three)), null, `${kind}: a cycle that stood`);
        assert.equal(saved(after(without({ ...three, B: { subTypeOf: ['C'] } }, 'A')), before(three)), null, `${kind}: a type leaves the cycle`);
        assert.deepEqual(found({ ...three, C: { subTypeOf: ['B', 'D'] }, D: { subTypeOf: ['A'] } }, { ...three, D: {} }), ['D'], `${kind}: a type joins the cycle`);
      }
    }
    // Two types that were one become two that lie below each other.
    assert.deepEqual(saved(under(two), past({ A: { equivalentTo: ['B'] }, B: {} }))?.causes?.relations.map(c => [c.type, c.reason]), [['A', 'cycle'], ['B', 'cycle']]);
  });

  it('is brought under the limit although the ends of a sub-label then lie outside its parent\'s', () => {
    const edge = { all: { endpoints: { to: ['t0'] } }, some: { subLabelOf: ['all'], endpoints: { to: ['t1500'] } } }, whole = chain(most + 1), cut = { ...whole, t1000: {} };
    assert.deepEqual([{ entity: whole }, { entity: cut }].map(unread), [['entity'], []], 'fixture: the limit does not lie between the two');
    assert.equal(saved({ entity: cut, edge }, { entity: whole, edge }), null);
    assert.ok(schema.labelReadings(edge, new Set(), schema.entityAncestorsIn({ entity: cut }, true)).ignored.includes('edge:some.subLabelOf'), 'the relation that is left out is not named');
    // A space that reads its types refuses it.
    const few = chain(20), ends = (to) => ({ ...edge, some: { subLabelOf: ['all'], endpoints: { to: [to] } } });
    assert.deepEqual(saved({ entity: few, edge: ends('Else') }, { entity: few, edge: ends('t5') })?.causes?.labels?.map(c => [c.label, c.reason]), [['some', 'endpoints-outside-parent']]);
  });

  it('is refused a sub-label that lists no types where its parent lists some, since that is known whatever the size is', () => {
    const all = { all: { endpoints: { to: ['t0'] } } }, open = { ...all, some: { subLabelOf: ['all'] } }, outside = [['some', 'endpoints-outside-parent']];
    const reasons = (after, from) => saved(after, from)?.causes?.labels?.map(c => [c.label, c.reason]), whole = chain(most + 1), few = chain(20);
    for (const [what, entity] of [['left past the limit', whole], ['brought under it', few]]) {
      assert.deepEqual(reasons({ entity, edge: open }, { entity: whole, edge: all }), outside, `the types ${what}`);
      // One of the parent's own, and one far below it, of which the types that are left know nothing.
      for (const listed of ['t0', 't1500']) {
        assert.deepEqual(reasons({ entity, edge: open }, { entity: whole, edge: { ...all, some: { subLabelOf: ['all'], endpoints: { to: [listed] } } } }), outside, `the types ${what}, a sub-label that listed ${listed}`);
      }
      assert.equal(saved({ entity, edge: open }, { entity: whole, edge: open }), null, `the types ${what}, a sub-label that stood`);
    }
    const line = (n) => labelsOf(chain(n));
    assert.deepEqual(reasons({ edge: { ...line(most - 10), ...open } }, { edge: { ...line(most + 1), ...all } }), outside, 'the labels brought under their limit');
  });

  it('can be brought under the limit by fewer properties', () => {
    const says = (type) => ({ propertySchemas: { p: { type } } }), many = (n) => ({ propertySchemas: Object.fromEntries(Array.from({ length: n }, (_, i) => [`q${i}`, { type: 'string' }])) });
    const line = chain(2_000), types = { First: says('number'), Second: says('string'), Low: { subTypeOf: ['First', 'Second'] } };
    const before = { entity: { ...line, t0: many(900), ...types } }, after = { entity: { ...line, t0: many(5), ...types } };
    assert.deepEqual([before, after].map(unread), [['entity'], []], 'fixture: the limit does not lie between the two');
    assert.equal(saved(after, before), null);
  });
});
