/**
 * The second statement of an edge the same import window inserts is no write of its own, and what it states is kept (bundle-277 final review, H1;
 * `rdf/import-unchanged.ts`).
 *
 * ## The rule
 *
 * - `insertRestatedBy` finds the insert of the same edge id in a window for a converge of an edge, and answers -1 for anything else (an insert, a
 *   converge of another kind or id, a window with no insert of the id).
 * - `foldRestatement` makes the edge the converge's result, which was planned onto the insert: equal fields leave the insert as it is (the same
 *   object); a differing stated field is taken into `doc` and `result`; a content field the converge does not state is never taken, whatever the
 *   planner left in its result, so a plain statement after a statement with details cannot clear the details. What is derived from the content
 *   (the stamp, the converted quantities, the job owed) is the converge's, a stamp it unsets is gone (R3-F3); the insert keeps its time of
 *   making, and the source addresses are the union of the two statements'.
 *
 * - `foldRestatedEdges` folds every later statement of one edge, in the order of the plans, into the first plan that writes it: an insert, or a stored
 *   edge's first converge that changes something. The statements of two edges may interleave. The plan something was folded into is judged again against
 *   the stored record once all the statements are in, so statements that together leave what is stored are no write at all (R12-1, 06f).
 *
 * ## Seen red
 *
 * Expected on b9c14016e: neither function is exported (the module answered the question with the id alone, and a converge with other details counted
 * unchanged).
 *
 * Expected on e6e8ab54b (R12-1): the plan folded into stays marked a write when the statements together leave the stored value (the unit specs that
 * hand the stored record: `unchanged` is `[false, true, true]` where `[true, true, true]` is wanted). The interleaving spec (W12-3) is green there; it
 * pins what the fold already did.
 *
 * Run: node --test testing/standalone/a-converge-onto-an-inserted-edge-folds-the-fields-it-states.test.js (after the server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const unchanged = await import('../../server/dist/rdf/import-unchanged.js').catch(() => ({}));
const fn = (name) => { assert.equal(typeof unchanged[name], 'function', `${name} is not exported by server/src/rdf/import-unchanged.ts`); return unchanged[name]; };

const edge = (op, id, result, doc) => ({ kind: 'edge', op, id, result, ...(doc === undefined ? {} : { doc }) });
const PLAIN = { weight: 1, description: undefined, tags: [], properties: {} };

describe('insertRestatedBy', () => {
  it('a converge of an edge finds the insert of its id, wherever it stands in the window', () => {
    const converge = edge('converge', 'e1', PLAIN);
    assert.equal(fn('insertRestatedBy')(converge, [edge('insert', 'e0', PLAIN), edge('insert', 'e1', PLAIN), converge]), 1);
    assert.equal(fn('insertRestatedBy')(converge, [null, edge('insert', 'e1', PLAIN)]), 1);
  });
  it('an insert, a converge of another kind and a converge with no insert of its id answer -1', () => {
    const insert = edge('insert', 'e1', PLAIN);
    assert.equal(fn('insertRestatedBy')(insert, [insert]), -1);
    assert.equal(fn('insertRestatedBy')({ ...edge('converge', 'e1', PLAIN), kind: 'fact' }, [insert]), -1);
    assert.equal(fn('insertRestatedBy')(edge('converge', 'e2', PLAIN), [insert]), -1);
    assert.equal(fn('insertRestatedBy')(edge('converge', 'e1', PLAIN), [edge('converge', 'e1', PLAIN), null]), -1);
    assert.equal(fn('insertRestatedBy')(edge('converge', 'e1', PLAIN), [{ ...insert, kind: 'fact' }]), -1);
  });
});

describe('foldRestatement', () => {
  const STATED = ['weight', 'description', 'tags', 'properties'];
  it('a converge that states what the insert says leaves the insert as it is', () => {
    const insert = edge('insert', 'e1', { weight: 1, description: 'd', tags: ['t'], properties: { a: 1 } }, { weight: 1, description: 'd', tags: ['t'], properties: { a: 1 } });
    const converge = edge('converge', 'e1', { weight: 1, description: 'd', tags: ['t'], properties: { a: 1 } });
    assert.equal(fn('foldRestatement')(insert, converge, STATED), insert);
  });

  it('a stated field that differs is taken into the insert, its document and its result alike, and the insert given is not changed', () => {
    const insert = edge('insert', 'e1', { weight: 1, description: undefined, tags: [], properties: {} }, { weight: 1, tags: [], properties: {} });
    const converge = edge('converge', 'e1', { weight: 1, description: 'met in Paris', tags: ['paris'], properties: { since: 2001 } });
    const folded = fn('foldRestatement')(insert, converge, ['description', 'tags', 'properties']);
    assert.deepEqual(folded.result, { weight: 1, description: 'met in Paris', tags: ['paris'], properties: { since: 2001 } });
    assert.deepEqual(folded.doc, { weight: 1, description: 'met in Paris', tags: ['paris'], properties: { since: 2001 } });
    assert.equal(insert.result.description, undefined, 'the insert given was edited');
    assert.equal(folded.op, 'insert');
  });

  it('a field the converge does not state is never taken, whatever its result holds', () => {
    const insert = edge('insert', 'e1', { weight: 5, description: 'kept', tags: ['t'], properties: {} }, { weight: 5, description: 'kept', tags: ['t'], properties: {} });
    // A plain statement after a statement with details: the planner left the defaults in its result; it states none of the fields.
    const converge = edge('converge', 'e1', { weight: 1, description: undefined, tags: [], properties: {} });
    assert.equal(fn('foldRestatement')(insert, converge, []), insert);
    // It states its tag only: the weight and description of its result are not taken.
    const some = fn('foldRestatement')(insert, edge('converge', 'e1', { weight: 1, description: undefined, tags: ['t', 'u'], properties: {} }), ['tags']);
    assert.deepEqual(some.result, { weight: 5, description: 'kept', tags: ['t', 'u'], properties: {} });
  });

  // R3-F3: the fields derived from the content are the planner's own over the edge both statements leave, never the insert's for its own content.
  it('the stamp, the converted quantities and the job owed are those of the converge, which was planned onto the insert: a stamp it unsets is gone', () => {
    // The text and the vector made from it (the pair an insert under `waitForEmbedding` carries) are such a field too: the converge made them over the merged edge.
    const insert = edge('insert', 'e1', { weight: 1, tags: [], properties: { since: 2001 }, schemaFingerprint: 'fp', _converted: { dist: 5 }, matchedText: 'old text', embedding: [1] }, { weight: 1, tags: [], properties: { since: 2001 }, schemaFingerprint: 'fp', _converted: { dist: 5 }, matchedText: 'old text', embedding: [1] });
    const converge = { ...edge('converge', 'e1', { weight: 1, tags: [], properties: { since: 2030, dist: 2 }, _converted: { dist: 2 }, matchedText: 'new text', embedding: [2], seq: 0 }), enqueue: true };
    const folded = fn('foldRestatement')({ ...insert, enqueue: false }, converge, ['properties']);
    assert.equal('schemaFingerprint' in folded.result, false, 'the insert\'s stamp stands over a value that breaks the schema');
    assert.equal('schemaFingerprint' in folded.doc, false);
    assert.deepEqual(folded.result._converted, { dist: 2 });
    assert.equal(folded.result.matchedText, 'new text');
    assert.deepEqual(folded.result.embedding, [2]);
    assert.deepEqual(folded.doc, folded.result);
    assert.equal('seq' in folded.result, false, 'the commit allocates the position');
    assert.equal(folded.enqueue, true);
  });

  it('the insert keeps the time it was made; the source addresses are the union of the two statements\', within the bound, and a union past it is named, never trimmed', () => {
    const insert = edge('insert', 'e1', { weight: 1, tags: [], properties: {}, createdAt: 'T0', updatedAt: 'T0', sourceAddresses: ['https://a.example/1'] });
    const converge = edge('converge', 'e1', { weight: 1, tags: [], properties: {}, createdAt: 'T0', updatedAt: 'T1', sourceAddresses: ['https://b.example/2'] });
    const folded = fn('foldRestatement')(insert, converge, []);
    assert.equal(folded.result.updatedAt, 'T0');
    assert.deepEqual(folded.result.sourceAddresses, ['https://a.example/1', 'https://b.example/2']);
    const full = Array.from({ length: 8 }, (_, i) => `https://full.example/${i}`);
    // L4-1: a union past what a record keeps is never trimmed in a fold; the planner names it (`source-addresses-over-bound`) and the fold refuses to take it.
    const fullInsert = edge('insert', 'e1', { tags: [], properties: {}, sourceAddresses: full });
    const extra = edge('converge', 'e1', { tags: [], properties: {}, sourceAddresses: ['https://extra.example/9'] });
    assert.equal(fn('restatementOverBound')(fullInsert, extra), true, 'nine addresses are over what a record keeps');
    assert.equal(fn('restatementOverBound')(insert, converge), false);
    assert.throws(() => fn('foldRestatement')(fullInsert, extra, []), RangeError, 'a fold of an over-bound union trimmed it instead');
  });

  // G3-2: both statements state tags and properties. The converge's own result is what the planner leaves for a converge onto a stored edge
  // (`converge-changes.ts`: tags joined in the stored order, properties merged by key), so that is the edge the insert becomes.
  it('both statements stating tags and properties give the join of the tags and the merge of the properties, as a converge onto a stored edge', () => {
    const insert = edge('insert', 'e1', { weight: 1, tags: ['a'], properties: { x: 1 } }, { weight: 1, tags: ['a'], properties: { x: 1 } });
    const converge = edge('converge', 'e1', { weight: 1, tags: ['a', 'b'], properties: { x: 1, y: 2 } });
    const folded = fn('foldRestatement')(insert, converge, ['tags', 'properties']);
    assert.deepEqual(folded.result.tags, ['a', 'b']);
    assert.deepEqual(folded.result.properties, { x: 1, y: 2 });
    assert.deepEqual(folded.doc, folded.result);
  });

  it('an insert with no document gets the fields in its result only', () => {
    const insert = edge('insert', 'e1', { weight: 1, tags: [], properties: {} });
    const folded = fn('foldRestatement')(insert, edge('converge', 'e1', { weight: 2, tags: [], properties: {} }), ['weight']);
    assert.equal(folded.result.weight, 2);
    assert.equal('doc' in folded, false);
  });
});

// H11-1, M11-2 (round 11): every later statement of one edge in a window folds, in order, into the first plan that writes the edge.
describe('foldRestatedEdges', () => {
  const full = (op, id, result, extra = {}) => ({ kind: 'edge', op, id, result: { tags: [], properties: {}, ...result }, ...extra });
  const insert = (result) => full('insert', 'e1', result, { doc: { tags: [], properties: {}, ...result } });
  const converge = (result) => full('converge', 'e1', result, { set: { ...result }, unset: {} });
  /** The stored edge a converge is planned onto, as the import read it before planning: its weight, and no tags or properties. */
  const held = (weight) => ({ doc: { tags: [], properties: {}, weight } });
  const A = (tag, n = 1) => Array.from({ length: n }, (_, i) => `https://${tag}.example/${i}`);

  it('three statements of an inserted edge fold one after another: all three addresses and each statement\'s own field are kept', () => {
    const plans = [insert({ weight: 1, sourceAddresses: A('a') }), converge({ weight: 1, tags: ['t'], sourceAddresses: A('b') }), converge({ weight: 7, tags: ['t'], sourceAddresses: A('c') })];
    const unchanged = [false, false, false];
    const refused = fn('foldRestatedEdges')(plans, unchanged, (i) => (i === 1 ? ['tags'] : ['weight']), [null, null, null]);
    assert.deepEqual(refused, []);
    assert.deepEqual(plans[0].result.sourceAddresses, [...A('a'), ...A('b'), ...A('c')], 'the second statement\'s address was lost');
    assert.equal(plans[0].result.weight, 7, 'the field only the third statement states was reset');
    assert.deepEqual(plans[0].result.tags, ['t'], 'the second statement\'s field was reset by the third');
    assert.deepEqual(unchanged, [false, true, true]);
  });

  it('the bound is judged on the running union: the statement that takes it past what a record keeps is refused with the count, and left out', () => {
    const plans = [insert({ sourceAddresses: A('a', 3) }), converge({ sourceAddresses: A('b', 3) }), converge({ sourceAddresses: A('c', 3) })];
    const unchanged = [false, false, false];
    const refused = fn('foldRestatedEdges')(plans, unchanged, () => [], [null, null, null]);
    assert.deepEqual(refused, [{ index: 2, count: 9 }]);
    assert.equal(plans[2], null);
    assert.deepEqual(plans[0].result.sourceAddresses, [...A('a', 3), ...A('b', 3)]);
    assert.deepEqual(unchanged, [false, true, false]);
  });

  it('a later converge of a stored edge that restates the stored value is folded when it differs from what the plans before it leave, and not when it does not', () => {
    const first = converge({ weight: 2 });
    const plans = [first, converge({ weight: 1 }), converge({ weight: 1 })];
    // The statements after the first change nothing against the stored record (its weight is 1).
    const unchanged = [false, true, true];
    fn('foldRestatedEdges')(plans, unchanged, () => ['weight'], [held(1), held(1), held(1)]);
    assert.equal(plans[0].result.weight, 1, 'the earlier statement\'s value stayed over the later one\'s');
    assert.equal(plans[0].set.weight, 1);
    assert.notEqual(plans[0], first);
    // R12-1: the statements together leave the stored weight, so the plan they were folded into is no write either (06f: a record that already says
    // everything the file states is not written at all; it was marked a write, and the edge got a new position at every import of the file).
    assert.deepEqual(unchanged, [true, true, true]);
    const second = converge({ weight: 2 });
    const same = [second, converge({ weight: 2 })];
    fn('foldRestatedEdges')(same, [false, true], () => ['weight'], [held(1), held(2)]);
    assert.equal(same[0], second, 'a statement that leaves what the plan holds was folded');
  });

  it('a first statement that changes nothing is no write: the first that changes something is, and the later ones fold into it', () => {
    const plans = [converge({ weight: 1 }), converge({ weight: 3 }), converge({ weight: 1 })];
    const unchanged = [true, false, true];
    // The store holds 5: the statements together leave 1, a change, so the plan they were folded into is written.
    fn('foldRestatedEdges')(plans, unchanged, () => ['weight'], [held(5), held(5), held(5)]);
    assert.equal(plans[1].result.weight, 1);
    assert.deepEqual(unchanged, [true, false, true]);
  });

  // R12-1 (round 12): the same statements against a store that holds 1: together they leave what is stored, and the plan folded into is no write.
  it('statements that together leave the stored record leave no write, however many of them there are', () => {
    const plans = [converge({ weight: 1 }), converge({ weight: 3 }), converge({ weight: 1 })];
    const unchanged = [true, false, true];
    fn('foldRestatedEdges')(plans, unchanged, () => ['weight'], [held(1), held(1), held(1)]);
    assert.equal(plans[1].result.weight, 1);
    assert.deepEqual(unchanged, [true, true, true]);
  });

  // W12-3 (round 12): the statements of two edges interleave in the window (the order of the plans follows the addresses of the statements' subjects).
  it('the statements of two edges that interleave fold each into its own edge\'s first plan, an insert or a stored edge\'s converge alike', () => {
    const of = (id, plan) => ({ ...plan, id });
    const inserts = [of('e1', insert({ weight: 1, tags: ['a'] })), of('e2', insert({ weight: 2 })), of('e1', converge({ weight: 1, tags: ['a', 'b'] })), of('e2', converge({ weight: 9 }))];
    const insertedUnchanged = [false, false, false, false];
    assert.deepEqual(fn('foldRestatedEdges')(inserts, insertedUnchanged, (i) => (i === 2 ? ['tags'] : ['weight']), [null, null, null, null]), []);
    assert.deepEqual([inserts[0].result.tags, inserts[0].result.weight, inserts[1].result.weight], [['a', 'b'], 1, 9], 'a statement was folded into the other edge');
    assert.deepEqual(insertedUnchanged, [false, false, true, true]);
    const stored = [of('e1', converge({ weight: 2 })), of('e2', converge({ weight: 3 })), of('e1', converge({ weight: 1 })), of('e2', converge({ weight: 4 }))];
    const storedUnchanged = [false, false, true, false];
    fn('foldRestatedEdges')(stored, storedUnchanged, () => ['weight'], [held(1), held(7), held(1), held(7)]);
    // e1's statements net to its stored weight (no write); e2's leave 4 over the stored 7 (one write, the later statement's value).
    assert.deepEqual([stored[0].result.weight, stored[1].result.weight], [1, 4]);
    assert.deepEqual(storedUnchanged, [true, false, true, true]);
  });

  it('plans of other edges, other kinds and refused ones are left as they are', () => {
    const other = { ...converge({ weight: 5 }), id: 'e2' };
    const fact = { ...converge({ weight: 5 }), kind: 'fact' };
    const plans = [insert({ weight: 1 }), null, other, fact];
    const unchanged = [false, false, false, false];
    assert.deepEqual(fn('foldRestatedEdges')(plans, unchanged, () => ['weight'], [null, null, null, null]), []);
    assert.deepEqual(unchanged, [false, false, false, false]);
    assert.equal(plans[2], other);
    assert.equal(plans[3], fact);
  });
});
