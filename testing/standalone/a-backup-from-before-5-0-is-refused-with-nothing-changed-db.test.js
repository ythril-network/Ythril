/**
 * A backup or an export in the form a version before 5.0 wrote is refused, with nothing changed.
 *
 * ## The rule
 *
 * Before 5.0 the facts of a space lay under the name `memories`, and a link was an id in a list on the fact, the chrono entry or the
 * file. This version reads neither. A door that took such a backup would answer that all went well while facts or links are gone, so:
 *
 * - **Facts under the old name.** `POST /api/admin/data/restore` answers `400 backup_before_5_0` and registers nothing;
 *   `POST /api/admin/spaces/:id/import` answers `400 export_before_5_0` and writes nothing.
 * - **Links in the old lists.** The import door reads every record before it registers anything, so it answers the same `400`. The restore
 *   door reads no record (`the-restore-door-reads-no-record-…-db.test.js`), so the first act's read of the whole backup finds the list,
 *   and every space of the restore is owed an abandon with nothing replaced.
 * - **Each refusal says the way out:** the version that wrote the backup reads it, and 6.5 converts it at its start.
 *
 * What is NOT refused, each a control here: an empty list or an empty `memories` array, which holds nothing to lose; a space the operator
 * leaves out and this instance does not serve; a backup that holds a space's facts under today's name as well; the row of a deleted file,
 * which no conversion reads; and old lists for a space whose links this instance has not converted yet, because its next start converts
 * them. An import stores no list of a file, so those are refused there too. A start converts no space while a restore or an import
 * of it stands. A restore that goes on after a restart is asked only for the spaces it has yet to restore.
 *
 * The backup is a dump this version writes, changed on disk to the old form; none here was written by a 4.x server.
 *
 * Run: `node --test testing/standalone/a-backup-from-before-5-0-is-refused-with-nothing-changed-db.test.js` (a Mongo the harness accepts, a
 * prior `npm run build` in server/).
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openImportDoor, exportText, fact, idsOf } from './_import-door.mjs';
import { clearActEntries, resetRunnerForTest, seedActEntry, untilRunnerIdle } from './_space-act-harness.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { restoreModules, takeBackup, callDataDoor, requestRestore, restoreEntries, settleRestoreActs, startRestoreActs, restoreReportBody, spaceRowsOfReport } from './_restore-act.mjs';

const skip = await mongoSkipReason();
const SUITE = 'beforefive';
const SPACES = ['old-a', 'old-b'];
const T = { timeout: 60_000 };
const ENTITY = '00000000-0000-4000-8000-000000000001';

/** The six lists links were kept in, by the collection of the record that held them. */
const OLD_LISTS = [
  ['facts', 'entityIds'], ['chrono', 'entityIds'], ['chrono', 'memoryIds'],
  ['files', 'entityIds'], ['files', 'memoryIds'], ['files', 'chronoIds'],
];

let door, mods, made;

const record = (space, collection, n, over = {}) => ({
  ...fact(`${space}-${collection}-${n}`, n), spaceId: space,
  ...(collection === 'chrono' ? { title: `entry ${n}`, type: 'event', startsAt: '2026-06-01T00:00:00.000Z', status: 'completed' } : {}),
  ...(collection === 'files' ? { _id: `${collection}-${n}.txt`, path: `${collection}-${n}.txt`, sizeBytes: 1 } : {}),
  ...over,
});

/** What each space holds now, by collection: the ids, sorted. */
const held = async () => Object.fromEntries(await Promise.all(SPACES.flatMap(s => ['facts', 'chrono', 'files'].map(async c => [`${s} ${c}`, await idsOf(door, s, c)]))));

/** The backup every case starts from, copied as `id`, its files changed by `change` (`{ rename, records }` over the manifest and the disk). */
function backupAs(id, change) {
  const dir = path.join(path.dirname(made.dir), id);
  fs.cpSync(made.dir, dir, { recursive: true });
  const manifestFile = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const fileOf = name => path.join(dir, `${name}.ndjson`);
  const entry = name => { const c = manifest.collections.find(x => x.name === name); assert.ok(c, `fixture check: the backup holds no ${name}`); return c; };
  change({
    rename(from, to) { fs.renameSync(fileOf(from), fileOf(to)); entry(from).name = to; },
    add(name, records) { fs.writeFileSync(fileOf(name), records.map(r => JSON.stringify(r) + '\n').join('')); manifest.collections.push({ ...entry('old-a_facts'), name, count: records.length }); },
    last(name, over) {
      const rows = fs.readFileSync(fileOf(name), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
      assert.ok(rows.length > 0, `fixture check: the backup's ${name} is empty`);
      Object.assign(rows.at(-1), over);
      fs.writeFileSync(fileOf(name), rows.map(r => JSON.stringify(r) + '\n').join(''));
    },
  });
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  return id;
}

/** The sentence names what was found and the way out; a refusal that says only "no" leaves the operator with a backup nothing reads. */
function saysTheWayOut(sentence, found) {
  assert.match(String(sentence), found, 'the refusal does not say what it found');
  assert.match(String(sentence), /before 5\.0/, 'the refusal does not say how old the form is');
  assert.match(String(sentence), /version that wrote it/, 'the refusal does not name the instance that can read it');
  assert.match(String(sentence), /6\.5/, 'the refusal does not name the version that converts it');
}

/** A door says too that nothing was changed; an act does not, because one that resumes may follow a part that was written. */
function doorSaysTheWayOut(sentence, found) {
  saysTheWayOut(sentence, found);
  assert.match(String(sentence), /Nothing was changed/, 'the refusal does not say that nothing was changed');
}

const setMark = (space, on) => door.loader.mutateConfig(cfg => { cfg.spaces.find(s => s.id === space).completeLinkage = on; });
const isMarked = (space) => door.loader.getConfig().spaces.find(s => s.id === space).completeLinkage === true;
const linksOf = (space) => door.coll(space, 'links').find({}, { projection: { _id: 0, from: 1, to: 1 } }).toArray();

/** The entity the lists name, in `old-b`: a link to an entity that is not there is taken back, whoever writes it. */
const storeLinkedEntity = () => door.coll('old-b', 'entities').insertOne({ ...fact(ENTITY, 9), spaceId: 'old-b', name: 'linked', type: 'thing', properties: {} });

/** `old-b` as an unconverted space that holds one link in an old list. */
async function leaveOldListInOldB() {
  setMark('old-b', false);
  await storeLinkedEntity();
  await door.coll('old-b', 'facts').updateOne({ _id: 'old-b-facts-1' }, { $set: { entityIds: [ENTITY] } });
}

/** What a start does with old lists, in its order (`server/src/index.ts`). */
async function startOfTheServer() {
  await (await import('../../server/dist/brain/links-convert-on-boot.js')).convertLinksOnBoot();
  await (await import('../../server/dist/db/drop-link-arrays.js')).dropLinkArrays();
}

describe('a backup from before 5.0 is refused with nothing changed (real MongoDB)', { skip }, () => {
  before(async () => {
    door = await openImportDoor({ suite: SUITE, spaces: SPACES.map(id => ({ id, label: id, folders: [], completeLinkage: true })) });
    mods = await restoreModules();
    for (const s of SPACES) for (const c of ['facts', 'chrono', 'files']) await door.coll(s, c).insertMany([1, 2].map(n => record(s, c, n)));
    await storeLinkedEntity();
    made = await takeBackup(SUITE, 'made');
  });
  after(async () => { try { resetRunnerForTest(mods.runner); } catch { /* never loaded */ } await door?.close(); });
  beforeEach(async () => {
    resetRunnerForTest(mods.runner);
    clearActEntries(mods.loader);
    for (const s of SPACES) {
      setMark(s, true);
      await door.wipe(s);
      // One record more than the backup has, so a space that was replaced shows.
      for (const c of ['facts', 'chrono', 'files']) await door.coll(s, c).insertMany([1, 2, 3].map(n => record(s, c, n)));
    }
  });

  describe('restore', () => {
    it('facts under the old name are refused at the door, which registers nothing', T, async () => {
      const live = await held();
      const answer = await requestRestore(mods.dataRouter, { backupId: backupAs('names', b => b.rename('old-b_facts', 'old-b_memories')) });
      assert.equal(answer.status, 400, JSON.stringify(answer.body));
      assert.equal(answer.body?.code, 'backup_before_5_0');
      doorSaysTheWayOut(answer.body?.error, /old-b_memories/);
      assert.deepEqual(restoreEntries(mods.loader), [], 'a refused restore registered acts');
      assert.deepEqual(await held(), live);
    });

    for (const [collection, list] of OLD_LISTS) {
      it(`a link in ${collection}.${list} replaces no space, and every space needs an abandon`, T, async () => {
        const live = await held();
        const answer = await requestRestore(mods.dataRouter, { backupId: backupAs(`list-${collection}-${list}`, b => b.last(`old-b_${collection}`, { [list]: [ENTITY] })) });
        assert.equal(answer.status, 202, JSON.stringify(answer.body));
        await Promise.all(startRestoreActs(mods.runner, mods.loader));
        const rows = spaceRowsOfReport(await restoreReportBody(mods.dataRouter));
        for (const s of SPACES) {
          assert.equal(rows[s]?.needsAbandon, true, `${s}: ${JSON.stringify(rows[s])}`);
          saysTheWayOut(rows[s].lastError, new RegExp(`old-b_${collection}`));
        }
        assert.deepEqual(await held(), live, 'a space was replaced');
      });
    }

    it('a space that is left out is not asked, and one that is not is', T, async () => {
      const id = backupAs('gone', b => b.add('gone_memories', [record('gone', 'facts', 1)]));
      assert.equal((await requestRestore(mods.dataRouter, { backupId: id })).status, 400);
      const answer = await requestRestore(mods.dataRouter, { backupId: id, leaveOut: ['gone'] });
      assert.equal(answer.status, 202, JSON.stringify(answer.body));
      await settleRestoreActs(mods.runner, mods.loader);
      assert.deepEqual(await idsOf(door, 'old-a'), ['old-a-facts-1', 'old-a-facts-2']);
    });

    it('a space that is served is asked although the request names it as left out, because it is restored all the same', T, async () => {
      const live = await held();
      const id = backupAs('served-left-out', b => b.rename('old-b_facts', 'old-b_memories'));
      const answer = await requestRestore(mods.dataRouter, { backupId: id, leaveOut: ['old-b'] });
      assert.equal(answer.status, 400, JSON.stringify(answer.body));
      assert.equal(answer.body?.code, 'backup_before_5_0');
      assert.deepEqual(await held(), live);
    });

    it('an act that an earlier version registered replaces no space when the backup holds the facts of one under the old name', T, async () => {
      const live = await held();
      const { startRestore } = await import('../../server/dist/db/restore-act.js');
      const backupId = backupAs('registered-before', b => b.rename('old-b_facts', 'old-b_memories'));
      assert.ok(startRestore({ ok: true, backupId, spaces: SPACES, emptied: [], leftOut: [] }), 'fixture check: no act was registered');
      await Promise.all(startRestoreActs(mods.runner, mods.loader));
      const rows = spaceRowsOfReport(await restoreReportBody(mods.dataRouter));
      for (const s of SPACES) {
        assert.equal(rows[s]?.needsAbandon, true, `${s}: ${JSON.stringify(rows[s])}`);
        saysTheWayOut(rows[s].lastError, /old-b_memories/);
      }
      assert.deepEqual(await held(), live, 'a space was replaced');
    });

    for (const [what, id, change] of [
      ['links in an old list', 'done-list', b => b.last('old-a_facts', { entityIds: [ENTITY] })],
      ['facts under the old name', 'done-names', b => b.rename('old-a_facts', 'old-a_memories')],
    ]) {
      it(`a restore that goes on after a restart ends, although the backup holds ${what} of a space it has already restored`, T, async () => {
        const setId = `set-${id}`;
        const backupId = backupAs(id, change);
        mods.loader.mutateConfig(cfg => {
          cfg.spaceActSets = [{
            id: setId, kind: 'restore', startedAt: '2026-06-03T00:00:00.000Z', backupId,
            members: { 'old-a': { state: 'done', completedAt: '2026-06-03T00:01:00.000Z' }, 'old-b': { state: 'standing' } },
          }];
        });
        await seedActEntry(mods.loader, { kind: 'restore', localId: 'old-b', backupId, setId });
        const live = await held();
        const settled = await settleRestoreActs(mods.runner, mods.loader);
        assert.deepEqual(settled.map(r => [r.localId, r.ok, r.error]), [['old-b', true, undefined]]);
        assert.deepEqual(await idsOf(door, 'old-b'), ['old-b-facts-1', 'old-b-facts-2']);
        assert.deepEqual(await idsOf(door, 'old-a'), live['old-a facts'], 'the space that was done was replaced again');
      });
    }

    it('the row of a deleted file is restored with its old list, because no conversion makes links of it', T, async () => {
      const id = backupAs('flagged', b => b.last('old-b_files', { deletedAt: '2026-06-02T00:00:00.000Z', entityIds: [ENTITY] }));
      const answer = await requestRestore(mods.dataRouter, { backupId: id });
      assert.equal(answer.status, 202, JSON.stringify(answer.body));
      await settleRestoreActs(mods.runner, mods.loader);
      assert.deepEqual(await idsOf(door, 'old-b'), ['old-b-facts-1', 'old-b-facts-2']);
    });

    it('empty lists, an empty old collection and one beside today\'s are restored', T, async () => {
      const id = backupAs('nothing-old', b => {
        for (const [collection, list] of OLD_LISTS) b.last(`old-a_${collection}`, { [list]: [] });
        b.add('old-a_memories', []);
        b.add('old-b_memories', [record('old-b', 'facts', 9)]);
      });
      const answer = await requestRestore(mods.dataRouter, { backupId: id });
      assert.equal(answer.status, 202, JSON.stringify(answer.body));
      await settleRestoreActs(mods.runner, mods.loader);
      for (const s of SPACES) assert.deepEqual(await idsOf(door, s), [`${s}-facts-1`, `${s}-facts-2`]);
    });

    it('old lists come back into a space whose links are not converted yet, and its next start makes links of them', T, async () => {
      setMark('old-b', false);
      const answer = await requestRestore(mods.dataRouter, { backupId: backupAs('unmarked', b => b.last('old-b_facts', { entityIds: [ENTITY] })) });
      assert.equal(answer.status, 202, JSON.stringify(answer.body));
      await settleRestoreActs(mods.runner, mods.loader);
      assert.deepEqual((await door.coll('old-b', 'facts').findOne({ _id: 'old-b-facts-2' }))?.entityIds, [ENTITY]);
      await startOfTheServer();
      assert.deepEqual(await linksOf('old-b'), [{ from: 'old-b-facts-2', to: ENTITY }]);
      assert.equal(isMarked('old-b'), true);
    });

    it('a start leaves a space alone whose restore still stands, so the restore goes on and the start after it makes the links', T, async () => {
      setMark('old-b', false);
      await seedActEntry(mods.loader, { kind: 'restore', localId: 'old-b', backupId: backupAs('standing', b => b.last('old-b_facts', { entityIds: [ENTITY] })) });
      await startOfTheServer();
      assert.equal(isMarked('old-b'), false, 'the space was marked as converted under its restore');
      await settleRestoreActs(mods.runner, mods.loader);
      assert.deepEqual(restoreEntries(mods.loader), [], 'the restore did not end');
      await startOfTheServer();
      assert.deepEqual(await linksOf('old-b'), [{ from: 'old-b-facts-2', to: ENTITY }]);
    });

    it('a space whose restore was abandoned is converted by the next start', T, async () => {
      await leaveOldListInOldB();
      const { startRestore } = await import('../../server/dist/db/restore-act.js');
      const backupId = backupAs('abandoned', b => b.rename('old-b_facts', 'old-b_memories'));
      assert.ok(startRestore({ ok: true, backupId, spaces: SPACES, emptied: [], leftOut: [] }), 'fixture check: no act was registered');
      await Promise.all(startRestoreActs(mods.runner, mods.loader));
      await startOfTheServer();
      assert.equal(isMarked('old-b'), false, 'the space was marked as converted under its restore');
      const abandoned = await callDataDoor(mods.dataRouter, 'post', '/restore/abandon');
      assert.equal(abandoned.status, 200, JSON.stringify(abandoned.body));
      await startOfTheServer();
      assert.equal(isMarked('old-b'), true, 'the abandoned restore still holds up the conversion');
      assert.deepEqual(await linksOf('old-b'), [{ from: 'old-b-facts-1', to: ENTITY }]);
    });
  });

  describe('import', () => {
    const bodyOf = (families) => exportText(families, { envelope: { spaceId: 'elsewhere', version: '4.9.0' } });
    const refused = async (body, found) => {
      const live = await held();
      const answer = await door.post('old-a', body);
      assert.equal(answer.status, 400, answer.text);
      assert.equal(answer.json?.code, 'export_before_5_0');
      doorSaysTheWayOut(answer.json?.error, found);
      assert.deepEqual(door.importActs(), [], 'a refused import registered an act');
      assert.deepEqual(door.spoolFiles(), [], 'a refused import kept its body');
      assert.deepEqual(await held(), live);
    };
    const landed = async (body) => {
      const answer = await door.post('old-a', body);
      assert.ok(answer.status === 200 || answer.status === 202, answer.text);
      await untilRunnerIdle(mods.runner, mods.loader);
    };

    it('facts under the old name are refused, whatever else the body holds', T, () =>
      refused(bodyOf({ chrono: [record('elsewhere', 'chrono', 7)], memories: [fact('m-1', 1)] }), /'memories'/));

    for (const [collection, list] of OLD_LISTS) {
      it(`a link in ${collection}.${list} is refused`, T, () =>
        refused(bodyOf({ [collection]: [record('elsewhere', collection, 7), record('elsewhere', collection, 8, { [list]: [ENTITY] })] }), new RegExp(`'${collection}'`)));
    }

    it('empty lists and an empty old family land', T, async () => {
      await landed(bodyOf({ facts: [fact('in-1', 7, { over: { entityIds: [] } })], memories: [] }));
      assert.ok((await idsOf(door, 'old-a')).includes('in-1'));
    });

    it('old lists land in a space whose links are not converted yet', T, async () => {
      setMark('old-a', false);
      await landed(bodyOf({
        facts: [fact('in-2', 7, { over: { entityIds: [ENTITY] } })],
        chrono: [record('elsewhere', 'chrono', 8, { entityIds: [ENTITY], memoryIds: ['in-2'] })],
      }));
      assert.deepEqual((await door.coll('old-a', 'facts').findOne({ _id: 'in-2' }))?.entityIds, [ENTITY]);
      const entry = await door.coll('old-a', 'chrono').findOne({ _id: 'elsewhere-chrono-8' });
      assert.deepEqual([entry?.entityIds, entry?.memoryIds], [[ENTITY], ['in-2']]);
    });

    it('the row of a deleted file lands although it holds an old list, because no conversion makes links of it', T, async () => {
      await landed(bodyOf({ files: [record('elsewhere', 'files', 8, { deletedAt: '2026-06-02T00:00:00.000Z', entityIds: [ENTITY] })] }));
      assert.ok((await idsOf(door, 'old-a', 'files')).includes('files-8.txt'));
    });

    it('an act that an earlier version registered ends with the way out, writes nothing and does not ask for the same import again', T, async () => {
      const live = await held();
      const spoolId = '00000000-0000-4000-8000-00000000abcd';
      fs.mkdirSync(door.spoolDir, { recursive: true });
      fs.writeFileSync(path.join(door.spoolDir, `${spoolId}.json`), bodyOf({ memories: [fact('m-1', 1)] }));
      await seedActEntry(mods.loader, { kind: 'import', localId: 'old-a', spoolId });
      const { emitted } = await logLinesDuring(async () => {
        await mods.runner.resumeSpaceActs(Date.now() + 86_400_000);
        await untilRunnerIdle(mods.runner, mods.loader);
      });
      const said = emitted.filter(l => /The import into space 'old-a' cannot complete/.test(l));
      assert.ok(said.length > 0, 'the end of the import is not said');
      saysTheWayOut(said[0], /'memories'/);
      assert.doesNotMatch(said[0], /import the export again|can no longer be read/);
      assert.deepEqual(door.importActs(), []);
      assert.deepEqual(door.spoolFiles(), []);
      assert.deepEqual(await held(), live);
    });

    for (const [collection, list] of OLD_LISTS.filter(([c]) => c === 'files')) {
      it(`a link in ${collection}.${list} is refused there too, because an import stores no list of a file`, T, () => {
        setMark('old-a', false);
        return refused(bodyOf({ [collection]: [record('elsewhere', collection, 8, { [list]: [ENTITY] })] }), new RegExp(`'${collection}'`));
      });
    }

    it('a start leaves a space alone whose import still stands, converts the others, and one line names the space and the reason', T, async () => {
      setMark('old-a', false);
      await leaveOldListInOldB();
      await seedActEntry(mods.loader, { kind: 'import', localId: 'old-a' });
      const { emitted } = await logLinesDuring(startOfTheServer);
      assert.equal(isMarked('old-a'), false, 'the space was marked as converted under its import');
      assert.equal(isMarked('old-b'), true, 'a space without an act was held up');
      assert.deepEqual(await linksOf('old-b'), [{ from: 'old-b-facts-1', to: ENTITY }]);
      const said = emitted.filter(l => /Link conversion: not run/.test(l));
      assert.equal(said.length, 1, `the start says it ${said.length} times`);
      assert.match(said[0], /old-a/);
      assert.doesNotMatch(said[0], /old-b/);
      assert.match(said[0], /a restore or an import still stands/);
    });
  });
});
