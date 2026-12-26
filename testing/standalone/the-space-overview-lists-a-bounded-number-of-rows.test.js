/**
 * The overview of a space (`actualSchema` of the space meta) lists a bounded number of rows and says what it leaves out.
 *
 * ## The rule
 *
 * Every DECLARED type is listed whatever it holds, and so are the two rows for records without a name of their own. Of the rest the ones with the
 * most records are listed, at most a fixed number of each kind, and a relationship only beside both its types. What is not listed is numbered, in
 * rows and in records, so the sums still add up: a partial answer never reads as whole.
 *
 * The kinds of the ends that are gone have no such limit. An edge that is written or that a member sends says one of four kinds; only a restored
 * backup or a record from before 6.0 can hold another, and it is listed under its own name.
 *
 * ## Counted, not timed
 *
 * How long a read takes depends on the machine. How many of the kept types it looks at does not, so that is what the case about the kept counts
 * counts, whatever way they are compared in.
 *
 * ## The last describe is a guard, not a new rule
 *
 * Below the limits the answer has to stay the same to the letter, for the types and labels it is given there. The function it replaces stands there
 * as a reference, so that case passes before the change too. What does change has cases of its own above: a type named like something every object
 * has, an edge without a label, and the order of two names a language holds for equal when one is a whole number.
 *
 * Run: node --test testing/standalone/the-space-overview-lists-a-bounded-number-of-rows.test.js
 * (requires a prior `npm run build:server`)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

/** The most rows of one kind that are listed beside the declared types: what the guide tells a reader. */
const LISTED = 5_000;

let assembleErModel, observeErShape, observedRows, joinDeclared, UNTYPED, LONG_NAME;
before(async () => {
  ({ assembleErModel, observeErShape, observedRows, joinDeclared, UNTYPED, LONG_NAME } = await import('../../server/dist/brain/er-model.js'));
});
/** What the read hands over for a name that is longer than it reads. */
const TOO_LONG = true;
/** One letter in two spellings: two names, which a language holds for equal. The first comes first in the order of the characters. */
const TWO_SPELLINGS = ['e\u0301', '\u00e9'];
const inBothOrders = (rows) => [rows, [...rows].reverse()];

const inputs = (over = {}) => ({
  spaceId: 'test', entities: [], edges: [], links: { facts: [], chrono: [], files: [] }, declared: {},
  totals: { entities: 0, edges: 0 }, truncated: null, ...over,
});
/** `records(i)` entities of the type `name(i)`, for every i below n. */
const entitiesOf = (n, name, records) => Array.from({ length: n }, (_, i) =>
  Array.from({ length: records(i) }, (_x, k) => ({ _id: `${i}-${k}`, type: name(i) }))).flat();
const sum = (rows) => rows.reduce((total, row) => total + row.count, 0);

describe('of the types nobody declared, the ones with the most records are listed', () => {
  // The first thousand hold one record and the rest two. The names are whole numbers on purpose: an object lists such keys first, whatever they hold.
  const entities = entitiesOf(LISTED + 1_000, i => String(i), i => (i < 1_000 ? 1 : 2));

  it('lists the most used, whatever their names look like', () => {
    const listed = new Set(assembleErModel(inputs({ entities })).entityTypes.map(t => t.type));
    assert.equal(listed.size, LISTED);
    assert.deepEqual([...listed].filter(name => Number(name) < 1_000), [], 'a type with one record is listed and one with two is not');
  });

  it('says how many types and how many records it left out', () => {
    const m = assembleErModel(inputs({ entities }));
    assert.deepEqual(m.notListed, { entityTypes: 1_000, entities: 1_000, relationships: 0, edges: 0, limit: LISTED });
    assert.equal(sum(m.entityTypes) + m.notListed.entities, entities.length, 'a record is neither listed nor numbered');
  });

  it('decides between types with equally many records by their name, in whatever order they were read', () => {
    const even = entitiesOf(LISTED + 500, i => `t${String(i).padStart(5, '0')}`, () => 1);
    for (const read of inBothOrders(even)) {
      const listed = assembleErModel(inputs({ entities: read })).entityTypes.map(t => t.type);
      assert.deepEqual([listed.length, listed[0], listed.at(-1)], [LISTED, even[0].type, even[LISTED - 1].type]);
    }
  });

  it('also when the last place is between two names a language holds for equal', () => {
    const used = entitiesOf(LISTED - 1, i => `used-${i}`, () => 2);
    for (const two of inBothOrders(TWO_SPELLINGS.map((type, i) => ({ _id: `last-${i}`, type })))) {
      const rare = assembleErModel(inputs({ entities: [...used, ...two] })).entityTypes.filter(t => t.count === 1);
      assert.deepEqual(rare.map(t => t.type), [TWO_SPELLINGS[0]], 'which of the two is listed follows the order of the read');
    }
  });

  it('beside the rows for records without a type and with a name that is too long, whether these hold fewer or more', () => {
    const read = [
      ...entitiesOf(LISTED + 10, i => `used-${i}`, () => 2), { _id: 'none' }, ...Array.from({ length: 9 }, (_, i) => ({ _id: `long-${i}`, type: TOO_LONG })),
    ];
    const m = assembleErModel(inputs({ entities: read }));
    assert.deepEqual(m.entityTypes.filter(t => t.count !== 2).map(t => [t.type, t.count]), [[LONG_NAME, 9], [UNTYPED, 1]]);
    assert.equal(m.entityTypes.length, LISTED + 2, 'the two rows come on top of the types that are listed');
    assert.deepEqual(m.notListed, { entityTypes: 10, entities: 20, relationships: 0, edges: 0, limit: LISTED });
  });
});

describe('a declared type is always listed', () => {
  const entities = [
    ...entitiesOf(LISTED + 200, i => `used-${i}`, () => 3), { _id: 'one', type: 'rare' }, { _id: 'two', type: 'late' },
    ...Array.from({ length: 9 }, (_, i) => ({ _id: `top-${i}`, type: 'top' })),
  ];

  it('with its count, whether it holds fewer than the others or more, and takes no place of theirs', () => {
    const m = assembleErModel(inputs({ entities, declared: { rare: {}, empty: {}, top: {} } }));
    assert.equal(m.entityTypes.length, LISTED + 3, 'the declared types come on top of the others that are listed');
    assert.deepEqual(m.entityTypes.filter(t => t.declared).map(t => [t.type, t.count]), [['top', 9], ['rare', 1], ['empty', 0]]);
    assert.deepEqual(m.notListed, { entityTypes: 201, entities: 601, relationships: 0, edges: 0, limit: LISTED });
  });

  it('also when it was declared after the records were counted', () => {
    const { declared: _none, ...read } = inputs({ entities });
    const kept = observeErShape(read);
    assert.equal(joinDeclared(kept, { rare: {} }).entityTypes.find(t => t.type === 'late'), undefined, 'a type with one record is listed beside the most used');
    assert.equal(joinDeclared(kept, { late: {} }).entityTypes.find(t => t.type === 'late')?.count, 1, 'a type declared after the count does not show its record');
  });
});

describe('of the relationships, the ones with the most edges are listed', () => {
  it('and the rest is numbered, in relationships and in edges', () => {
    const entities = [{ _id: 'a', type: 'A' }, { _id: 'b', type: 'B' }];
    const edges = Array.from({ length: LISTED + 300 }, (_, i) =>
      Array.from({ length: i < 300 ? 1 : 2 }, () => ({ from: 'a', to: 'b', label: `l${i}` }))).flat();
    // Edges that point at nothing are numbered in a place of their own, not with the rest.
    edges.push({ from: 'a', to: 'gone', label: 'l0' }, { from: 'gone', to: 'b', label: 'l999' });
    const m = assembleErModel(inputs({ entities, edges }));
    assert.equal(m.relationships.length, LISTED);
    assert.ok(m.relationships.every(r => r.count === 2), 'a relationship with fewer edges is listed and one with more is not');
    assert.deepEqual(m.notListed, { entityTypes: 0, entities: 0, relationships: 300, edges: 300, limit: LISTED });
    assert.equal(m.danglingEdges, 2);
    assert.equal(sum(m.relationships) + m.notListed.edges + m.danglingEdges, edges.length, 'an edge is neither listed nor numbered');
  });

  it('and which ones does not depend on the order the edges were read in', () => {
    const entities = [{ _id: 'a', type: 'A' }, { _id: 'b', type: 'B' }, { _id: 'c', type: 'C' }];
    const edges = Array.from({ length: LISTED + 300 }, (_, i) => ({ from: 'a', to: i % 2 === 0 ? 'b' : 'c', label: `l${i >> 1}` }));
    const listed = (read) => assembleErModel(inputs({ entities, edges: read })).relationships.map(r => JSON.stringify([r.from, r.label, r.to]));
    assert.deepEqual(listed([...edges].reverse()), listed(edges));
  });

  it('and each of the three names decides about the last place, also between two a language holds for equal', () => {
    const [first, second] = TWO_SPELLINGS;
    const entities = [{ _id: 'a', type: 'A' }, { _id: 'b', type: 'B' }, { _id: 'x', type: first }, { _id: 'y', type: second }];
    const used = Array.from({ length: LISTED - 1 }, (_, i) => Array.from({ length: 2 }, () => ({ from: 'a', to: 'b', label: `l${i}` }))).flat();
    const contests = {
      from: [{ from: 'x', to: 'b', label: 'last' }, { from: 'y', to: 'b', label: 'last' }],
      to: [{ from: 'a', to: 'x', label: 'last' }, { from: 'a', to: 'y', label: 'last' }],
      label: [{ from: 'a', to: 'b', label: first }, { from: 'a', to: 'b', label: second }],
    };
    for (const [name, two] of Object.entries(contests)) {
      for (const last of inBothOrders(two)) {
        const rare = assembleErModel(inputs({ entities, edges: [...used, ...last] })).relationships.filter(r => r.count === 1);
        assert.deepEqual(rare.map(r => r[name]), [first], `two that differ in \`${name}\` alone: which one is listed follows the order of the read`);
      }
    }
  });

  it('each beside both its types: one with a type that is not listed is numbered with the rest', () => {
    // The hub holds one record and has the most edges, so it is a type that is left out with relationships that are not.
    const entities = [...entitiesOf(LISTED, i => `used-${i}`, () => 2), { _id: 'hub', type: 'hub' }];
    const edges = [
      ...Array.from({ length: 60 }, () => ({ from: '0-0', to: 'hub', label: 'in' })), ...Array.from({ length: 40 }, () => ({ from: 'hub', to: '1-0', label: 'out' })),
      { from: '0-0', to: '1-0', label: 'uses' },
    ];
    const m = assembleErModel(inputs({ entities, edges }));
    assert.deepEqual(m.relationships, [{ from: 'used-0', to: 'used-1', label: 'uses', count: 1 }]);
    assert.deepEqual(m.notListed, { entityTypes: 1, entities: 1, relationships: 2, edges: 100, limit: LISTED });
    const { declared: _none, ...read } = inputs({ entities, edges });
    assert.equal(joinDeclared(observeErShape(read), { hub: {} }).relationships.length, 3, 'once its type is declared, a relationship is listed again');
  });

  it('and an edge with a fact, a chrono entry or a file at an end is none of them: it is not numbered with the rest', () => {
    const entities = [{ _id: 'a', type: 'A' }, { _id: 'b', type: 'B' }];
    const edges = Array.from({ length: LISTED + 1 }, (_, i) => ({ from: 'a', to: 'b', label: `l${i}` }));
    for (const kind of ['fact', 'chrono', 'file']) {
      edges.push({ from: 'a', to: 'held', toKind: kind, label: 'l0' }, { from: 'held', fromKind: kind, to: 'b', label: 'l0' });
    }
    const m = assembleErModel(inputs({ entities, edges }));
    assert.deepEqual([sum(m.relationships), m.danglingEdges], [LISTED, 0]);
    assert.deepEqual(m.notListed, { entityTypes: 0, entities: 0, relationships: 1, edges: 1, limit: LISTED });
  });
});

describe('an edge that says a kind with a name that is too long', () => {
  it('points at nothing, and counts under the words all such names have, whichever end says it', () => {
    for (const end of ['fromKind', 'toKind']) {
      const m = assembleErModel(inputs({ entities: [{ _id: 'a', type: 'A' }], edges: [{ from: 'a', to: 'a', label: 'l', [end]: TOO_LONG }] }));
      assert.deepEqual([m.relationships, m.danglingByKind], [[], { [LONG_NAME]: 1 }], end);
    }
  });
});

describe('an edge without a label', () => {
  it('has an empty one, and counts with those whose label is empty', () => {
    const entities = [{ _id: 'a', type: 'A' }];
    const m = assembleErModel(inputs({ entities, edges: [{ from: 'a', to: 'a' }, { from: 'a', to: 'a', label: '' }] }));
    assert.deepEqual(m.relationships, [{ from: 'A', to: 'A', label: '', count: 2 }]);
  });
});

describe('a type named like something every object has', () => {
  it('is not declared by that', () => {
    const m = assembleErModel(inputs({ entities: [{ _id: 'a', type: 'constructor' }] }));
    assert.deepEqual(m.entityTypes.map(t => [t.type, t.count, t.declared]), [['constructor', 1, false]]);
  });

  it('has its three numbers of linked records', () => {
    const m = assembleErModel(inputs({ entities: [{ _id: 'a', type: 'toString' }] }));
    assert.deepEqual(m.entityTypes[0].linkedFrom, { facts: 0, chrono: 0, files: 0 });
  });
});

describe('two types whose names a language holds for equal', () => {
  it('stand in the order they were read in, also when one name is a whole number', () => {
    // A joiner between letters shows nothing and counts for nothing in a comparison.
    const read = ['7\u200d', '7'];
    for (const names of inBothOrders(read)) {
      const m = assembleErModel(inputs({ entities: names.map((type, i) => ({ _id: `e${i}`, type })) }));
      assert.deepEqual(m.entityTypes.map(t => t.type), names);
    }
  });
});

describe('kept counts', () => {
  /** The same counts, and how many of them were looked at, in whatever way. */
  class Watched extends Map {
    #seen = 0;
    get seen() { return this.#seen; }
    get(name) { this.#seen += 1; return super.get(name); }
    has(name) { this.#seen += 1; return super.has(name); }
    * entries() { for (const row of super.entries()) { this.#seen += 1; yield row; } }
    * keys() { for (const [name] of this.entries()) yield name; }
    * values() { for (const [, count] of this.entries()) yield count; }
    [Symbol.iterator]() { return this.entries(); }
    forEach(each) { for (const [name, count] of this.entries()) each(count, name, this); }
  }

  it('cost a read what it lists, however many types the space holds', () => {
    const lookedAt = (types) => {
      const entities = entitiesOf(types, i => `t${(i * 7_919) % types}`, () => 1);
      const { declared: _none, ...read } = inputs({ entities, links: { facts: entities.map(e => [e._id]), chrono: [], files: [] } });
      const kept = observeErShape(read), counts = new Watched(kept.counts), linkedFrom = new Watched(kept.linkedFrom);
      const listed = joinDeclared({ ...kept, counts, linkedFrom }, { t1: {} }).entityTypes.length;
      for (const { seen } of [counts, linkedFrom]) {
        assert.ok(seen >= listed, `fixture: ${listed} types are listed and ${seen} were seen, so the watch misses some`);
      }
      return counts.seen + linkedFrom.seen;
    };
    const few = lookedAt(LISTED + 1_000), many = lookedAt(100_000);
    assert.ok(many <= few + 100, `a read looks at ${few} types with ${LISTED + 1_000} stored and at ${many} with 100000`);
  });

  it('weigh their types, their relationships and the kinds of the ends that are gone', () => {
    const { declared: _none, ...read } = inputs({
      entities: entitiesOf(4, i => `t${i}`, () => 2), edges: [
        ...['a', 'b', 'c'].map(label => ({ from: '0-0', to: '1-0', label })), ...['k1', 'k2', 'k2'].map(toKind => ({ from: '0-0', to: '1-0', label: 'a', toKind })),
      ],
    });
    assert.equal(observedRows(observeErShape(read)), 4 + 3 + 2);
  });
});

describe('below the limits nothing changes (a guard: true before the change too)', () => {
  /** The function as it stood before the limits, without what the schema alone says (inherited properties, the reading of a label). */
  function asBefore({ declared, ...input }) {
    const typeOf = new Map(), observed = new Map();
    for (const row of input.entities) {
      const t = (row.type ?? '').trim() || UNTYPED;
      typeOf.set(row._id, t);
      observed.set(t, (observed.get(t) ?? 0) + 1);
    }
    const rel = new Map();
    // No object to begin with: a kind named like something every object has would be counted on from that.
    const danglingByKind = Object.create(null), HELD = ['fact', 'chrono', 'file'];
    let danglingEdges = 0;
    const resolves = (id, kind) => (kind === 'entity' ? typeOf.has(id) : HELD.includes(kind) && !(input.missingEnds[kind] ?? []).includes(id));
    for (const e of input.edges) {
      const fromKind = e.fromKind ?? 'entity', toKind = e.toKind ?? 'entity';
      const gone = !resolves(e.from, fromKind) ? fromKind : !resolves(e.to, toKind) ? toKind : undefined;
      if (gone !== undefined) { danglingEdges++; danglingByKind[gone] = (danglingByKind[gone] ?? 0) + 1; continue; }
      if (fromKind !== 'entity' || toKind !== 'entity') continue;
      const from = typeOf.get(e.from), to = typeOf.get(e.to);
      const key = JSON.stringify([from, e.label, to]), hit = rel.get(key);
      if (hit) hit.count++; else rel.set(key, { from, to, label: e.label, count: 1 });
    }
    const byType = new Map();
    for (const [kind, rows] of Object.entries(input.links)) {
      for (const ids of rows) {
        for (const t of new Set(ids.map(id => typeOf.get(id)).filter(name => name !== undefined))) {
          const hit = byType.get(t) ?? { facts: 0, chrono: 0, files: 0 };
          hit[kind]++;
          byType.set(t, hit);
        }
      }
    }
    const counts = Object.fromEntries(observed), linkedFrom = Object.fromEntries(byType);
    const entityTypes = [...new Set([...Object.keys(counts), ...Object.keys(declared)])].map(type => {
      const schema = declared[type];
      return {
        type, count: counts[type] ?? 0, declared: schema !== undefined,
        ...(schema?.namingPattern ? { namingPattern: schema.namingPattern } : {}),
        properties: Object.entries(schema?.propertySchemas ?? {}).map(([name, p]) => ({
          name, ...(p.type ? { type: p.type } : {}), required: p.required === true, ...(p.enum ? { enumValues: p.enum } : {}),
        })),
        linkedFrom: { ...(linkedFrom[type] ?? { facts: 0, chrono: 0, files: 0 }) },
      };
    });
    entityTypes.sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
    return {
      spaceId: input.spaceId,
      entityTypes,
      relationships: [...rel.values()].sort((a, b) => b.count - a.count || a.from.localeCompare(b.from)),
      danglingEdges,
      danglingByKind,
      truncated: input.truncated,
      totals: { ...input.totals },
    };
  }

  it('two thousand made-up spaces are answered to the letter as before', () => {
    let seed = 529;
    const next = (n) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor(seed / 65_536) % n; };
    // Whole numbers, two spellings of one letter that compare as equal, blanks, and the name of the row for records without a type.
    const NAMES = ['service', 'Service', ' service ', '42', '7', '007', '\u00e9', 'e\u0301', '', '   ', undefined, '(untyped)', 'z', '\u00e4', 'x'.repeat(200)];
    const LABELS = ['uses', '42', '\u00e9', 'e\u0301', '["a"]', 'x'.repeat(200)];
    const SCHEMAS = [{}, { namingPattern: '^a$' }, { propertySchemas: { p: { type: 'string', required: true }, q: { enum: [1, 2] } } }];
    let relationships = 0;
    for (let space = 0; space < 2_000; space++) {
      const n = next(14), id = () => `e${next(n + 2)}`;
      const list = () => Array.from({ length: next(4) }, () => Array.from({ length: next(4) }, id));
      // Most ends say no kind, which is an entity. `toString` is a stored kind that no collection holds.
      const kind = (end) => (next(6) === 0 ? { [end]: ['entity', 'fact', 'chrono', 'file', 'toString'][next(5)] } : {});
      const declared = {};
      for (let i = next(5); i > 0; i--) {
        const name = NAMES[next(NAMES.length)];
        if (name) declared[name] = SCHEMAS[next(SCHEMAS.length)];
      }
      const input = inputs({
        entities: Array.from({ length: n }, (_, i) => ({ _id: `e${i}`, type: NAMES[next(NAMES.length)] })),
        edges: Array.from({ length: next(20) }, () => ({ from: id(), to: id(), label: LABELS[next(LABELS.length)], ...kind('fromKind'), ...kind('toKind') })),
        missingEnds: { fact: ['e0', 'e3'], file: ['e1'] },
        links: { facts: list(), chrono: list(), files: list() },
        declared,
        totals: { entities: n, edges: next(20) },
        truncated: next(9) === 0 ? { scan: 'edges', limit: 200_000 } : null,
      });
      const expected = asBefore(input);
      relationships += expected.relationships.length;
      assert.equal(JSON.stringify(assembleErModel(input)), JSON.stringify(expected), `space ${space} is answered differently: ${JSON.stringify(input)}`);
    }
    assert.ok(relationships > 5_000, `the made-up spaces hold ${relationships} relationships, too few to show an order`);
  });
});
