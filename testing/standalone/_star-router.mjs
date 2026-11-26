/**
 * What the star router's specs share (Q-961, slice S3): the router and the engine's own parser, loaded from the built server, and one plain
 * reading of a plan that a spec compares with a table written by hand.
 *
 * `planOf(text)` parses `text` with the engine's parser (the one the query door runs, `checkSparqlAlgebra`) and asks the router; it never
 * calls the router on anything the door would not hand it. `summary(plan)` turns a plan into strings (`star ?s :a ?l`, `push ?l > 5 numeric`),
 * so a table row says what the plan holds in words and not in the plan's own field names.
 */
import assert from 'node:assert/strict';

const router = await import('../../server/dist/rdf/star/plan.js');
const engine = await import('../../server/dist/rdf/sparql-engine.js');

export const { starPlanOf, STAR_REFUSALS } = router;
export const PROLOGUE = 'PREFIX : <http://e/>\nPREFIX xsd: <http://www.w3.org/2001/XMLSchema#>\nPREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>\n';
export const ONE_MEMBER = Object.freeze({ members: 1, constructView: false });

/** The algebra the query door hands the router: parsed once by the engine's parser, with the protocol's dataset when one is named. */
export async function algebraOf(text, dataset = {}) {
  const checked = await engine.checkSparqlAlgebra(text, dataset);
  assert.ok('algebra' in checked, `the engine's parser refused the query: ${JSON.stringify(checked)}`);
  return checked.algebra;
}

/** The router's answer for `text`, with the prologue the table rows share put in front. */
export async function planOf(text, context = ONE_MEMBER, dataset = {}) {
  return starPlanOf(await algebraOf(PROLOGUE + text, dataset), context);
}

/** Freezes `x` and everything under it: a router that changes the algebra it is given throws on its first write. */
export function deepFreeze(x) {
  if (x !== null && typeof x === 'object' && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x)) deepFreeze(v);
  }
  return x;
}

const SHORT = [['http://e/', ':'], ['http://www.w3.org/2001/XMLSchema#', 'xsd:'], ['http://www.w3.org/1999/02/22-rdf-syntax-ns#', 'rdf:']];
const short = (iri) => {
  const hit = SHORT.find(([ns]) => iri.startsWith(ns));
  return hit ? hit[1] + iri.slice(hit[0].length) : `<${iri}>`;
};

/** One term of a plan, as a query writes it. */
export function termText(t) {
  if (t.kind === 'var') return `?${t.name}`;
  if (t.kind === 'iri') return short(t.value);
  return t.language ? `"${t.value}"@${t.language}` : `"${t.value}"^^${short(t.datatype)}`;
}

const patternText = (p) => `${p.kind} ${termText(p.subject)} ${short(p.predicate)} ${termText(p.object)}`;

/** A filter as the plan holds it: `push ?l > 5^^xsd:integer numeric @0` or `keep not-a-comparison`, with the expression's text after `|` when asked. */
export function filterText(f, exprText) {
  const how = f.pushed
    ? `push ?${f.pushed.variable} ${f.pushed.op} ${f.pushed.value.value}^^${short(f.pushed.value.datatype)} ${f.pushed.column} @${f.pushed.pattern}`
    : `keep ${f.kept}`;
  return exprText ? `${how} | ${exprText(f.expression)}` : how;
}

/** The plan as one object of strings: what a table row states. `exprText` adds each filter's expression text (the property spec). */
export function summary(plan, exprText) {
  const uses = (p) => [p.uses.posting && 'posting', p.uses.forward && 'forward', p.uses.column && `${p.uses.column}-column`, p.uses.rank && 'rank'].filter(Boolean).join('+');
  return {
    form: plan.form,
    variables: plan.variables,
    distinct: plan.distinct,
    offset: plan.offset,
    limit: plan.limit,
    star: plan.star,
    branches: plan.branches.map((b) => ({
      patterns: b.patterns.map(patternText),
      uses: b.patterns.map(uses),
      optionals: b.optionals.map((g) => g.map(patternText)),
      filters: b.filters.map((f) => filterText(f, exprText)),
    })),
    filters: plan.filters.map((f) => filterText(f, exprText)),
    order: plan.order === null ? null : {
      mode: plan.order.mode,
      keys: plan.order.keys.map((k) => `${k.descending ? 'desc ' : ''}${k.variable === null ? 'expression' : `?${k.variable}`}`),
      ...(plan.order.rank ? { rank: short(plan.order.rank.predicate) } : {}),
    },
  };
}
