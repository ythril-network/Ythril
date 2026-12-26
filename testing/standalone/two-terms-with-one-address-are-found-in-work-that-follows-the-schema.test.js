/**
 * Finding two terms with one RDF address, and the terms of an address, costs work that follows the schema and answers what it always answered (Q-1256).
 *
 * ## What it prevents
 *
 * A save of a space with RDF on compares the address of every type and property with the others. Compared pair by pair, a class tree of the size of a
 * published ontology, which every other check accepts, costs the square of its size. The same holds for asking all types above a type whether it names a
 * property's address, for a sentence for every pair of a group with one address, and for listing every type under the address of everything it inherits.
 *
 * A schema whose types are filled in with what they inherit (as its records are judged) repeats the ancestors' properties at each type. Read as if the
 * type declared them, a property got a second address there, and an Update named another one than the export.
 *
 * ## What holds
 *
 * - For every shape below, at two sizes: no piece of the code runs more often than `WORK_FOR_EACH` times for each type, declared name, inherited name and
 *   row, and its searches go through no more entries than that.
 * - The rows are those of the rule applied to every pair (written out below), in the same order, over drawn schemas; at most 1,000 of them.
 * - An address reads back to each type that has it and each type that holds a property at it, in the order the schema declares them (written out below).
 * - A schema answers the same clashes, addresses and owners in its stored form and filled in with what the types inherit.
 * - A refusal says ten sentences and how many more there are, and the one function that says so is used by every door.
 *
 * Run: node --test testing/standalone/two-terms-with-one-address-are-found-in-work-that-follows-the-schema.test.js   (after the server and schema builds)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { countedImport, workOf } from './_counted-work.mjs';
import { sizeOf } from './_hierarchy-by-definition.mjs';
import { chain, random } from './_made-up-hierarchies.mjs';
import { readTrackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';

const WORK_FOR_EACH = 30, ROWS = 1_000;
const BASE = 'https://ythril.example.org/ld/s/', GROUP = 'https://ythril.example.org/groups/g/', OUTSIDE = 'https://example.com/terms/';
const NAMESPACES = [{ prefix: 'g', iri: GROUP }];
const metaOf = (typeSchemas) => ({ rdf: { enabled: true, base: BASE, vocab: `${BASE}vocab/`, baseEpoch: 0 }, typeSchemas });
const ours = (url) => url.includes('/schema/dist/') || url.includes('/server/dist/rdf/');

let terms, home, reverse, validation, schema;
before(async () => {
  terms = await countedImport('../../server/dist/rdf/term-iri.js');
  home = await countedImport('../../server/dist/rdf/property-home.js');
  reverse = await countedImport('../../server/dist/rdf/term-reverse.js');
  validation = await import('../../server/dist/spaces/schema-validation.js');
  schema = await import('../../schema/dist/internal.js');
});

const many = (n, make) => Object.fromEntries(Array.from({ length: n }, (_, i) => make(i)));
const said = (map) => Object.values(map).reduce((n, s) => n + 1 + (s.subTypeOf?.length ?? 0) + Object.keys(s.propertySchemas ?? {}).length, 0);

const name = (iri, more = {}) => ({ propertySchemas: { name: { type: 'string', iri, ...more } } });
const ONE_PROPERTY = { propertySchemas: { p: { type: 'string' } } };
const SHAPES = [
  ['types that share no address', [300, 600], n => many(n, i => [`t${i}`, {}])],
  ['one outside address for a property of every type', [300, 600], n => many(n, i => [`t${i}`, name(`${OUTSIDE}name`)])],
  ['one own address for a property of every type', [300, 600], n => many(n, i => [`t${i}`, name(`${GROUP}name`)])],
  ['one type that says otherwise what all others say', [400, 600], n => many(n, i => [`t${i}`, name(`${GROUP}name`, i === n - 1 ? { required: true } : {})])],
  ['many properties of types that many others lie above', [100, 150], n => ({ ...chain(n), ...many(4, i => [`low${i}`, { subTypeOf: [`t${n - 1}`], propertySchemas: many(2_000, k => [`p${i}_${k}`, {}]) }]) })],
  ['a line of types with a property each', [60, 120], n => chain(n, i => ({ propertySchemas: { [`p${i}`]: {} } }))],
  ['a line of types that all declare one property', [60, 120], n => chain(n, () => ONE_PROPERTY)],
  ['equivalent types that all declare one property', [60, 120], n => many(n, i => [`t${i}`, { ...(i > 0 ? { equivalentTo: [`t${i - 1}`] } : {}), ...ONE_PROPERTY }])],
  ['types with two parents and a property each', [60, 120], n => many(n, i => [`t${i}`, { ...(i > 1 ? { subTypeOf: [`t${i - 1}`, `t${i - 2}`] } : {}), propertySchemas: { [`p${i}`]: {} } }])],
  ['one address for all types', [400, 600], n => many(n, i => [`t${i}`, { iri: `${OUTSIDE}Thing` }])],
  ['one address for all types and a property of each', [200, 300], n => many(n, i => [`t${i}`, { iri: `${OUTSIDE}Thing`, ...name(`${OUTSIDE}Thing`) }])],
];
const isWithin = ({ most, busiest, blocks, entries }, things) => assert.ok(most <= WORK_FOR_EACH * things,
  `${most} steps for ${things} things, ${(most / things).toFixed(1)} for each, at most ${WORK_FOR_EACH} are allowed (${blocks} runs of a block of ${busiest}, ${entries} entries searched)`);

describe('the work', () => {
  for (const [what, sizes, make] of SHAPES) for (const n of sizes) {
    it(`of finding the clashes, ${what}: ${n}`, () => {
      const entity = make(n), work = workOf(() => terms.termClashes(metaOf({ entity }), NAMESPACES), ours);
      assert.ok(work.value.length <= ROWS, `${work.value.length} rows were made`);
      isWithin(work, said(entity) + sizeOf(entity) + work.value.length);
    });

    it(`of reading every address back once, ${what}: ${n}`, () => {
      const entity = make(n), meta = metaOf({ entity });
      const asked = [...new Set(Object.entries(entity).flatMap(([t, s]) => Object.keys(s.propertySchemas ?? {}).map(prop => terms.resolveTermIri(meta, 'entity', t, prop))))];
      const work = workOf(() => {
        const names = reverse.addressNames(metaOf({ entity }));
        return asked.reduce((owners, address) => owners + reverse.termOfIri(address, names).owners.length, 0);
      }, ours);
      isWithin(work, said(entity) + sizeOf(entity) + asked.length + work.value);
    });
  }
});

/** The rule, pair by pair: each type with each later type, then with each property; then each property with each later one. */
function byPairs(meta) {
  const types = [], props = [], out = [];
  for (const [kind, map] of Object.entries(meta.typeSchemas)) {
    for (const [type, def] of Object.entries(map)) {
      types.push({ iri: terms.resolveTermIri(meta, kind, type), owner: { kind, type } });
      for (const [prop, said] of Object.entries(def.propertySchemas ?? {})) {
        if (home.namesPropertyAddress(meta, kind, type, prop)) props.push({ iri: terms.resolveTermIri(meta, kind, type, prop), owner: { kind, type, prop }, said });
      }
    }
  }
  const row = (a, b, reason) => out.push({ iri: a.iri, owners: [a.owner, b.owner], reason });
  types.forEach((a, i) => {
    for (const b of types.slice(i + 1)) if (a.iri === b.iri) row(a, b, 'same-iri');
    for (const b of props) if (a.iri === b.iri) row(a, b, 'same-iri');
  });
  const meant = ({ description: _d, renamedFrom: _r, ...rest }) => rest;
  props.forEach((a, i) => {
    for (const b of props.slice(i + 1)) {
      if (a.iri !== b.iri) continue;
      if (a.said.type !== b.said.type) row(a, b, 'property-types-differ');
      else if (a.owner.kind === b.owner.kind && a.owner.type === b.owner.type) row(a, b, 'same-type-property');
      else if (a.iri.startsWith(GROUP) && !isDeepStrictEqual(meant(a.said), meant(b.said))) row(a, b, 'definitions-differ');
    }
  });
  return out;
}

describe('the rows', () => {
  it('are those of every pair, in their order, for drawn schemas', () => {
    const draw = random(525), pick = (list) => list[Math.floor(draw() * list.length)], seen = new Map();
    const addresses = [`${GROUP}a`, `${GROUP}b`, `${OUTSIDE}a`, `${OUTSIDE}b`];
    for (let round = 0; round < 400; round++) {
      const kindOf = () => many(1 + Math.floor(draw() * 6), i => [`T${i}`, {
        ...(draw() < 0.4 ? { iri: pick(addresses) } : {}),
        ...(i > 0 && draw() < 0.3 ? { subTypeOf: [`T${Math.floor(draw() * i)}`] } : {}),
        propertySchemas: many(Math.floor(draw() * 4), k => [`p${k}`, {
          ...(draw() < 0.7 ? { iri: pick(addresses) } : {}), ...(draw() < 0.7 ? { type: pick(['string', 'string', 'number']) } : {}),
          ...(draw() < 0.3 ? { required: true } : {}), ...(draw() < 0.2 ? { description: `words ${k}` } : {}),
        }]),
      }]);
      const meta = metaOf({ entity: kindOf(), fact: kindOf() }), want = byPairs(meta);
      assert.deepEqual(terms.termClashes(meta, NAMESPACES).map(({ iri, owners, reason }) => ({ iri, owners, reason })), want, JSON.stringify(meta.typeSchemas));
      for (const { reason } of want) seen.set(reason, (seen.get(reason) ?? 0) + 1);
    }
    for (const reason of ['same-iri', 'property-types-differ', 'same-type-property', 'definitions-differ']) assert.ok(seen.get(reason) >= 50, `${reason} was drawn ${seen.get(reason) ?? 0} times`);
  });

  it('the first 1,000 stand for a longer list', () => {
    const meta = metaOf({ entity: many(60, i => [`t${i}`, { iri: `${OUTSIDE}Thing` }]) });
    const rows = terms.termClashes(meta, NAMESPACES).map(({ iri, owners, reason }) => ({ iri, owners, reason }));
    assert.deepEqual(rows, byPairs(meta).slice(0, ROWS));
  });
});

describe('an address read back', () => {
  /** Drawn types below and equivalent to one another, and edges with an inverse name: of one address several, and of one property several addresses. */
  const drawn = (draw) => {
    const pick = (list) => list[Math.floor(draw() * list.length)], addresses = [`${GROUP}a`, `${OUTSIDE}a`, `${OUTSIDE}b`], iri = (share) => (draw() < share ? { iri: pick(addresses) } : {});
    const kindOf = () => many(2 + Math.floor(draw() * 6), i => [pick(['T', 't']) + i, {
      ...iri(0.2), propertySchemas: many(Math.floor(draw() * 4), k => [`p${3 - k}`, { type: 'string', ...iri(0.3) }]),
    }]);
    const related = (map) => Object.fromEntries(Object.entries(map).map(([t, s], i, all) => [t, {
      ...s, ...(i > 0 && draw() < 0.7 ? { subTypeOf: [...new Set([pick(all.slice(0, i))[0], pick(all.slice(0, i))[0]])] } : {}), ...(i > 0 && draw() < 0.2 ? { equivalentTo: [pick(all.slice(0, i))[0]] } : {}),
    }]));
    return { entity: related(kindOf()), fact: related(kindOf()), edge: many(3, i => [`e${i}`, { ...iri(0.3), ...(draw() < 0.5 ? { inverseOf: `back${i}` } : {}) }]) };
  };

  /** The rule, asked of every type for every address: its own, that of each property it holds, by name, and that of the inverse name it declares. */
  function byAsking(meta) {
    const closure = schema.typeClosure(meta.typeSchemas, true), out = new Map();
    const give = (address, owner) => { const held = out.get(address) ?? out.set(address, []).get(address); if (!held.some(o => isDeepStrictEqual(o, owner))) held.push(owner); };
    for (const kind of ['entity', 'fact', 'edge']) for (const [type, def] of Object.entries(meta.typeSchemas[kind])) {
      give(terms.resolveTermIri(meta, kind, type), { kind, type });
      const held = new Set([type, ...(kind === 'edge' ? [] : closure.inheritanceOrder(kind, type))].flatMap(t => Object.keys(meta.typeSchemas[kind][t].propertySchemas ?? {})));
      for (const prop of [...held].sort()) for (const address of terms.propertyTermIris(meta, kind, type, prop)) give(address, { kind, type, prop });
      if (def.inverseOf) give(terms.resolveTermIri(meta, kind, def.inverseOf), { kind, type: def.inverseOf });
    }
    return out;
  }

  it('names every type that has it or holds a property at it, in the order of the schema, for drawn schemas', () => {
    const draw = random(1256);
    let shared = 0, several = 0;
    for (let round = 0; round < 400; round++) {
      const meta = metaOf(drawn(draw)), names = reverse.addressNames(meta);
      for (const [address, owners] of byAsking(meta)) {
        assert.deepEqual(reverse.termOfIri(address, names).owners, owners, `${address} in ${JSON.stringify(meta.typeSchemas)}`);
        if (owners.length > 1) shared += 1;
        if (new Set(owners.map(o => `${o.kind} ${o.prop}`)).size > 1) several += 1;
      }
    }
    assert.ok(shared >= 500 && several >= 100, `${shared} addresses with several owners and ${several} with several terms were drawn`);
  });

  it('and every clash and address, are the same for the stored types and for those filled in with what they inherit', () => {
    const draw = random(26);
    let filled = 0;
    for (let round = 0; round < 300; round++) {
      const stored = metaOf(drawn(draw)), full = validation.resolveMetaRefs(stored);
      const inherits = Object.entries(stored.typeSchemas.entity).some(([t, s]) => Object.keys(full.typeSchemas.entity[t].propertySchemas ?? {}).length > Object.keys(s.propertySchemas).length);
      if (inherits) filled += 1;
      const asked = byAsking(stored);
      const answersOf = (meta) => {
        const names = reverse.addressNames(meta);
        return {
          clashes: terms.termClashes(meta, NAMESPACES),
          properties: Object.keys(stored.typeSchemas.entity).flatMap(t => ['p1', 'p2', 'p3'].map(prop => [t, prop, terms.resolveTermIri(meta, 'entity', t, prop), terms.propertyTermIris(meta, 'entity', t, prop), home.namesPropertyAddress(meta, 'entity', t, prop)])),
          owners: [...asked.keys()].map(address => [address, reverse.termOfIri(address, names)]),
        };
      };
      assert.deepEqual(answersOf(full), answersOf(stored), JSON.stringify(stored.typeSchemas));
    }
    assert.ok(filled >= 100, `only ${filled} schemas had a type that inherits a property`);
  });
});

describe('the sentence', () => {
  const clashesOf = (n) => terms.termClashes(metaOf({ entity: many(n, i => [`t${i}`, { iri: `${OUTSIDE}Thing` }]) }), NAMESPACES);

  it('says every pair of a short list, ten of a longer one with the number of the rest, and at least that many of a cut one', () => {
    assert.equal(terms.termClashesText(clashesOf(3)), clashesOf(3).map(c => c.message).join('; '));
    const longer = terms.termClashesText(clashesOf(6));
    assert.deepEqual([longer.split('both resolve to').length - 1, longer.endsWith('…(+5 more)')], [10, true], longer);
    assert.ok(terms.termClashesText(clashesOf(60)).endsWith('…(+990 more at least)'));
  });

  it('is made in one place: no door joins the messages itself', () => {
    const home = 'server/src/rdf/term-iri.ts', files = readTrackedSources(SERVER_CODE_ROOTS).filter(({ file }) => file !== home);
    const asked = files.filter(({ text }) => /\btermClashes\(/.test(text));
    assert.ok(asked.length >= 4, `only ${asked.length} files ask for the clashes`);
    assert.deepEqual(files.filter(({ text }) => /lashes\s*\.map\(\s*\w+\s*=>\s*\w+\.message\s*\)/.test(text)).map(({ file }) => file), []);
  });
});
