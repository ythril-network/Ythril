/**
 * What the relations of one kind of types mean, read word by word from their definitions: slow, small, and it imports nothing of the schema package.
 *
 * ## What it prevents
 *
 * The package judges a hierarchy group by group, with numbers for names and lists that are made once. A fault in that form gives a wrong ancestor, a
 * contradiction nobody hears of or a size that depends on the order of the keys, and a test that compares the package with itself sees none of it. This
 * file is the other side of the comparison: every line is one sentence of the definition, without a thought for its cost. It is for schemas of a few
 * names (a made-up one of ten types costs about a millisecond), never for a large one.
 *
 * Definitions:
 * - Types joined by `equivalentTo`, in either direction, are one GROUP. A group lies below the groups its members name in `subTypeOf`; a link inside a
 *   group is none. A group that lies below itself is on a RING, and its links upwards are not read.
 * - The CHAIN of a type is its group and everything above it. What the others of the chain declare, the type inherits.
 * - A relation field with a malformed entry (the type itself, a missing type) is not read at all.
 */
const listOf = (schema, field) => (Array.isArray(schema?.[field]) ? [...new Set(schema[field])] : []);
const propsOf = (schema) => schema?.propertySchemas ?? {};
const declares = (schema, p) => Object.hasOwn(propsOf(schema), p);
const byName = (xs) => [...xs].sort();
/** Everything reached from `from` over `next`, `from` included (a Set's walk visits what is added on the way). */
const reached = (from, next) => { const out = new Set(from); for (const x of out) for (const y of next(x)) out.add(y); return out; };
const count = (xs, f) => xs.reduce((n, x) => n + f(x), 0);

/** The groups, rings and chains of `map` (type name to schema); a field `read` refuses is read as absent. */
export function hierarchyOf(map, read = () => true) {
  const names = Object.keys(map);
  const targets = (t, field) => (read(t, field) ? listOf(map[t], field).filter(x => x !== t && Object.hasOwn(map, x)) : []);
  const alike = (t) => names.filter(x => targets(t, 'equivalentTo').includes(x) || targets(x, 'equivalentTo').includes(t));
  const groups = new Map(names.map(t => [t, reached([t], alike)]));
  const group = (t) => groups.get(t);
  const parents = (t) => [...new Set([...group(t)].flatMap(m => targets(m, 'subTypeOf')))].filter(p => !group(t).has(p));
  const above = new Map(names.map(t => [t, parents(t).flatMap(p => [...group(p)])]));
  const ring = new Map(names.map(t => [t, reached(above.get(t), x => above.get(x)).has(t)]));
  const up = (t) => (ring.get(t) ? [] : above.get(t));
  const ancestors = new Map(names.map(t => [t, reached(up(t), up)]));
  const others = (t) => [...group(t), ...ancestors.get(t)].filter(x => x !== t);
  return {
    names, targets, alike, group, onRing: (t) => ring.get(t), ancestors: (t) => ancestors.get(t), others,
    /** One name for each group a type's group lies directly below; none for a group on a ring. */
    parentGroups: (t) => [...new Set((ring.get(t) ? [] : parents(t)).map(p => byName(group(p))[0]))],
    chain: (t) => new Set([...group(t), ...ancestors.get(t)]),
    /** The other members of a type's ring: each reaches it, and is reached by it. */
    ringOf: (t) => names.filter(x => x !== t && ring.get(x) && (group(t).has(x) || (reached(above.get(t), y => above.get(y)).has(x) && reached(above.get(x), y => above.get(y)).has(t)))),
  };
}

/** The relation fields nobody reads, with why: the type itself, a type of another kind, one that is missing. */
function malformed(map, elsewhere) {
  const out = [];
  for (const [t, s] of Object.entries(map)) for (const field of ['subTypeOf', 'equivalentTo', 'disjointWith']) for (const x of listOf(s, field)) {
    if (x === t) out.push([t, field, 'self', x]);
    else if (!Object.hasOwn(map, x)) out.push([t, field, elsewhere.includes(x) ? 'other-kind' : 'missing', x]);
  }
  return out;
}
const readerWithout = (faults) => { const off = new Set(faults.map(([t, f]) => `${t}.${f}`)); return (t, f) => !off.has(`${t}.${f}`); };

/** Why two declarations of one property cannot both hold, for whichever type inherits them; a list that only narrows is no contradiction. */
function clash(a, b) {
  if (a.type !== undefined && b.type !== undefined && a.type !== b.type) return 'redefined-type';
  if (a.carries !== undefined && b.carries !== undefined && JSON.stringify(a.carries) !== JSON.stringify(b.carries)) return 'redefined-carries';
  return a.enum && b.enum && !a.enum.some(v => b.enum.includes(v)) ? 'enum-empty' : undefined;
}
const widens = (lower, upper) => Boolean(lower.enum && upper.enum && lower.enum.some(v => !upper.enum.includes(v)));

/**
 * Every contradiction of `map`, each as `[type, field, reason, name]`. `elsewhere`: the type names of the other kinds.
 * A contradiction between two inherited declarations belongs to the type where their lines meet: one that no ancestor's chain holds both of.
 */
export function contradictionsOf(map, elsewhere = []) {
  const faults = malformed(map, elsewhere);
  const read = readerWithout(faults);
  const h = hierarchyOf(map, read);
  const out = [...faults];
  for (const t of h.names) if (h.onRing(t)) out.push([t, 'subTypeOf', 'cycle', byName(h.ringOf(t))[0]]);
  for (const t of h.names) for (const d of h.targets(t, 'disjointWith')) {
    const reason = h.group(t).has(d) ? 'disjoint-with-equivalent' : h.ancestors(t).has(d) || h.ancestors(d).has(t) ? 'disjoint-with-related'
      : h.names.some(x => h.chain(x).has(t) && h.chain(x).has(d)) ? 'shared-subtype' : undefined;
    if (reason) out.push([t, 'disjointWith', reason, d]);
  }
  for (const t of h.names) {
    const chain = [t, ...byName(h.others(t))];
    const heldAbove = (xs) => [...h.ancestors(t)].some(a => xs.every(x => h.chain(a).has(x)));
    for (const p of new Set(chain.flatMap(x => Object.keys(propsOf(map[x]))))) {
      const field = `propertySchemas.${p}`;
      const owners = chain.filter(x => declares(map[x], p)), said = (x) => propsOf(map[x])[p];
      let empty = false;
      owners.forEach((x, i) => owners.slice(i + 1).forEach(y => {
        const never = clash(said(x), said(y));
        empty ||= never === 'enum-empty';
        if (x === t) {
          const reason = never ?? (widens(said(t), said(y)) ? 'enum-widens' : undefined);
          if (reason) out.push([t, field, reason, y]);
          return;
        }
        const wider = (h.ancestors(x).has(y) && widens(said(x), said(y))) || (h.ancestors(y).has(x) && widens(said(y), said(x)));
        if ((never ?? wider) && !heldAbove([x, y])) out.push([t, field, 'parents-disagree', x]);
      }));
      // Lists that share a value two by two, and none all together.
      const lists = owners.filter(x => said(x).enum);
      const at = lists.findIndex((_, i) => !said(lists[0]).enum.some(v => lists.slice(0, i + 1).every(x => said(x).enum.includes(v))));
      if (!empty && lists.length > 2 && at > 0 && (lists[0] === t || !heldAbove(lists))) out.push([t, field, 'enum-empty', lists[at]]);
    }
  }
  return out;
}

/**
 * `map` with its contradictions taken out from the top down, and what went (`type.field`, sorted): malformed fields and rings first, then, parents before
 * children, the relations of a type that contradicts, so what lies below is judged with that settled; disjointness last. `judged` says which reasons count.
 */
export function settledOf(map, elsewhere = [], judged = () => true) {
  const dropped = [];
  for (;;) {
    const all = contradictionsOf(map, elsewhere), rows = all.filter(([, , reason]) => judged(reason));
    const stated = ([t, field]) => listOf(map[t], field).length > 0;
    let out = rows.filter(([, field, reason]) => field === 'subTypeOf' || field === 'equivalentTo' || (field === 'disjointWith' && reason === 'self')).filter(stated);
    if (out.length === 0) {
      const h = hierarchyOf(map, readerWithout(all.filter(([, field]) => !field.startsWith('propertySchemas.'))));
      const fields = (t) => ['subTypeOf', 'equivalentTo'].map(field => [t, field]).filter(stated);
      const named = new Set(rows.filter(([, field]) => field.startsWith('propertySchemas.')).map(([t]) => t).filter(t => fields(t).length > 0));
      out = [...named].filter(t => ![...h.ancestors(t)].some(a => named.has(a))).flatMap(fields);
    }
    if (out.length === 0) out = rows.filter(([, field]) => field === 'disjointWith').filter(stated);
    if (out.length === 0) return { map, dropped: byName(new Set(dropped)) };
    const gone = new Set(out.map(([t, field]) => `${t}.${field}`));
    dropped.push(...gone);
    map = Object.fromEntries(Object.entries(map).map(([t, s]) => [t, Object.fromEntries(Object.entries(s).filter(([field]) => !gone.has(`${t}.${field}`)))]));
  }
}

/** What a type inherits from, nearest first: the fewest links away, and by name among those as far away. */
export function orderOf(h, t) {
  const others = new Set(h.others(t)), out = [];
  for (let level = [t]; level.length > 0;) {
    level = byName(new Set(level.flatMap(x => [...h.targets(x, 'subTypeOf'), ...h.alike(x)]).filter(x => others.has(x) && !out.includes(x))));
    out.push(...level);
  }
  return out;
}

/** The schema a type is held to: its own definition and those it inherits, all of them at once. For a `map` without a contradiction. */
export function foldedOf(map, h, t) {
  const order = orderOf(h, t), own = map[t];
  if (order.length === 0) return own;
  const chain = [t, ...order];
  const properties = {};
  for (const p of new Set(chain.flatMap(x => Object.keys(propsOf(map[x]))))) {
    const all = chain.filter(x => declares(map[x], p)).map(x => propsOf(map[x])[p]);
    const said = (field) => all.map(d => d[field]).filter(v => v !== undefined);
    const folded = {};
    for (const field of new Set(all.flatMap(d => Object.keys(d)))) if (said(field).length > 0) [folded[field]] = said(field);
    for (const field of ['description', 'renamedFrom']) if (!declares(own, p) || propsOf(own)[p][field] === undefined) delete folded[field];
    // `required: false` asks for nothing, as leaving it out does.
    if (said('required').includes(true)) folded.required = true; else delete folded.required;
    if (said('enum').length > 0) folded.enum = said('enum')[0].filter(v => said('enum').every(list => list.includes(v)));
    if (said('minimum').length > 0) folded.minimum = Math.max(...said('minimum'));
    if (said('maximum').length > 0) folded.maximum = Math.min(...said('maximum'));
    properties[p] = { folded, alsoPatterns: [...new Set(said('pattern'))].slice(1) };
  }
  const rules = Object.fromEntries(chain.flatMap(x => Object.entries(map[x].rules ?? {}).map(([name, r]) => [x === t ? name : `${x}.${name}`, r])));
  const pattern = chain.map(x => map[x].namingPattern).find(v => v !== undefined);
  return { own, properties, rules, ...(pattern === undefined ? {} : { namingPattern: pattern }) };
}

/** What one declaration of a type adds to the size of each type that inherits it: the property and each of its allowed values, or the rule. */
const definitionsIn = (s) => Object.keys(s.rules ?? {}).length + count(Object.values(propsOf(s)), p => 1 + (p.enum?.length ?? 0));

/**
 * The size of a hierarchy: one for each thing its types take from one another, and for each step that a schema can ask for without taking more. The seven
 * sentences of the guide (`docs/integration-guide/06i-type-relations.md`), in their order.
 */
export function sizeOf(map, elsewhere = []) {
  const h = hierarchyOf(map, readerWithout(malformed(map, elsewhere)));
  let size = 0;
  for (const t of h.names) {
    const others = h.others(t);
    // 1. Each type it inherits from. 2. Each definition those declare. 3. Each relation those are joined by.
    size += others.length + count(others, x => definitionsIn(map[x])) + count(others, x => h.targets(x, 'subTypeOf').length + h.alike(x).length);
    // 4. Each pair of inherited declarations of one property that are not all alike and do not all come through one parent, and each value of the shorter list.
    //    Two empty lists are written alike and still contradict: neither allows a value.
    for (const p of new Set(others.flatMap(x => Object.keys(propsOf(map[x]))))) {
      const said = others.filter(x => declares(map[x], p));
      const alike = new Set(said.map(x => { const { type, carries, enum: list } = propsOf(map[x])[p]; return JSON.stringify([type ?? null, carries ?? null, list ?? null]); })).size === 1;
      const empty = propsOf(map[said[0]])[p].enum?.length === 0;
      if ((alike && !empty) || h.parentGroups(t).some(g => said.every(x => h.chain(g).has(x)))) continue;
      const lengths = said.map(x => propsOf(map[x])[p].enum?.length ?? 0);
      lengths.forEach((a, i) => lengths.slice(i + 1).forEach(b => { size += 1 + Math.min(a, b); }));
    }
    // 7. Each disjointness: the types below the one of the two that has fewer below it, those two with their equivalents among them.
    for (const d of h.targets(t, 'disjointWith')) size += Math.min(...[t, d].map(x => h.names.filter(y => h.chain(y).has(x)).length));
  }
  // 5. Each parent of a group that has several, and the groups above it.
  for (const t of h.names.filter(x => byName(h.group(x))[0] === x)) {
    const parents = h.parentGroups(t);
    if (parents.length > 1) size += count(parents, g => 1 + new Set([...h.ancestors(g)].map(a => byName(h.group(a))[0])).size);
  }
  return size;
}
