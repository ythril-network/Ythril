/**
 * owl:AllDisjointClasses with owl:members reads as the pairwise owl:disjointWith claims it means, each on the code-point-earlier member
 * (bundle-277, Q-776; design F12, amendments A8, A14; OWL 2 Mapping to RDF Graphs, DisjointClasses of more than two classes).
 *
 * ## The rule
 *
 * - Every pair of distinct members is one disjointWith claim, held by the member whose IRI is first in code-point order, read as
 *   readRelation reads an owl:disjointWith: to a class the file declares, under the name the file gives it.
 * - A member that is no class the file declares, a one-member list and a member listed twice are each named, never guessed at and never
 *   left outside.
 * - Members per node and pairs per file are capped (ALL_DISJOINT_MEMBERS_MAX, ALL_DISJOINT_PAIRS_MAX in schema-from-rdf-owl.ts): at the cap
 *   the node is read, past it the excess is named too-large.
 *
 * ## Seen red
 *
 * Expected on 05fb57eb7: the node is no declaration the reader takes; its statements are counted outside (probe p2: notTaken 0, outside 8),
 * so no type holds a disjointWith and the caps are not exported.
 *
 * Run: node --test testing/standalone/owl-all-disjoint-classes-reads-as-pairwise.test.js (after the server and schema builds)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { read, Q, N, I, LIT, LIST, ex } from './_schema-from-rdf-doors.mjs';

const owlModule = await import('../../server/dist/rdf/schema-from-rdf-owl.js').catch(() => ({}));

const classes = (...names) => names.map(n => Q(ex(n), 'rdf:type', 'owl:Class'));
const allDisjoint = (node, members) => [Q(N(node), 'rdf:type', 'owl:AllDisjointClasses'), Q(N(node), 'owl:members', LIST(...members))];
const disjointOf = (answer, type) => [...(answer.typeSchemas.entity?.[type]?.disjointWith ?? [])].sort();
const namedAbout = (answer, node) => answer.notTaken.filter(n => n.subject === `_:${node}`);
const tooLarge = (answer) => answer.notTaken.filter(n => n.why === 'too-large');

/** The caps, or a failing assertion naming what is missing. */
function caps() {
  const { ALL_DISJOINT_MEMBERS_MAX: members, ALL_DISJOINT_PAIRS_MAX: pairs } = owlModule;
  assert.ok(Number.isInteger(members) && members >= 2, 'ALL_DISJOINT_MEMBERS_MAX is not exported by server/src/rdf/schema-from-rdf-owl.ts');
  assert.ok(Number.isInteger(pairs) && pairs >= 1, 'ALL_DISJOINT_PAIRS_MAX is not exported by server/src/rdf/schema-from-rdf-owl.ts');
  return { members, pairs };
}

describe('owl:AllDisjointClasses reads as pairwise disjointWith', () => {
  it('three members are three claims, each on the code-point-earlier member, whatever order the list gives', () => {
    const answer = read([...classes('Cc', 'Aa', 'Bb'), ...allDisjoint('all', [I(ex('Cc')), I(ex('Aa')), I(ex('Bb'))])], { from: ['declared'] });
    assert.deepEqual(answer.refusals, []);
    assert.deepEqual(disjointOf(answer, 'Aa'), ['Bb', 'Cc'], `Aa holds no disjointWith from the AllDisjointClasses node: ${JSON.stringify(answer.typeSchemas.entity)}`);
    assert.deepEqual(disjointOf(answer, 'Bb'), ['Cc']);
    assert.deepEqual(disjointOf(answer, 'Cc'), [], 'a claim was put on the code-point-later member');
    assert.equal(answer.counts.outside, 0, 'a statement of the node was left outside');
  });

  it('a one-member list is named, and states no claim', () => {
    const answer = read([...classes('Aa', 'Bb'), ...allDisjoint('one', [I(ex('Aa'))])], { from: ['declared'] });
    assert.deepEqual(answer.refusals, []);
    assert.deepEqual(disjointOf(answer, 'Aa'), []);
    assert.ok(namedAbout(answer, 'one').length >= 1, `the one-member list is not named: ${JSON.stringify(answer.notTaken)}`);
    assert.equal(answer.counts.outside, 0, 'a statement of the node was left outside');
  });

  it('a member listed twice is named, and no type is disjoint with itself', () => {
    const answer = read([...classes('Aa', 'Bb'), ...allDisjoint('twice', [I(ex('Aa')), I(ex('Aa')), I(ex('Bb'))])], { from: ['declared'] });
    assert.deepEqual(answer.refusals, []);
    for (const t of ['Aa', 'Bb']) assert.ok(!disjointOf(answer, t).includes(t), `${t} is disjoint with itself`);
    assert.ok(namedAbout(answer, 'twice').length >= 1, `the duplicate member is not named: ${JSON.stringify(answer.notTaken)}`);
    assert.equal(answer.counts.outside, 0, 'a statement of the node was left outside');
  });

  for (const [what, member] of [['a class the file does not declare', I(ex('Elsewhere'))], ['a literal', LIT('Aa')]]) {
    it(`a member that is ${what} is named, never guessed into a type`, () => {
      const answer = read([...classes('Aa', 'Bb'), ...allDisjoint('odd', [I(ex('Aa')), I(ex('Bb')), member])], { from: ['declared'] });
      assert.deepEqual(answer.refusals, []);
      assert.equal(answer.typeSchemas.entity?.Elsewhere, undefined, 'an undeclared member became a type');
      assert.ok(!disjointOf(answer, 'Aa').includes('Elsewhere'));
      assert.ok(namedAbout(answer, 'odd').length >= 1, `the unreadable member is not named: ${JSON.stringify(answer.notTaken)}`);
      assert.equal(answer.counts.outside, 0, 'a statement of the node was left outside');
    });
  }

  // V8: the class first in code-point order holds one claim per other member, and a type relation lists at most TYPE_RELATION_TARGETS_MAX types, so
  // a node's cap is one more than that limit: a larger cap reads a node whose claims the schema then refuses; a smaller one names a node it could hold.
  it('the members cap is one more than the targets a type relation lists', async () => {
    const { members } = caps();
    const text = await readFile(new URL('../../schema/src/space-meta.ts', import.meta.url), 'utf8');
    const limit = Number(/export const TYPE_RELATION_TARGETS_MAX = (\d+);/.exec(text)?.[1]);
    assert.ok(Number.isInteger(limit), 'TYPE_RELATION_TARGETS_MAX is not a literal in schema/src/space-meta.ts');
    assert.equal(members, limit + 1);
  });

  it('members per node: a node at the cap is read (when its pairs fit), one past it is named too-large', () => {
    const { members, pairs } = caps();
    const names = (n) => Array.from({ length: n }, (_, i) => `M${String(i).padStart(6, '0')}`);
    const at = names(members);
    const atAnswer = read([...classes(...at), ...allDisjoint('at', at.map(n => I(ex(n))))], { from: ['declared'] });
    if ((members * (members - 1)) / 2 <= pairs) {
      assert.deepEqual(tooLarge(atAnswer), [], `a node of ${members} members (the cap) was named too-large`);
      assert.equal(disjointOf(atAnswer, at[0]).length, members - 1, 'the node at the cap was not read whole');
    }
    const past = names(members + 1);
    const pastAnswer = read([...classes(...past), ...allDisjoint('past', past.map(n => I(ex(n))))], { from: ['declared'] });
    assert.ok(tooLarge(pastAnswer).length >= 1, `a node of ${members + 1} members was not named too-large`);
    assert.equal(pastAnswer.counts.outside, 0);
  });

  // R2-2 (final review): the cap counts the classes the node is READ with, not the entries of its list. A foreign member and a repeat build no target, so
  // a node of the cap in classes plus one of each is as large as one of the cap, and is read.
  it('members per node: the cap counts classes read, so a foreign member and a repeat beside a node at the cap do not make it too large', () => {
    const { members } = caps();
    const at = Array.from({ length: members }, (_, i) => `M${String(i).padStart(6, '0')}`);
    const list = [...at.map(n => I(ex(n))), I(ex('Elsewhere')), I(ex(at[1])), LIT('text')];
    const answer = read([...classes(...at), ...allDisjoint('wide', list)], { from: ['declared'] });
    assert.deepEqual(tooLarge(answer), [], `a node of ${members} classes and three entries that are no further class was named too-large`);
    assert.equal(disjointOf(answer, at[0]).length, members - 1, 'the node was not read whole');
    assert.ok(namedAbout(answer, 'wide').some(n => n.why === 'no-owner'), 'the foreign member is not named');
    assert.ok(namedAbout(answer, 'wide').some(n => n.why === 'second-value'), 'the repeated member is not named');
  });

  // V8 (final review, checked; round 3, not disproved): the class first in code-point order of one node may be first in another too. Their targets add
  // up on that class, so the cap per node does not bound them; the node that would give a class more targets than a type relation lists is named
  // too-large whole (06f), and the first node's claims stand. Before round 3 the type the file built held the extra target and the read refused it by
  // the type's name, a whole schema write refused for it (the expectation changed here: the docs, 06f, state the node is named too-large).
  it('two nodes that give one class more targets together than a type relation lists: the second is named too-large, the first is read', () => {
    const { members } = caps();
    const at = Array.from({ length: members }, (_, i) => `M${String(i).padStart(6, '0')}`);
    const extra = 'Zextra';
    const answer = read([...classes(...at, extra), ...allDisjoint('one', at.map(n => I(ex(n)))), ...allDisjoint('two', [I(ex(at[0])), I(ex(extra))])], { from: ['declared'] });
    assert.deepEqual(answer.refusals, [], `the file's types were refused: ${JSON.stringify(answer.refusals).slice(0, 400)}`);
    assert.ok(namedAbout(answer, 'two').some(n => n.why === 'too-large'), 'the second node was not named too-large');
    assert.deepEqual(namedAbout(answer, 'one').filter(n => n.why === 'too-large'), [], 'the first node was named too-large');
    assert.equal(disjointOf(answer, at[0]).length, members - 1, 'the first node was not read whole');
  });

  // R3 V8 (not disproved): the targets a type holds are counted over every node and every owl:disjointWith statement of the file together. A node
  // of the cap in classes beside one owl:disjointWith on the class first in code-point order would give that class one target more than a type
  // relation lists: the node is named too-large (06f), and no type the schema refuses is built, so the write is not refused whole by a type's name.
  it('a node at the cap beside one owl:disjointWith on its first class is named too-large, and no type is refused', () => {
    const { members } = caps();
    const at = Array.from({ length: members }, (_, i) => `M${String(i).padStart(6, '0')}`);
    const answer = read([...classes(...at, 'Zextra'), Q(ex(at[0]), 'owl:disjointWith', I(ex('Zextra'))), ...allDisjoint('wide', at.map(n => I(ex(n))))], { from: ['declared'] });
    assert.deepEqual(answer.refusals, [], `the file's types were refused: ${JSON.stringify(answer.refusals).slice(0, 400)}`);
    assert.ok(tooLarge(answer).length >= 1, 'the node that would give a class more targets than a type relation lists was not named too-large');
    assert.deepEqual(disjointOf(answer, at[0]), ['Zextra'], 'the type holds the one statement of its own and no target of the node');
    assert.equal(answer.counts.outside, 0);
  });

  it('pairs per file: nodes of two members up to the cap are read, one pair past it is named too-large', () => {
    const { pairs } = caps();
    const file = (n) => {
      const quads = [];
      for (let i = 0; i < n; i++) {
        const a = `Pa${String(i).padStart(6, '0')}`;
        const b = `Pb${String(i).padStart(6, '0')}`;
        quads.push(...classes(a, b), ...allDisjoint(`n${i}`, [I(ex(a)), I(ex(b))]));
      }
      return quads;
    };
    const atAnswer = read(file(pairs), { from: ['declared'] });
    assert.deepEqual(tooLarge(atAnswer), [], `a file of ${pairs} pairs (the cap) was named too-large`);
    assert.deepEqual(disjointOf(atAnswer, 'Pa000000'), ['Pb000000']);
    const pastAnswer = read(file(pairs + 1), { from: ['declared'] });
    assert.ok(tooLarge(pastAnswer).length >= 1, `a file of ${pairs + 1} pairs was not named too-large`);
    assert.equal(pastAnswer.counts.outside, 0);
  });
});
