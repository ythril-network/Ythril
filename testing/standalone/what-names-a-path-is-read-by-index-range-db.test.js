/**
 * Which links and edges name a path is read from a RANGE of an index, never by walking all of it (Q-894, Q-1141).
 *
 * ## What it prevents
 *
 * Every move and every delete of a file asks which file ids of its path the space's links and edges name. MongoDB takes the bounds of an index from
 * an anchored pattern only while it can read a prefix off it, and a pattern with a `|` anywhere has none: `^a\.txt(?:#|$)` was planned on the
 * index and read every key of it, so the cost of moving one file grew with every link and edge of the space. The plan's name does not
 * show it (it says `IXSCAN`), so the keys examined are what is asserted.
 *
 * ## How it is checked
 *
 * The declared indexes are built, the commands each selection sends are captured from the driver, and the store explains them: the keys and documents
 * examined stay near what the path has, whatever the space holds beside it.
 *
 * Run: node --test testing/standalone/what-names-a-path-is-read-by-index-range-db.test.js   (after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { explainOf } from './_schema-version-fixtures.mjs';

const skip = await mongoSkipReason();
const S = 'pathrange';
/** Rows that name other files, and the most keys or documents one read may examine: far below them, and above what the path has. */
const OTHERS = 600;
const MOST = 40;

let mongo, ends, adjacency;

/** The reads `fn` sends to the space's `part`, each explained. */
async function readsOf(part, fn) {
  const sent = [];
  const listen = (ev) => {
    if (ev.command?.[ev.commandName] === `${S}_${part}` && ['aggregate', 'find', 'distinct', 'count'].includes(ev.commandName)) sent.push({ name: ev.commandName, command: ev.command });
  };
  const client = mongo.getMongo();
  client.on('commandStarted', listen);
  let answer;
  try { answer = await fn(); } finally { client.off('commandStarted', listen); }
  assert.ok(sent.length > 0, `nothing was read from ${part}: the client was not monitored`);
  const plans = [];
  for (const s of sent) plans.push(await explainOf(mongo.getDb(), s));
  return { answer, plans };
}

describe('what names a path is read by an index range (real MongoDB)', { skip }, () => {
  before(async () => {
    mongo = await openTestMongo('pathrange', { query: '&monitorCommands=true' });
    const { SPACE_INDEXES, buildSpaceIndex } = await import('../../server/dist/spaces/space-indexes.js');
    const rows = [];
    const add = (from, to, fromKind = 'file', toKind = 'file') => rows.push({ _id: `r${rows.length}`, spaceId: S, from, fromKind, to, toKind, label: 'cites' });
    for (let i = 0; i < OTHERS; i++) add(`other/${i}.txt`, `else/${i}.txt`);
    add('dir/a.txt', 'e1', 'file', 'entity');
    add('dir/a.txt#chunk0', 'e1', 'file', 'entity');
    add('dir/a.txt.bak', 'e1', 'file', 'entity');
    add('dir/a.txt\n', 'e1', 'file', 'entity');
    add('f1', 'dir/a.txt', 'fact', 'file');
    for (const part of ['edges', 'links']) {
      await mongo.col(`${S}_${part}`).insertMany(rows.map(r => ({ ...r })));
      for (const ix of SPACE_INDEXES.filter(i => i.part === part)) await buildSpaceIndex(S, ix);
    }
    ends = await import('../../server/dist/brain/file-edge-ends.js');
    adjacency = await import('../../server/dist/brain/link-adjacency.js');
  });
  after(async () => { await closeTestMongo(); });

  const OF_THE_FILE = ['dir/a.txt', 'dir/a.txt#chunk0'];
  /** The folder's other files: one that begins as the file's name does, and one whose name is the file's and a line break, which `$` matches before. */
  const OF_THE_FOLDER = [...OF_THE_FILE, 'dir/a.txt.bak', 'dir/a.txt\n'];
  const CASES = [
    ['the edges of a file', 'edges', () => ends.fileEdgeEndsOf(S, 'dir/a.txt', 'file'), OF_THE_FILE],
    ['the edges of a folder', 'edges', () => ends.fileEdgeEndsOf(S, 'dir', 'directory'), OF_THE_FOLDER],
    ['how many edges name some files', 'edges', () => ends.countFileEdgeEnds(S, OF_THE_FILE), 3],
    ['the links of a file', 'links', () => adjacency.fileLinkSourcesOf(S, 'dir/a.txt', 'file'), OF_THE_FILE],
    ['the links of a folder', 'links', () => adjacency.fileLinkSourcesOf(S, 'dir', 'directory'), OF_THE_FOLDER],
  ];
  for (const [what, part, read, expected] of CASES) {
    it(`${what}: no read examines more than the path's own rows and a few beside them`, async () => {
      const { answer, plans } = await readsOf(part, read);
      assert.deepEqual(Array.isArray(answer) ? answer.sort() : answer, Array.isArray(expected) ? [...expected].sort() : expected);
      // One read of several may find nothing, and examines no key; all of them together found the rows above, so no key at all is an explain that says nothing.
      assert.ok(plans.some(p => p.keysExamined > 0), `the explains name no read of a key: ${JSON.stringify(plans)}`);
      for (const p of plans) {
        assert.ok(p.stages.length > 0 && !p.stages.includes('COLLSCAN'), `a collection scan, or no plan: ${p.stages.join(' ')}`);
        assert.ok(p.keysExamined <= MOST && p.docsExamined <= MOST,
          `${p.keysExamined} keys and ${p.docsExamined} documents examined for a path a handful of rows name, among ${OTHERS} others (${p.indexes.join(', ')})`);
      }
    });
  }
});
