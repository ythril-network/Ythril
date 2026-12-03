/**
 * A star plan never loses a pattern, an OPTIONAL group or a filter of its query (Q-961, slice S3; contract rows 1 and 4:
 * `server/src/rdf/star/plan.ts`, `starPlanOf`).
 *
 * ## The rule
 *
 * Put back together, the plan holds exactly what the query held: every triple pattern (required, anchored, hop) under its branch, every
 * OPTIONAL group with its patterns, and every top-level filter conjunct, pushed or kept. A router that dropped a kept filter would answer
 * rows the query excludes; one that dropped an OPTIONAL would answer rows without its columns. The reason a filter is kept can change; that
 * it is there cannot.
 *
 * The property: three hundred star queries drawn from a fixed seed (so a failure repeats) over the shapes the router accepts, one to three
 * UNION branches each; each branch has star patterns with variable, IRI and literal objects, an anchored pattern joined to a star pattern,
 * a leaf hop, up to two OPTIONAL groups, and up to three filters of nine kinds (pushable comparisons either way round, `!=`, `bound`, `regex`,
 * a disjunction, two variables, a language test), written as separate FILTERs or as one conjunction. The expectation is recorded by the
 * generator while it writes the text, never read back from the router. A second property draws three hundred more from another seed with
 * the S10 shapes beside those: a hop with an IRI or a literal object, an anchored pattern with a constant object, an anchored variable
 * that is projected, and an anchored pattern whose object is the star variable. Every draw must be accepted, and the plan's patterns, groups and
 * filter expressions must equal the generator's record, branch by branch. The comparison is itself shown to fail on a plan with a filter,
 * an OPTIONAL group or a pattern removed.
 *
 * ## Seen red
 *
 * On cf6eb620a (no router): every case fails at the import of `server/dist/rdf/star/plan.js` (ERR_MODULE_NOT_FOUND). The S10 property
 * (a second seed drawing constant hop objects, gates, projected anchored variables and anchored star variables too), on 544b1990c: its
 * first draw holding one of them fails at `draw <n> was refused`.
 *
 * Run: npm run build:server, then node --test testing/standalone/a-star-plan-keeps-every-pattern-optional-and-filter-of-its-query.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { planOf, summary } from './_star-router.mjs';

/** A seeded generator (mulberry32): the same seed gives the same draws. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SHORT = [['http://e/', ':'], ['http://www.w3.org/2001/XMLSchema#', 'xsd:']];
const short = (iri) => {
  const hit = SHORT.find(([ns]) => iri.startsWith(ns));
  return hit ? hit[1] + iri.slice(hit[0].length) : `<${iri}>`;
};

/** An algebra expression as canonical text: `>(?v,"5"^^xsd:integer)`. The generator writes the same text for the filter it generated. */
function exprText(e) {
  if (e.subType === 'term') {
    const t = e.term;
    if (t.termType === 'Variable') return `?${t.value}`;
    if (t.termType === 'NamedNode') return short(t.value);
    return t.language ? `"${t.value}"@${t.language}` : `"${t.value}"^^${short(t.datatype.value)}`;
  }
  assert.equal(e.subType, 'operator', `an expression of kind ${e.subType}`);
  return `${e.operator}(${e.args.map(exprText).join(',')})`;
}

const int = (n) => `"${n}"^^xsd:integer`;

/** One generated query: its text and, branch by branch, what the plan must hold. */
function draw(rand, extra = false) {
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const chance = (p) => rand() < p;
  const nBranches = pick([1, 1, 1, 2, 3]);
  const branches = [];
  const projected = ['?s'];
  let orderVar = null;
  for (let b = 0; b < nBranches; b++) {
    const rec = { patterns: [], optionals: [], filters: [] };
    const lines = [];
    const vars = [];
    const star = (p, o, objectIsVar) => {
      lines.push(`?s ${p} ${o}`);
      rec.patterns.push(`star ?s ${p} ${o}`);
      if (objectIsVar) vars.push(o);
    };
    const nStar = 1 + Math.floor(rand() * 4);
    for (let i = 0; i < nStar; i++) {
      const p = `:p${Math.floor(rand() * 6)}`;
      const kind = rand();
      if (kind < 0.55) {
        const v = i > 0 && chance(0.2) ? vars[vars.length - 1] ?? `?v${b}${i}` : `?v${b}${i}`;
        star(p, v, true);
        if (chance(0.4)) projected.push(v);
        if (orderVar === null && chance(0.3)) orderVar = v;
      } else if (kind < 0.8) star(p, `:c${Math.floor(rand() * 4)}`, false);
      else star(p, int(Math.floor(rand() * 50)), false);
    }
    if (chance(0.3)) {
      const a = `?a${b}`;
      lines.push(`:A :pa ${a}`);
      rec.patterns.push(`anchored :A :pa ${a}`);
      star(':pq', a, true);
      vars.push(a);
    }
    if (chance(0.3)) {
      const h = `?h${b}`;
      const leaf = `?l${b}`;
      star(':ph', h, false);
      lines.push(`${h} :pl ${leaf}`);
      rec.patterns.push(`hop ${h} :pl ${leaf}`);
      vars.push(leaf);
      if (chance(0.5)) projected.push(leaf);
    }
    // The S10 shapes, drawn only by the second property (so the first one's draws stay what they were): a hop with an IRI or a literal
    // object, an anchored pattern with a constant object (a gate), an anchored variable projected, and the star variable anchored.
    if (extra) {
      if (chance(0.5)) {
        const k = `?k${b}`;
        const o = chance(0.5) ? `:hk${Math.floor(rand() * 4)}` : int(Math.floor(rand() * 9));
        star(':pk', k, false);
        lines.push(`${k} :pc ${o}`);
        rec.patterns.push(`hop ${k} :pc ${o}`);
      }
      if (chance(0.4)) {
        const o = chance(0.5) ? `:gk${Math.floor(rand() * 3)}` : int(Math.floor(rand() * 9));
        lines.push(`:G :pg ${o}`);
        rec.patterns.push(`anchored :G :pg ${o}`);
      }
      if (chance(0.4)) {
        const a = `?x${b}`;
        lines.push(`:B :px ${a}`);
        rec.patterns.push(`anchored :B :px ${a}`);
        star(':py', a, true);
        projected.push(a);
      }
      if (chance(0.3)) {
        lines.push(':U :alum ?s');
        rec.patterns.push('anchored :U :alum ?s');
      }
    }
    const optionals = [];
    const nOpt = Math.floor(rand() * 3);
    for (let g = 0; g < nOpt; g++) {
      const group = [];
      const texts = [];
      const nIn = 1 + Math.floor(rand() * 2);
      for (let i = 0; i < nIn; i++) {
        const p = `:o${Math.floor(rand() * 4)}`;
        const o = chance(0.7) ? `?o${b}${g}${i}` : `:k${Math.floor(rand() * 3)}`;
        texts.push(`?s ${p} ${o}`);
        group.push(`star ?s ${p} ${o}`);
        if (o.startsWith('?')) vars.push(o);
      }
      optionals.push(`OPTIONAL { ${texts.join(' . ')} }`);
      rec.optionals.push(group);
    }
    const anyVar = () => (vars.length === 0 ? '?s' : pick(vars));
    const menu = [
      () => { const v = anyVar(), op = pick(['<', '<=', '>', '>=', '=']), n = Math.floor(rand() * 100); return [`${v} ${op} ${n}`, `${op}(${v},${int(n)})`]; },
      () => { const v = anyVar(), op = pick(['<', '>']), n = Math.floor(rand() * 100); return [`${n} ${op} ${v}`, `${op}(${int(n)},${v})`]; },
      () => { const v = anyVar(), n = Math.floor(rand() * 100); return [`${v} != ${n}`, `!=(${v},${int(n)})`]; },
      () => { const v = anyVar(); return [`!bound(${v})`, `!(bound(${v}))`]; },
      () => { const v = anyVar(); return [`regex(${v}, "a")`, `regex(${v},"a"^^xsd:string)`]; },
      () => { const v = anyVar(), w = anyVar(); return [`${v} > 1 || ${w} < 9`, `||(>(${v},${int(1)}),<(${w},${int(9)}))`]; },
      () => { const v = anyVar(), w = anyVar(); return [`${v} > ${w}`, `>(${v},${w})`]; },
      () => { const v = anyVar(); return [`langMatches(lang(${v}), "EN")`, `langmatches(lang(${v}),"EN"^^xsd:string)`]; },
      () => { const v = anyVar(), n = Math.floor(rand() * 9); return [`${v} = "2008-06-0${n + 1}T00:00:00"^^xsd:dateTime`, `=(${v},"2008-06-0${n + 1}T00:00:00"^^xsd:dateTime)`]; },
    ];
    const filters = Array.from({ length: Math.floor(rand() * 4) }, () => pick(menu)());
    rec.filters = filters.map(([, key]) => key);
    const filterText = chance(0.5)
      ? filters.map(([text]) => `FILTER(${text})`).join(' ')
      : filters.length === 0 ? '' : `FILTER(${filters.map(([text]) => `(${text})`).join(' && ')})`;
    branches.push({ rec, body: `${lines.join(' . ')} . ${optionals.join(' ')} ${nBranches === 1 ? filterText : ''}`, innerFilter: filterText });
  }
  const group = nBranches === 1 ? branches[0].body
    : branches.map((x) => `{ ${x.body.replace(/\s+$/, '')} ${x.innerFilter} }`).join(' UNION ');
  const distinct = chance(0.4) ? 'DISTINCT ' : '';
  const order = orderVar !== null && chance(0.5) ? ` ORDER BY ${chance(0.5) ? orderVar : `DESC(${orderVar})`}${chance(0.7) ? ` LIMIT ${1 + Math.floor(rand() * 20)}` : ''}` : '';
  const slice = order === '' && chance(0.3) ? ` OFFSET ${Math.floor(rand() * 5)} LIMIT ${1 + Math.floor(rand() * 9)}` : '';
  return { text: `SELECT ${distinct}${[...new Set(projected)].join(' ')} WHERE { ${group} }${order}${slice}`, branches: branches.map((x) => x.rec) };
}

/** What the plan holds minus what the generator recorded, as a list of differences (empty: equal). */
function differences(plan, expected) {
  const out = [];
  const got = summary(plan, exprText);
  if (got.branches.length !== expected.length) return [`${got.branches.length} branches, expected ${expected.length}`];
  const sorted = (xs) => [...xs].sort();
  const keyOf = (f) => f.slice(f.indexOf(' | ') + 3);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const groups = (gs) => sorted(gs.map((g) => sorted(g).join(' ; ')));
  // The draws put no filter over a UNION, so the plan's own list of those is empty.
  if (got.filters.length !== 0) out.push(`filters over the whole query: ${JSON.stringify(got.filters)}`);
  expected.forEach((want, i) => {
    const have = got.branches[i];
    if (!same(sorted(have.patterns), sorted(want.patterns))) out.push(`branch ${i} patterns: ${JSON.stringify(have.patterns)} vs ${JSON.stringify(want.patterns)}`);
    if (!same(groups(have.optionals), groups(want.optionals))) out.push(`branch ${i} OPTIONAL groups: ${JSON.stringify(have.optionals)} vs ${JSON.stringify(want.optionals)}`);
    if (!same(sorted(have.filters.map(keyOf)), sorted(want.filters))) out.push(`branch ${i} filters: ${JSON.stringify(have.filters)} vs ${JSON.stringify(want.filters)}`);
  });
  return out;
}

const DRAWS = 300;

describe('a star plan keeps every pattern, OPTIONAL group and filter of its query', () => {
  it(`${DRAWS} drawn star queries are accepted and their plans hold what the generator wrote`, async () => {
    const rand = seeded(961_003);
    let withOptional = 0;
    let withFilter = 0;
    let withUnion = 0;
    let withAnchored = 0;
    let withHop = 0;
    for (let n = 0; n < DRAWS; n++) {
      const q = draw(rand);
      const got = await planOf(q.text);
      assert.ok('plan' in got, `draw ${n} was refused (${JSON.stringify(got)}): ${q.text}`);
      assert.deepEqual(differences(got.plan, q.branches), [], `draw ${n}: ${q.text}`);
      withOptional += q.branches.some((b) => b.optionals.length > 0) ? 1 : 0;
      withFilter += q.branches.some((b) => b.filters.length > 0) ? 1 : 0;
      withUnion += q.branches.length > 1 ? 1 : 0;
      withAnchored += q.branches.some((b) => b.patterns.some((p) => p.startsWith('anchored'))) ? 1 : 0;
      withHop += q.branches.some((b) => b.patterns.some((p) => p.startsWith('hop'))) ? 1 : 0;
    }
    // A floor, so a generator that stopped drawing a shape is not a clean run.
    for (const [name, count] of Object.entries({ withOptional, withFilter, withUnion, withAnchored, withHop })) assert.ok(count >= 30, `${name}: ${count} of ${DRAWS}`);
  });

  it(`${DRAWS} drawn queries with the S10 shapes (constant hop objects, gates, projected and star anchored variables) keep every pattern`, async () => {
    const rand = seeded(961_010);
    const seen = { hopConstant: 0, gate: 0, anchoredProjected: 0, anchoredStar: 0 };
    for (let n = 0; n < DRAWS; n++) {
      const q = draw(rand, true);
      const got = await planOf(q.text);
      assert.ok('plan' in got, `draw ${n} was refused (${JSON.stringify(got)}): ${q.text}`);
      assert.deepEqual(differences(got.plan, q.branches), [], `draw ${n}: ${q.text}`);
      const pats = q.branches.flatMap((b) => b.patterns);
      seen.hopConstant += pats.some((p) => p.startsWith('hop ?k')) ? 1 : 0;
      seen.gate += pats.some((p) => p.startsWith('anchored :G')) ? 1 : 0;
      seen.anchoredProjected += pats.some((p) => p.startsWith('anchored :B')) ? 1 : 0;
      seen.anchoredStar += pats.some((p) => p.startsWith('anchored :U')) ? 1 : 0;
    }
    for (const [name, count] of Object.entries(seen)) assert.ok(count >= 30, `${name}: ${count} of ${DRAWS}`);
  });

  it('the comparison fails on a plan with a filter, an OPTIONAL group or a pattern removed', async () => {
    const rand = seeded(7);
    let tried = 0;
    while (tried < 3) {
      const q = draw(rand);
      if (q.branches.length !== 1 || q.branches[0].filters.length === 0 || q.branches[0].optionals.length === 0 || q.branches[0].patterns.length < 2) continue;
      tried++;
      const { plan } = await planOf(q.text);
      assert.deepEqual(differences(plan, q.branches), []);
      const noFilter = structuredClone(plan);
      noFilter.branches[0].filters.pop();
      assert.notDeepEqual(differences(noFilter, q.branches), [], 'a dropped filter goes unseen');
      const noOptional = structuredClone(plan);
      noOptional.branches[0].optionals.pop();
      assert.notDeepEqual(differences(noOptional, q.branches), [], 'a dropped OPTIONAL goes unseen');
      const noPattern = structuredClone(plan);
      noPattern.branches[0].patterns.pop();
      assert.notDeepEqual(differences(noPattern, q.branches), [], 'a dropped pattern goes unseen');
    }
  });
});
