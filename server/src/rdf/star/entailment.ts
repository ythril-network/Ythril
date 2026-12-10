/**
 * The star path over a schema that entails statements (Q-961 rebased over bundle-277, Q-1099): which patterns of a plan the snapshot answers as
 * the query door's entailing reading does, and which it hands to that reading.
 *
 * ## The question it answers
 *
 * The SPARQL door reads a member's statements through `entailingQuadSource` (`../entailing-quad-source.ts`): an edge label also matches its inverse
 * name and a symmetric label's other end, `?x a C` also matches C's sub-types and equivalents, `<x> a ?c` also answers the super-types. The star door
 * answers before that source is opened, from the stored statements, so a plan with a pattern that entails must not be answered from them as it is.
 * {@link entailedPlan} asks, for every pattern of the plan, the one decision the entailing source asks (`patternEntails`), and then:
 *
 * - **A pattern that entails nothing** stays as it is.
 * - **A type pattern with a constant object** (`?x a <C>`, a star pattern, a hop with a constant object, an anchored gate, in the required patterns
 *   or an OPTIONAL group) is answered by the snapshot as the OR of the postings of the types it matches, each record once: the plan's pattern gets
 *   `matched`, the addresses `matchedTypeIris` names, so the types the plan reads are the types the entailing source reads. A type that matches more
 *   than `ENTAILED_PATTERNS_MAX` types is handed on: the entailing source refuses it too-large, and the star path must not answer what it refuses.
 * - **Any other pattern that entails** (an edge label with another spelling, `sameAs` and `differentFrom` included, a type pattern with an unbound
 *   object) is handed on: the plan is `null`, and the existing engine answers the query through the entailing source.
 *
 * A SPARQL view's CONSTRUCT reads the stored form (`sparql-answer.ts`) and its query is refused by the router, so it is never asked here.
 *
 * ## What it prevents
 *
 * - **A star answer that holds fewer rows than the door's.** The decision is the entailing source's own, imported, so a rule it learns is a rule
 *   the star path hands on until this module answers it.
 * - **A record answered twice.** A record that holds two of the matched types is one row (`copiesOf`), as the entailing source answers each
 *   entailed statement once.
 */
import { DataFactory } from 'n3';
import { matchedTypeIris, patternEntails } from '../entailing-quad-source.js';
import type { PatternSlot } from '../quad-candidates.js';
import type { RdfMember } from '../rdf-members.js';
import { STANDARD_PREFIXES } from '../ythril-vocabulary.js';
import type { PlanBranch, PlanPattern, PlanTerm, StarPlan } from './plan.js';

const RDF_TYPE = `${STANDARD_PREFIXES['rdf']!}type`;

/** A plan term as the slot the entailing source's decision reads: unbound for a variable. */
function slotOf(t: PlanTerm): PatternSlot {
  if (t.kind === 'var') return undefined;
  if (t.kind === 'iri') return DataFactory.namedNode(t.value);
  return DataFactory.literal(t.value, t.language !== '' ? t.language : DataFactory.namedNode(t.datatype));
}

/** `pat` as the snapshot answers it, or `null` when only the existing engine answers it. */
function entailedPattern(member: RdfMember, pat: PlanPattern): PlanPattern | null {
  const [s, p, o] = [slotOf(pat.subject), DataFactory.namedNode(pat.predicate), slotOf(pat.object)];
  if (!patternEntails(member, s, p, o)) return pat;
  if (pat.predicate !== RDF_TYPE || pat.object.kind !== 'iri') return null;
  const matched = matchedTypeIris(member, o);
  return matched === null || matched === 'too-many' ? null : { ...pat, matched };
}

/**
 * `plan` with each of its type patterns that entails marked with the types it matches, or `null` when a pattern entails what the snapshot does not
 * answer. A plan no pattern of which entails is returned as it is (the same object).
 */
export function entailedPlan(plan: StarPlan, member: RdfMember): StarPlan | null {
  let changed = false;
  const branches: PlanBranch[] = [];
  for (const b of plan.branches) {
    // The router's index into `patterns` (a pushed filter names its pattern by it) holds: the same positions, a pattern replaced by its marked copy.
    const patterns: PlanPattern[] = [];
    for (const pat of b.patterns) {
      const next = entailedPattern(member, pat);
      if (next === null) return null;
      if (next !== pat) changed = true;
      patterns.push(next);
    }
    const optionals: PlanPattern[][] = [];
    for (const group of b.optionals) {
      const next: PlanPattern[] = [];
      for (const pat of group) {
        const marked = entailedPattern(member, pat);
        if (marked === null) return null;
        if (marked !== pat) changed = true;
        next.push(marked);
      }
      optionals.push(next);
    }
    branches.push({ ...b, patterns, optionals });
  }
  return changed ? { ...plan, branches } : plan;
}
