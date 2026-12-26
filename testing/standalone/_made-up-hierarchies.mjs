/**
 * Made-up schemas for the tests of a type hierarchy: small ones drawn at random, and shapes of any size.
 *
 * ## What it prevents
 *
 * A hierarchy is right for the schemas somebody thought of and wrong for the one nobody did, and it is quick for a tree and slow for a chain, a ring or a
 * crowd of equivalents. So the meaning is tested over thousands of drawn schemas (`madeUp`) and the cost over shapes that each ask for one kind of work.
 *
 * The generator is mulberry32 with `Math.imul`: a product of two plain numbers leaves the exact range of a double and repeats itself after a few hundred
 * schemas, which looks like thousands of cases and is not.
 */
export const random = (seed) => () => {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** The same types with their keys in the opposite order. */
export const turned = (map) => Object.fromEntries(Object.entries(map).reverse());

const NAMES = ['Animal', 'cat', 'Dog', 'dog', 'Zebra', 'ähre', 'A', 'B', 'constructor', 'toString', 'Lion', 'x1'];
const VALUES = ['1', '2', '3', '4', 5];

function aProperty(r, calm) {
  const p = {};
  if (r() < 0.75) p.type = calm || r() < 0.65 ? 'string' : 'number';
  if (r() < 0.35) p.enum = calm ? VALUES.slice(0, 3 + Math.floor(r() * 2)) : VALUES.filter(() => r() < 0.6);
  if (p.enum?.length === 0) delete p.enum;
  if (r() < 0.3) p.pattern = ['^a', 'b$', '^c'][Math.floor(r() * 3)];
  if (r() < 0.2) p.minimum = Math.floor(r() * 5);
  if (r() < 0.2) p.maximum = 5 + Math.floor(r() * 5);
  if (r() < 0.25) p.required = r() < 0.8;
  if (r() < 0.1) p.carries = { unit: calm || r() < 0.5 ? 'm' : 'kg' };
  if (r() < 0.15) p.description = 'words';
  if (r() < 0.1) p.renamedFrom = ['before'];
  if (r() < 0.1) p.default = '1';
  return p;
}

/** One kind's types, two to ten of them, drawn with `r`: two in five mostly agree (a tree, one meaning for each property), the rest contradict often. */
export function madeUp(r) {
  const n = 2 + Math.floor(r() * 9), calm = r() < 0.4;
  const names = NAMES.map(name => [r(), name]).sort(([a], [b]) => a - b).slice(0, n).map(([, name]) => name);
  const earlier = (i) => names[Math.floor(r() * (calm || r() < 0.85 ? Math.max(1, i) : n))];
  const some = (i, more) => { const out = new Set([earlier(i)]); while (r() < more) out.add(earlier(i)); if (!calm && r() < 0.04) out.add(r() < 0.5 ? 'Nowhere' : 'Elsewhere'); return [...out]; };
  return Object.fromEntries(names.map((name, i) => {
    const s = {};
    if (i > 0 && r() < 0.7) s.subTypeOf = some(i, 0.35);
    if (r() < (calm ? 0.04 : 0.14)) s.equivalentTo = some(i, 0.1);
    if (r() < (calm ? 0.03 : 0.14)) s.disjointWith = some(i, 0.2);
    const properties = Object.fromEntries(['p', 'q', 'toString'].filter(() => r() < 0.35).map(p => [p, aProperty(r, calm)]));
    if (Object.keys(properties).length > 0) s.propertySchemas = properties;
    if (r() < 0.12) s.namingPattern = '^n';
    if (r() < 0.1) s.rules = { r1: { when: 'true' }, ...(r() < 0.3 ? { r2: { when: 'false' } } : {}) };
    if (r() < 0.1) s.description = 'a type';
    return [name, s];
  }));
}

const many = (n, make) => Object.fromEntries(Array.from({ length: n }, (_, i) => make(i)));

/** `n` types one below the other; `more(i)` is what the type at depth `i` declares besides. */
export const chain = (n, more = () => ({})) => many(n, i => [`t${i}`, { ...(i === 0 ? {} : { subTypeOf: [`t${i - 1}`] }), ...more(i) }]);
/** `n` types that lie below one another in a circle. */
export const ring = (n) => many(n, i => [`t${i}`, { subTypeOf: [`t${(i + 1) % n}`] }]);
/** `n` types that are all equivalent; each names up to `each` of those before it. */
export const alike = (n, each = 32) => many(n, i => [`t${i}`, i === 0 ? {} : { equivalentTo: Array.from({ length: Math.min(i, each) }, (_, k) => `t${i - 1 - k}`) }]);
/** The most names a relation may list. */
const LISTED_MAX = 32;
/** `n` types named after `mark`, each with what `more(i)` declares, and below them types that each name as many of them as a list may hold, down to one, `<mark>last`. */
export function gathered(mark, n, more) {
  const map = many(n, i => [`${mark}${i}`, more(i)]);
  for (let level = Object.keys(map), depth = 0; level.length > 1; depth += 1) {
    const parts = Array.from({ length: Math.ceil(level.length / LISTED_MAX) }, (_, k) => level.slice(k * LISTED_MAX, (k + 1) * LISTED_MAX));
    level = parts.map((names, k) => { const name = parts.length === 1 ? `${mark}last` : `${mark}_${depth}_${k}`; map[name] = { subTypeOf: names }; return name; });
  }
  return map;
}
/** `n` types of one property each, so a type `more` lists as a parent brings something to inherit. */
export const withProperty = (map, propertyOf) => Object.fromEntries(Object.entries(map).map(([t, s], i) => [t, { ...s, propertySchemas: propertyOf(i) }]));

/**
 * A class tree as a published ontology has one: `n` types in `depth` levels, each below one to `parents` types of the level above it (`parents` may be a
 * fraction: its mean), with about `props` properties of its own.
 */
export function ontology({ n, depth, parents, props = 0, seed = 7 }) {
  const r = random(seed), levels = [];
  return many(n, i => {
    // Each level is larger than the one above it, up to the middle of the tree, and smaller again below, as a class tree is.
    const at = i < depth ? i : 1 + Math.floor(((r() + r()) / 2) * (depth - 1));
    const upper = levels[at - 1] ?? [];
    const own = 1 + Math.floor(r() * (2 * parents - 1));
    const s = {};
    if (upper.length > 0) s.subTypeOf = [...new Set(Array.from({ length: own }, () => upper[Math.floor(r() * upper.length)]))];
    const declared = Math.round(r() * 2 * props);
    if (declared > 0) s.propertySchemas = many(declared, k => [`p${i}_${k}`, { type: 'string' }]);
    (levels[at] ??= []).push(`t${i}`);
    return [`t${i}`, s];
  });
}
