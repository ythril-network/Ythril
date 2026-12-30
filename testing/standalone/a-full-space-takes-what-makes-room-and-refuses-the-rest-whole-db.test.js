/**
 * What a storage limit must not stop, and what it must refuse as a whole (Q-982).
 *
 * ## What it holds
 *
 * - **There is a way back.** In a full space a deletion, a merge, a resolved fork, a shorter text and a smaller file are taken, and after a deletion that
 *   makes room a save is taken at once. A limit that refused them would leave a space nobody can empty.
 * - **A refusal leaves nothing behind.** A save whose edges do not fit stores no record without its edges, an RDF import that does not fit leaves no act
 *   standing (a standing act would refuse the deletions that make room), and an upload that does not fit stages no part.
 * - **The room counts what is still to come.** Of two saves at one moment one gets the last room; records are refused for the vectors they will bring; an
 *   upload that has begun keeps the room for the rest of itself, until nobody has continued it for an hour.
 * - **What is not refused.** A restore and an administrator's import land whole, above the limit, and the next save is judged by what they brought. The
 *   conversion of stored records to a changed schema ends: refused half way it would leave records of two forms.
 *
 * Every case that shows something taken first shows that the same space refuses a save, so none of them passes in a server without limits. A figure
 * is kept for some seconds, so each case has a space of its own.
 *
 * Run: node --test testing/standalone/a-full-space-takes-what-makes-room-and-refuses-the-rest-whole-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, rdfMeta, baseOf } from './_rdf-import-doors.mjs';
import { build } from './_push-door.mjs';
import { conversionSettled } from './_conversion-settled.mjs';
import { restoreModules, takeBackup, restoreAsActs, settleRestoreActs, servingOnly, assertRestoreCovers } from './_restore-act.mjs';

const skip = await mongoSkipReason();
const SUITE = 'full_space';
const KiB = 1024, GiB = 1024 ** 3;
const HOUR = 60 * 60_000;
const id = (n) => `aaaaaaaa-0000-4000-8000-0000000000${n}`;
const text = (kib) => 'x'.repeat(kib * KiB);

/** A weight that carries a unit: the records that hold one are converted when the unit is stamped on them. */
const weighed = (unit) => ({ suppressEmbeddings: true, validationMode: 'warn', typeSchemas: { entity: { Product: { propertySchemas: {
  weight: { type: 'number', carries: { kind: 'quantity', unit } },
} } } } });

const SPACES = {
  full: {}, freed: {}, pair: {}, whole: {}, landed: {}, restored: {}, parts: {}, idle: {},
  loaded: rdfMeta('loaded', { validationMode: 'off' }),
  vectors: { suppressEmbeddings: false },
  convert: weighed('kg'),
};

describe('a full space takes what makes room and refuses the rest whole (real routes, real MCP, real MongoDB)', { skip, timeout: 300_000 }, () => {
  let d, key;
  before(async () => {
    d = await openRdfImportDoors({ suite: SUITE, spaces: Object.entries(SPACES).map(([space, meta]) => ({ id: space, meta: { suppressEmbeddings: true, ...meta } })) });
    key = (await d.mint('writer', {}, { admin: true })).key;
  });
  after(async () => { await d?.close(); });

  const limit = (space, bytes) => d.loader.mutateConfig((cfg) => { cfg.spaces.find(s => s.id === space).maxGiB = bytes / GiB; });
  const coll = (space, kind) => d.door.coll(space, kind);
  const seed = async (space, kind, ...docs) => { await coll(space, kind).insertMany(docs); await d.door.setCounter(space, 100); };

  async function send(method, url, body, { raw, headers = {} } = {}) {
    const r = await fetch(`${d.server.url}${url}`, {
      method, signal: AbortSignal.timeout(60_000), body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': raw === undefined ? 'application/json' : 'application/octet-stream', ...headers },
    });
    const answer = await r.text();
    let json = null; try { json = JSON.parse(answer); } catch { /* not JSON */ }
    return { status: r.status, body: json, text: `${r.status} ${answer.slice(0, 300)}` };
  }
  const inSpace = (space, rest) => `/api/brain/spaces/${space}/${rest}`;
  const save = (space, kib) => send('POST', inSpace(space, 'facts'), { fact: `a fact of ${kib} KiB`, description: text(kib), checkDuplicates: false });
  const taken = (answer, what) => assert.ok(answer.status >= 200 && answer.status < 300, `${what} was not taken: ${answer.text}`);
  const refused = (answer, what) => assert.deepEqual([answer.status, answer.body?.code], [507, 'storage_exceeded'], `${what}: ${answer.text}`);

  describe('there is a way back', () => {
    const fact = id('f1'), gone = id('f2'), stays = id('e1'), goes = id('e2'), parent = id('f3');
    let fork;
    before(async () => {
      const { forkIdFor } = await import('../../server/dist/sync/upsert-plan.js');
      fork = forkIdFor(parent, 5, 'the other version');
      await seed('full', 'facts',
        build.fact('full', fact, 1, { description: text(2) }), build.fact('full', gone, 2),
        build.fact('full', parent, 5, { fact: 'this version' }), build.fact('full', fork, 5, { fact: 'the other version', forkOf: parent }));
      await seed('full', 'entities', build.entity('full', stays, 3), build.entity('full', goes, 4));
      taken(await send('POST', '/api/files/full?path=note.txt', undefined, { raw: text(2) }), 'the file of the fixture');
      limit('full', 1);
    });

    const WAYS = [
      ['a deletion', () => send('DELETE', inSpace('full', `facts/${gone}`)), async () => await coll('full', 'facts').findOne({ _id: gone }) === null],
      ['a merge of two entities', () => send('POST', inSpace('full', `entities/${stays}/merge/${goes}`), {}), async () => await coll('full', 'entities').findOne({ _id: goes }) === null],
      ['a fork resolved for the other version', () => send('POST', inSpace('full', `forks/${encodeURIComponent(fork)}/resolve`), { kind: 'fact', keep: 'fork', ifMatchSeq: 5, ifMatchParentSeq: 5 }),
        async () => (await coll('full', 'facts').findOne({ _id: parent })).fact === 'the other version'],
      ['a shorter text', () => send('PATCH', inSpace('full', `facts/${fact}`), { description: 'short' }), async () => (await coll('full', 'facts').findOne({ _id: fact })).description === 'short'],
      ['a smaller file over a larger one', () => send('POST', '/api/files/full?path=note.txt', undefined, { raw: 'short' }), async () => (await coll('full', 'files').findOne({ _id: 'note.txt' })).sizeBytes === 5],
    ];
    for (const [what, run, isDone] of WAYS) {
      it(`${what} is taken`, async () => {
        refused(await save('full', 1), 'a save into the full space');
        taken(await run(), what);
        assert.equal(await isDone(), true, `${what} was answered as taken and is not stored`);
      });
    }

    it('after a deletion a save is taken at once', async () => {
      await seed('freed', 'facts', build.fact('freed', fact, 1, { description: text(200) }), build.fact('freed', gone, 2, { description: text(200) }));
      limit('freed', 300 * KiB);
      refused(await save('freed', 1), 'a save into the full space');
      taken(await send('DELETE', inSpace('freed', `facts/${gone}`)), 'the deletion');
      taken(await save('freed', 1), 'the save after it');
    });
  });

  describe('a refusal leaves nothing behind', () => {
    const target = id('e9');
    before(async () => {
      await seed('whole', 'entities', build.entity('whole', target, 1));
      limit('whole', 150 * KiB);
    });

    /** The three kinds that take their edges with them. */
    const KINDS = [
      { kind: 'facts', tool: 'save_fact', of: (name) => ({ fact: name, checkDuplicates: false }), at: (name) => ({ fact: name }) },
      { kind: 'entities', tool: 'save_entity', of: (name) => ({ name, type: 'concept' }), at: (name) => ({ name }) },
      { kind: 'chrono', tool: 'save_chrono', of: (name) => ({ title: name, type: 'event', startsAt: '2026-10-21T00:00:00.000Z' }), at: (name) => ({ title: name }) },
    ];
    for (const { kind, tool, of, at } of KINDS) {
      for (const door of ['rest', 'mcp']) {
        it(`${tool} over ${door} with an edge that does not fit stores neither`, async () => {
          const put = async (name, description) => {
            const body = { ...of(name), edges: [{ to: target, label: name, description }] };
            if (door === 'rest') return send('POST', inSpace('whole', kind), body);
            const a = await d.toolCall(key, tool, { space: 'whole', ...body });
            return { status: a.isError ? (a.structured?.code === 'storage_exceeded' ? 507 : 400) : 200, body: a.structured, text: a.text.slice(0, 300) };
          };
          const stored = async (name) => [await coll('whole', kind).countDocuments(at(name)), await coll('whole', 'edges').countDocuments({ label: name })];
          const large = `large-${kind}-${door}`, small = `small-${kind}-${door}`;
          refused(await put(large, text(200)), 'a record with an edge that does not fit');
          assert.deepEqual(await stored(large), [0, 0], 'the record, its edge');
          taken(await put(small, 'short'), 'the same record with an edge that fits');
          assert.deepEqual(await stored(small), [1, 1], 'the record, its edge');
        });
      }
    }

    it('an RDF import that does not fit ends, and the space still takes a deletion and an import that fits', async () => {
      const people = (n, name) => Array.from({ length: n }, (_, i) => `<http://people.example/${name}${i}> a <${baseOf('loaded')}vocab/entity/person> ; `
        + `<http://www.w3.org/2000/01/rdf-schema#label> "${name} ${i} ${'x'.repeat(400)}" .`).join('\n');
      await seed('loaded', 'facts', build.fact('loaded', gone(), 1));
      limit('loaded', 300 * KiB);
      refused(await d.importRest(key, 'loaded', people(500, 'many')), 'an import of 500 people');
      assert.deepEqual(d.actsOf('loaded'), [], 'the import still stands');
      assert.equal(await coll('loaded', 'entities').countDocuments({}), 0);
      taken(await send('DELETE', inSpace('loaded', `facts/${gone()}`)), 'a deletion after it');
      taken(await d.importRest(key, 'loaded', people(5, 'few')), 'an import of 5 people');
      assert.equal(await coll('loaded', 'entities').countDocuments({}), 5);
    });
    const gone = () => id('f2');
  });

  describe('the room counts what is still to come', () => {
    it('of two saves at one moment, with room for one, one is taken', async () => {
      limit('pair', 300 * KiB);
      const answers = await Promise.all([save('pair', 180), save('pair', 180)]);
      assert.deepEqual(answers.map(a => a.status).sort(), [201, 507], answers.map(a => a.text).join(' | '));
      assert.equal(await coll('pair', 'facts').countDocuments({}), 1);
    });

    it('records are refused for the vectors they would bring', async () => {
      const facts = Array.from({ length: 100 }, (_, i) => ({ fact: `short fact ${i}` }));
      const { getEmbeddingConfig } = await import('../../server/dist/config/loader.js');
      // Room for the records and for half of their vectors, which take more than 12 bytes for each dimension.
      const room = 100 * KiB + 50 * 12 * getEmbeddingConfig().dimensions;
      limit('vectors', room);
      const answer = await send('POST', inSpace('vectors', 'bulk'), { facts });
      refused(answer, 'a batch whose vectors do not fit');
      assert.equal(await coll('vectors', 'facts').countDocuments({}), 0);
      d.loader.mutateConfig((cfg) => { cfg.spaces.find(s => s.id === 'vectors').meta.suppressEmbeddings = true; });
      taken(await send('POST', inSpace('vectors', 'bulk'), { facts }), 'the same batch where no vector is made');
      assert.equal(await coll('vectors', 'facts').countDocuments({}), facts.length);
    });

    const TOTAL = 200 * KiB, HALF = TOTAL / 2;
    const part = (space, n, total = TOTAL) => send('POST', `/api/files/${space}?path=film.bin`, undefined, {
      raw: text(HALF / KiB), headers: { 'Content-Range': `bytes ${n * HALF}-${(n + 1) * HALF - 1}/${total}` },
    });
    const staged = (space) => {
      const dir = path.join(process.env['DATA_ROOT'], '.chunks', space);
      return fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(f => path.join(dir, f)) : [];
    };

    it('an upload keeps the room for the rest of itself, and one that does not fit stages no part', async () => {
      limit('parts', 350 * KiB);
      refused(await part('parts', 0, 400 * KiB), 'the first part of a file that does not fit');
      assert.deepEqual(staged('parts'), []);
      taken(await part('parts', 0), 'the first part of a file that fits');
      // Beside the part that has come it would fit, beside the whole file it does not.
      refused(await save('parts', 180), 'a save that takes the room of the second part');
      taken(await part('parts', 1), 'the second part');
      assert.equal((await coll('parts', 'files').findOne({ _id: 'film.bin' })).sizeBytes, TOTAL);
      taken(await save('parts', 50), 'a save that fits beside the file');
    });

    it('an upload nobody has continued for an hour gives its room to a save', async () => {
      limit('idle', 350 * KiB);
      taken(await part('idle', 0), 'the first part');
      refused(await save('idle', 180), 'a save beside an upload that goes on');
      const then = new Date(Date.now() - 2 * HOUR);
      for (const f of staged('idle')) fs.utimesSync(f, then, then);
      taken(await save('idle', 180), 'the save after an hour');
      assert.deepEqual(staged('idle').filter(f => f.endsWith('.bin')), []);
    });
  });

  describe('what is not refused', () => {
    const three = (space) => ['f1', 'f2', 'f3'].map((n, i) => build.fact(space, id(n), i + 1, { description: text(150) }));
    const ids = async (space) => (await coll(space, 'facts').find({ _id: { $in: three(space).map(f => f._id) } }).toArray()).map(f => f._id).sort();
    const all = three('landed').map(f => f._id);

    it('an administrator\'s import lands whole above the limit, and the next save is refused', async () => {
      limit('landed', 200 * KiB);
      taken(await save('landed', 1), 'a save before it');
      const answer = await send('POST', '/api/admin/spaces/landed/import', { facts: three('landed') });
      assert.equal(answer.status, 200, answer.text);
      assert.deepEqual(await ids('landed'), all);
      refused(await save('landed', 1), 'a save after it');
    });

    it('a restore lands whole above the limit, and the next save is refused', async () => {
      const mods = await restoreModules();
      await seed('restored', 'facts', ...three('restored'));
      const backup = await takeBackup(SUITE, `full-space-${Date.now()}`);
      await coll('restored', 'facts').deleteMany({});
      limit('restored', 200 * KiB);
      taken(await save('restored', 1), 'a save before it');
      await servingOnly(d.loader, ['restored'], async (leaveOut) => {
        const answer = await restoreAsActs(mods, { backupId: backup.id, leaveOut });
        const results = await settleRestoreActs(mods.runner, mods.loader);
        assertRestoreCovers(answer, results, ['restored']);
        for (const r of results) assert.equal(r.ok, true, JSON.stringify(r));
      });
      assert.deepEqual(await ids('restored'), all);
      refused(await save('restored', 1), 'a save after it');
    });

    it('the conversion of stored records to a changed schema ends', async () => {
      const { startSchemaConvertRun } = await import('../../server/dist/spaces/schema-convert-run.js');
      const { readMetaForWrite } = await import('../../server/dist/spaces/schema-stamp.js');
      const { updateSpace } = await import('../../server/dist/spaces/spaces.js');
      const products = ['a', 'b', 'c'].map((n, i) => build.entity('convert', n, i + 1, { type: 'Product', properties: { weight: 300 }, schemaFingerprint: readMetaForWrite('convert').stamp.fp }));
      await seed('convert', 'entities', ...products);
      limit('convert', 1);
      refused(await save('convert', 1), 'a save into the full space');
      updateSpace('convert', { meta: weighed('g') });
      const started = await startSchemaConvertRun({
        spaceId: 'convert', types: [{ kind: 'entity', type: 'Product' }], source: { kind: 'write' },
        steps: [{ op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' }],
      });
      assert.equal(started.ok, true, JSON.stringify(started));
      await conversionSettled('convert');
      const run = await coll('convert', 'schema_convert_run').findOne({ _id: 'run' });
      assert.equal(run?.state, 'complete', JSON.stringify(run));
      assert.equal(await coll('convert', 'entities').countDocuments({ 'properties.weight@unit': 'kg' }), products.length);
    });
  });
});
