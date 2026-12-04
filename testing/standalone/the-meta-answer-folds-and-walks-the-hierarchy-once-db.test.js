/**
 * One read of a space's meta folds its schema once and walks its type hierarchy once (Q-775 review F4).
 *
 * ## What it prevents
 *
 * The meta answer carries the hierarchy (`typeHierarchy`) and the summary of the declarations (`schemaSummary`), and each built its own: the
 * summary was handed a meta that was ALREADY effective and folded it again (the memo is keyed by the stored meta, so an effective meta missed it,
 * and every version was folded a second time), and both answers walked the hierarchy. The owner's cost rule is one fold per schema version, and
 * the work of one read does not double because two answers are spread side by side.
 *
 * ## What holds
 *
 * - A cold read (a space nobody has read since its meta was made) makes one effective meta, not two.
 * - One read walks each declared type's links once (`closure.parentsOf` is asked once per type, whoever the answer is for).
 * - Both answers are still there, and the summary prints the parents the hierarchy answers.
 *
 * Run: node --test testing/standalone/the-meta-answer-folds-and-walks-the-hierarchy-once-db.test.js   (server and schema builds, the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-meta-answer-once-');
const skip = await mongoSkipReason();
const ZOO = Object.freeze({ entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] }, Dog: { subTypeOf: ['Animal'] } }, edge: { owns: { inverseOf: 'ownedBy' } } });
const spaceOf = (id) => ({ id, label: id, folders: [], meta: { rdf: { enabled: true, base: `https://ythril.example.org/ld/${id}/`, vocab: `https://ythril.example.org/ld/${id}/vocab/`, baseEpoch: 0 }, typeSchemas: structuredClone(ZOO) } });

describe('one read of a space\'s meta folds its schema once and walks its hierarchy once', { skip, timeout: 300_000 }, () => {
  let inst, validation, answer;
  before(async () => {
    await openTestMongo('meta_answer_once');
    inst = await bootSchemaInstance(dir, { spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [] }] });
    validation = await import('../../server/dist/spaces/schema-validation.js');
    ({ spaceMetaAnswer: answer } = await import('../../server/dist/spaces/space-meta-answer.js'));
  });
  after(async () => { inst?.close(); await closeTestMongo(); });

  /** Add a space whose meta nobody has read, and read its meta answer as a door does. */
  async function readCold(id) {
    inst.loader.mutateConfig(cfg => { cfg.spaces.push(spaceOf(id)); });
    const space = inst.loader.getConfig().spaces.find(s => s.id === id);
    return answer({ spaceId: id, space, memberIds: [id], resolveRefs: true });
  }

  it('a cold read makes one effective meta, not two', async () => {
    const before = validation.effectiveMetaBuildCount();
    const body = await readCold('once-fold');
    assert.equal(validation.effectiveMetaBuildCount() - before, 1, 'the meta answer folded the schema more than once');
    assert.ok(body.typeHierarchy && body.schemaSummary, 'the answer lost the hierarchy or the summary');
  });

  it('one read asks each declared type\'s parents once', async () => {
    inst.loader.mutateConfig(cfg => { cfg.spaces.push(spaceOf('once-walk')); });
    const space = inst.loader.getConfig().spaces.find(s => s.id === 'once-walk');
    // The closure is the memoised one of the effective meta, so what is counted is every walk of it, from whichever answer.
    const closure = validation.typeClosureOf(validation.getSpaceMeta('once-walk'));
    const real = closure.parentsOf;
    let asked = 0;
    closure.parentsOf = (...args) => { asked++; return real(...args); };
    try {
      const body = await answer({ spaceId: 'once-walk', space, memberIds: ['once-walk'], resolveRefs: true });
      assert.equal(asked, Object.keys(ZOO.entity).length, 'the hierarchy was walked more than once for one read');
      assert.match(body.schemaSummary, /Cat \(subTypeOf Animal\)/, `the summary does not print the parents the hierarchy answers: ${body.schemaSummary}`);
      assert.deepEqual(body.typeHierarchy.entity.Cat.parents, ['Animal']);
    } finally {
      closure.parentsOf = real;
    }
  });
});
