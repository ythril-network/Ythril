/**
 * A space that another hand wrote into `config.json` while the server runs is served only after the reload asked it for links from before 5.0.
 *
 * ## The rule
 *
 * This version neither reads nor converts such a link, so a space that holds one loses it in the first merge, deletion or sync. A start asks every
 * space; a row added by hand is the way in that no start sees. Until the reload has asked, and for as long as the answer is "it holds such links" or
 * "it could not be asked", the space takes no write through any door, answers no link read, is not initialised and is not marked. The reload says so
 * to its caller, in the log and in the audit log. A space that holds none is served as every other.
 *
 * ## What it reads
 *
 * The settings file and the space's records after each step, not the answers alone. The mark that a hand wrote into the row proves nothing, so the
 * same case runs with it and without it.
 *
 * Requires a prior `npm run build` in server/. Skips when no harness Mongo is reachable.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { ENTITY, FACT, NOT_ASKED, OTHER_ENTITY, byHand, openEditedServer, saved, savedRow } from './_edit-by-hand.mjs';
import { ADMIN_TOKEN, PEER_TOKEN, build } from './_push-door.mjs';
import { auditRowsOf } from './_audit-rows.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { deferred, entriesOf, metricSample, netFixture } from './_space-act-harness.mjs';
import { SPOOL_DIR_NAME, exportText, fact, paddedFacts, postBody } from './_import-door.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

// The driver that the server loads: the server knows a failure of the store by the class of its error, not by a name.
const { MongoNetworkError } = createRequire(path.resolve('server/package.json'))('mongodb');
const skip = await mongoSkipReason();
const NET = 'net-by-hand';
const PENDING = 'ythril_config_reload_pending';

let s, reloads = 0;
/** One reload through the admin door with what it logged and what it audited as added: `status` by space. */
async function reloadHeard() {
  const { lines, result: answer } = await logLinesDuring(() => s.reload());
  const rows = await auditRowsOf(s.door.mongo, { operation: 'space.reload_added' });
  const audited = Object.fromEntries(rows.slice(reloads).map(r => [r.spaceId, r.status]));
  reloads = rows.length;
  return { answer, errors: lines.filter(l => l.includes('[ERROR]')), audited };
}

/** The answer and the log say which space, why, and a step that is true; neither names a start of an older version, which would clear the links. */
function namedAsHoldingOldLinks(id, { answer, errors }) {
  const line = errors.find(l => l.includes(`'${id}'`) && l.includes('before 5.0'));
  assert.ok(line, `no ERROR line says that '${id}' holds links from before 5.0:\n${errors.join('\n')}`);
  assert.match(line, /start this version again/, `the line names no step: ${line}`);
  assert.ok(answer.body.error.includes(id), `the answer does not name '${id}': ${answer.body.error}`);
  assert.match(answer.body.error, /before 5\.0/, `the answer gives no reason: ${answer.body.error}`);
  assert.match(answer.body.error, /start this version again/, `the answer names no step: ${answer.body.error}`);
  for (const text of [...errors, answer.body.error]) assert.ok(!/(?<![\d.])6\.5(?!\d)/.test(text),`a sentence sends the space to a start that clears its links: ${text}`);
  // That start can also find every old list converted by then and serve the space, so no sentence says that it ends.
  for (const text of [line, answer.body.error]) assert.match(text, /if it ends, its last line says what to do/, text);
}

/**
 * The doors that write a space or read its links, by the caller, each with the status of its refusal. Under strict linkage a deletion reads first what
 * points at the record, and without it the deletion reaches the write: a client gets the same status and code either way.
 */
const doors = (id, strictLinkage) => ({
  'save_fact': [() => s.door.mcp('save_fact', { space: id, fact: 'late', type: 'note' }), 409],
  'delete_fact': [() => s.door.mcp('delete_fact', { space: id, id: FACT }), 409],
  'graph_traverse': [() => s.door.mcp('graph_traverse', { space: id, startId: ENTITY }), 409],
  'graph_merge': [() => s.door.mcp('graph_merge', { space: id, survivorId: OTHER_ENTITY, absorbedId: ENTITY }), 409],
  'write_file': [() => s.door.mcp('write_file', { space: id, path: 'late.md', content: 'late' }), 409],
  'the REST door of facts': [() => s.door.rest('POST', `/api/brain/spaces/${id}/facts`, { fact: 'late', type: 'note' }), 409],
  'the REST door that deletes a fact': [() => s.door.rest('DELETE', `/api/brain/spaces/${id}/facts/${FACT}`), 409],
  'the REST door that deletes an entity': [() => s.door.rest('DELETE', `/api/brain/spaces/${id}/entities/${ENTITY}`), 409],
  'the REST door of a walk': [() => s.door.rest('POST', `/api/brain/spaces/${id}/traverse`, { startId: ENTITY }), 409],
  'a push of an administrator': [() => s.door.push('/facts', build.fact(id, 'pushed-1', 50), { spaceId: id, token: ADMIN_TOKEN }), 409],
  'a push of a peer': [() => s.door.push('/facts', build.fact(id, 'pushed-2', 51), { spaceId: id, token: PEER_TOKEN }), 423],
  // Without strict linkage nothing stands in the way of a deletion, so its preview reads no link.
  ...(strictLinkage ? {
    'delete_entity_preview': [() => s.door.mcp('delete_entity_preview', { space: id, id: ENTITY }), 409],
    'the REST door of a deletion\'s preview': [() => s.door.rest('GET', `/api/brain/spaces/${id}/entities/${ENTITY}/cascade-preview`), 409],
    'the REST door of a deletion with what points at it': [() => s.door.rest('DELETE', `/api/brain/spaces/${id}/entities/${ENTITY}?cascadeToken=any`), 409],
  } : {}),
});

/** The doors above that always follow links: each says that a later try can be answered. */
const ALONG_LINKS = ['graph_traverse', 'the REST door of a walk', 'delete_entity_preview', 'the REST door of a deletion\'s preview'];

describe('a space added to the settings file by hand', { skip }, () => {
  before(async () => { s = await openEditedServer({ name: 'handadded', networks: [netFixture(NET, { spaces: ['home'] })] }); });
  after(async () => { await s?.close(); });

  it('stays closed at every door while it holds a link from before 5.0, marked by the hand or not, and what stands beside it is served', async () => {
    const OLD = ['marked', 'unmarked'];
    for (const id of OLD) await s.plantOldList(id);
    const before = Object.fromEntries(await Promise.all(OLD.map(async id => [id, await s.held(id)])));
    await s.edit(file => {
      file.spaces.push(byHand('marked', { completeLinkage: true }), byHand('clean'),
        byHand('unmarked', { meta: { suppressEmbeddings: true, strictLinkage: false } }));
      file.networks[0].syncSchedule = '0 3 * * *';
    });

    const heard = await reloadHeard();
    assert.equal(heard.answer.status, 500, heard.answer.text);
    for (const id of OLD) {
      s.closed(id, 'after the reload');
      namedAsHoldingOldLinks(id, heard);
      const wrong = [];
      for (const [door, [write, status]] of Object.entries(doors(id, id === 'marked'))) {
        const answer = await write();
        const said = `${answer.text ?? ''} ${JSON.stringify(answer.body)}`;
        // A member's sender keeps what it holds at `space_held`; every other caller reads the reason and the space, and no door says that a later try is useless.
        const forThisReason = status === 423 ? answer.body?.code === 'space_held'
          : answer.body?.code === NOT_ASKED && answer.body.retryable !== false && said.includes(`'${id}'`)
            && (!ALONG_LINKS.includes(door) || answer.body.retryable === true);
        if ((answer.status ?? answer.code) !== status || !forThisReason) wrong.push(`${door}: ${answer.status ?? answer.code}, not ${status}: ${said}`);
      }
      assert.deepEqual(wrong, [], `a door of '${id}' answers otherwise`);
      assert.deepEqual(await s.held(id), before[id], `a record or a collection of '${id}' was changed`);
      assert.equal(heard.audited[id], 409, `the audit log says of '${id}': ${JSON.stringify(heard.audited)}`);
    }
    assert.equal(heard.audited['clean'], 200, JSON.stringify(heard.audited));
    await s.served('clean', 'beside two closed ones');
    const { scheduledSyncNetworks } = await import('../../server/dist/sync/scheduler.js');
    assert.deepEqual(scheduledSyncNetworks(), [NET], 'a schedule that the same edit changed is not armed');
    assert.equal(await metricSample(PENDING), 1, 'nothing outside the log shows that the edit is not in effect as a whole');

    // A save of the server and a change of the row through a door: the row stays, and neither brings a mark into the file.
    s.loader.saveConfig(s.loader.getConfig());
    const relabelled = await s.door.rest('PATCH', '/api/spaces/marked', { label: 'By a door' });
    assert.ok([200, 409].includes(relabelled.status), relabelled.text);
    for (const id of OLD) {
      assert.ok(savedRow(id), `'${id}' was dropped from the settings file`);
      assert.notEqual(savedRow(id).completeLinkage, true, `the settings file marks '${id}' although nobody converted its links`);
      s.closed(id, 'after a later save');
    }

    // The next reload asks again: what is still there still counts, and what is gone opens the space.
    await s.dropLists('marked');
    const second = await reloadHeard();
    assert.equal(second.answer.status, 500, second.answer.text);
    await s.served('marked', 'after its lists were gone');
    s.closed('unmarked', 'after the second reload');
    namedAsHoldingOldLinks('unmarked', second);
    assert.ok(!second.answer.body.error.includes("'marked'"), `the answer still names a space that is served: ${second.answer.body.error}`);
    await s.dropLists('unmarked');
    const third = await reloadHeard();
    assert.equal(third.answer.status, 200, third.answer.text);
    assert.deepEqual(third.audited, { unmarked: 200 });
    await s.served('unmarked', 'after its lists were gone');
    assert.equal(await metricSample(PENDING), 0);
  });

  it('is described by the admin guide with the step that the server names', () => {
    const guide = fs.readFileSync(path.resolve('docs/integration-guide/12-admin-api.md'), 'utf8').replace(/\s+/g, ' ');
    assert.match(guide, /start the same version again: if it ends, its last line says what to do/);
  });

  it('takes no import: the door refuses it before it reads the body, and an import behind an act of a space waits as before', { timeout: 120_000 }, async () => {
    await s.plantOldList('no-import');
    await s.edit(file => { file.spaces.push(byHand('no-import')); });
    assert.equal((await s.reload()).status, 500);
    const send = (id, body) => postBody(`${s.door.baseUrl}/api/admin/spaces/${id}/import`, body,
      { headers: { Authorization: `Bearer ${s.door.adminKey}` } });
    const spool = path.join(process.env['DATA_ROOT'], SPOOL_DIR_NAME);
    const spooled = () => (fs.existsSync(spool) ? fs.readdirSync(spool) : []);
    const before = await s.held('no-import');

    for (const [size, body] of [['a small', exportText({ facts: [fact('imported', 1)] })], ['a big', exportText({ facts: paddedFacts(16, 1 << 20) })]]) {
      const answer = await send('no-import', body);
      assert.equal(answer.status, 409, `${size} body: ${answer.status} ${answer.text ?? answer.error}`);
      assert.equal(answer.json.code, NOT_ASKED, answer.text);
      assert.ok(answer.json.error.includes('no-import'), answer.text);
      assert.deepEqual(spooled(), [], `${size} body was spooled`);
      assert.deepEqual(entriesOf(s.loader), [], 'an act was registered');
    }
    // The answer waits for no byte of the body: only the headers are sent.
    const unsent = http.request(`${s.door.baseUrl}/api/admin/spaces/no-import/import`, { method: 'POST',
      headers: { Authorization: `Bearer ${s.door.adminKey}`, 'Content-Type': 'application/json', 'Content-Length': 1000 } });
    let status;
    unsent.on('response', res => { res.resume(); status = res.statusCode; });
    unsent.on('error', () => {});
    unsent.flushHeaders();
    try { await waitFor(() => status !== undefined, 30_000, 20, undefined, { what: 'the answer to an import whose body was not sent' }); } finally { unsent.destroy(); }
    assert.equal(status, 409);
    assert.deepEqual(await s.held('no-import'), before);
    await s.dropLists('no-import');
    assert.equal((await s.reload()).status, 200);

    // A space that an act holds: the import is not refused, it waits behind the act.
    const proto = Object.getPrototypeOf(s.db.collection('x'));
    const real = proto.deleteMany;
    const gate = deferred();
    proto.deleteMany = async function parked(...args) {
      if (this.collectionName.startsWith('no-import_')) { gate.arrive(); await gate.promise; }
      return real.apply(this, args);
    };
    let wiped, imported;
    try {
      wiped = s.door.rest('POST', '/api/admin/spaces/no-import/wipe', { confirm: true });
      await Promise.race([gate.reached, wiped.then(a => assert.fail(`the wipe answered ${a.status} without deleting`))]);
      imported = send('no-import', exportText({ facts: [fact('imported', 1)] }));
      await waitFor(() => entriesOf(s.loader).some(e => e.kind === 'import'), 30_000, 20, undefined, { what: 'the import to queue behind the wipe' });
    } finally { gate.release(); proto.deleteMany = real; }
    assert.equal((await wiped).status, 200);
    const answer = await imported;
    assert.ok([200, 202].includes(answer.status), `${answer.status} ${answer.text}`);
    await waitFor(async () => (await s.db.collection('no-import_facts').countDocuments({ _id: 'imported' })) === 1, 30_000, 50, undefined, { what: 'the queued import to land' });
  });

  it('is closed by facts with links under the collection name from before 5.0 as well', async () => {
    await s.plantOldList('former', 'former_memories');
    await s.edit(file => { file.spaces.push(byHand('former', { completeLinkage: true })); });
    const heard = await reloadHeard();
    assert.equal(heard.answer.status, 500, heard.answer.text);
    s.closed('former', 'after the reload');
    namedAsHoldingOldLinks('former', heard);
    await s.dropLists('former', 'former_memories');
    assert.equal((await reloadHeard()).answer.status, 200);
    await s.served('former', 'after its lists were gone');
  });

  it('stays closed while the database does not answer the question, which is a failure of the store, and opens at the next reload', async () => {
    await s.edit(file => { file.spaces.push(byHand('silent', { completeLinkage: true })); });
    const proto = Object.getPrototypeOf(s.db.collection('x'));
    const real = proto.findOne;
    let asked = 0;
    proto.findOne = function scripted(...args) {
      if (this.collectionName !== 'silent_memories') return real.apply(this, args);
      asked++;
      return Promise.reject(new MongoNetworkError('driver words of a lost connection'));
    };
    let heard;
    try { heard = await reloadHeard(); } finally { proto.findOne = real; }
    assert.ok(asked > 0, 'the reload did not ask the space');
    assert.equal(heard.answer.status, 503, heard.answer.text);
    assert.ok(!heard.answer.text.includes('driver words'), heard.answer.text);
    s.closed('silent', 'after a question that failed');
    assert.equal(heard.audited['silent'], 503, JSON.stringify(heard.audited));
    assert.ok(heard.errors.some(l => l.includes("'silent'") && l.includes('could not')), heard.errors.join('\n'));
    assert.deepEqual(await s.held('silent'), {}, 'a space that nobody could ask was initialised');
    assert.equal((await reloadHeard()).answer.status, 200);
    await s.served('silent', 'after the store answered');
  });

  it('stays closed when the settings file cannot be written with its mark, and opens at the next reload', async () => {
    await s.edit(file => { file.spaces.push(byHand('unsaved')); });
    // Only the write that marks the space fails, so this is no question of a reload that could write nothing at all.
    const real = fs.writeFileSync;
    let failed = 0;
    fs.writeFileSync = function scripted(file, data, ...rest) {
      if (String(file).endsWith('config.json.tmp') && JSON.parse(String(data)).spaces.find(x => x.id === 'unsaved')?.completeLinkage === true) {
        failed++;
        throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO', syscall: 'write' });
      }
      return real.call(this, file, data, ...rest);
    };
    let heard;
    try { heard = await reloadHeard(); } finally { fs.writeFileSync = real; }
    assert.ok(failed > 0, 'no write tried to mark the space');
    assert.notEqual(heard.answer.status, 200, heard.answer.text);
    s.closed('unsaved', 'after the write of its mark failed');
    assert.equal((await reloadHeard()).answer.status, 200);
    await s.served('unsaved', 'after the file could be written');
    assert.deepEqual(saved().spaces.map(x => x.id).filter((id, i, all) => all.indexOf(id) !== i), [], 'a space is listed twice');
  });
});
