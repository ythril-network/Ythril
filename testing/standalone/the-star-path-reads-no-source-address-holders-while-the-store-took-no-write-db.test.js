/**
 * The star path's door asks the store which records hold a query's source addresses only when the store may have taken a write to the
 * space since it last asked, and every write, this process's or one it cannot see, is in the next answer (Q-961, slice S9a;
 * `server/src/rdf/star/verdict-mirror.ts`, `server/src/rdf/source-address-canonical.ts`, `server/src/rdf/sparql-answer.ts`).
 *
 * ## The rules
 *
 * a. **No holders lookup while nothing was written.** With `sparql.starPath` `on` and the snapshot current, a repeated star query naming an
 *    address from outside this instance sends no find for source-address holders to the space's record collections (`<space>_<kind>`,
 *    filter on `sourceAddresses`), and reads the oplog once: one judgement serves the holders and the verdict. Asked five times in a row,
 *    at least four send none (a write the database makes on its own between two asks costs one lookup and is no fault).
 * b. **A holder written behind the process's back is in the next answer.** A second client (`openFixtureMongo`) inserts a record holding
 *    an address the query names: the next answer is that record's, as the plain engine (`off`) answers.
 * c. **A holder written through this process's own door is in the next answer.** An Update states `<record> owl:sameAs <address>`.
 * d. **The oplog position is read before the holders.** A write between the two is then either in the holders read (it landed before
 *    the find) or after the held position (it is in the oplog entries the next query reads, and that query reads the holders again): it
 *    is never hidden. A planted write cannot be timed between two reads of one request from outside the process, so the rule is tested by
 *    its order: after a write to the space, the query's first oplog find starts before its first holders find, and it reads the holders
 *    again.
 * e. **`off` is unchanged.** With the star path off, every query reads the holders.
 * f. **The memory the held holders may take is `sparql.heldHoldersBytes`, followed on a reload.** No count of addresses caps it. Asked
 *    in turn, 250 addresses of 3 000 characters (about 1.5 MB held) are all held by default; with 1 MiB set by a reload the oldest are
 *    dropped, least recently used first, and a later ask of one reads the store again while the newest is still held; with 64 MiB set by
 *    a reload every one is held again. Every answer is the plain engine's, one address being held by a record.
 *
 * ## Seen red
 *
 * On ddc13172a: a fails (every ask sends one holders find per record kind) and d fails (the holders are read before the oplog: the
 * holders lookup runs before the verdict, which reads the oplog). b, c and e passed before: they are the guarantee the held holders keep.
 * f with a neighbour's full page of oplog entries before its first check and no second try (on 8fb16fb04's code): `4 !== 0` at `by default
 * the oldest of 250 long addresses is still held`, the failure shard 6 showed beside the steady-writes spec; f now runs each check again
 * only when the oplog took a full page during it (`onAQuietStore`).
 *
 * Run: a Mongo the harness accepts (a replica set member), npm run build:server, then
 *      node --test testing/standalone/the-star-path-reads-no-source-address-holders-while-the-store-took-no-write-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason, openFixtureMongo } from './_mongo-harness.mjs';
import { openStarSpace, RDFS_LABEL } from './_star-evaluator.mjs';
import { entityDoc } from './_triple-index-read.mjs';
import { setStarPath, setSparql, answeredByStar, untilSnapshotCurrent, answered, rowsOf } from './_star-path.mjs';

const skip = await mongoSkipReason();
const SUITE = 'q961-held-holders';
const S = 'q961-held-holders';
const ASKS = 5;
const OWL_SAME_AS = 'http://www.w3.org/2002/07/owl#sameAs';
const FOREIGN = 'http://q961-held.example.org/things/';
/** An address no record holds. */
const NOBODY = `${FOREIGN}nobody`;
let sp, other, client, writeKey;

/** A star query (its star variable is a subject variable) naming `address` in a node position, which the door resolves through its holders. */
const labelOf = (address) => `SELECT ?l WHERE { ?s <${RDFS_LABEL}> ?l . FILTER (?s = <${address}>) }`;
const ask = () => sp.d.sparqlPost(sp.readKey, S, labelOf(NOBODY));

/** The finds one call of `fn` sent: to the space's record collections for holders, and to the oplog, in the order they started. */
async function findsDuring(fn) {
  const seen = [];
  const listen = (ev) => {
    if (ev.commandName !== 'find') return;
    const coll = String(ev.command?.find ?? '');
    if (ev.databaseName === 'local' && coll === 'oplog.rs') seen.push('oplog');
    else if (coll.startsWith(`${S}_`) && Object.hasOwn(ev.command?.filter ?? {}, 'sourceAddresses')) seen.push('holders');
  };
  client.on('commandStarted', listen);
  try { await sp.d.door.commandsDuring(fn); } finally { client.off('commandStarted', listen); }
  return seen;
}

/** The newest oplog entry's position. */
const oplogNow = async () => (await client.db('local').collection('oplog.rs').find({}, { sort: { $natural: -1 }, limit: 1, projection: { ts: 1 } }).toArray())[0]?.ts;

/**
 * Run `step` (a pass and the checks on it) again when it failed while the oplog took a full page (`ENTRIES_READ` entries) after it began, at
 * most `tries` times. A full page holds nothing for the space (verdict-mirror.ts: "A full page, an unreadable oplog or a failed read holds
 * nothing for the space until the next query starts a hold again"), and the files of a CI shard share one Mongo: a neighbour writing 50
 * times a second dropped every held holder of this file in shard 6 of a 4-CPU run (`4 !== 0`, log
 * E:/TMP/Ythril/log/q961/s15-fix16/shard6-r2.log). A failure without a full page is the store's, and is thrown at once.
 * `burst`: write a neighbour's full page before the first try's checks (`neighbourPage`), so the case shows the rule each run.
 */
async function onAQuietStore(step, { tries = 4, burst = false } = {}) {
  const { ENTRIES_READ } = await import('../../server/dist/rdf/star/verdict-mirror.js');
  for (let attempt = 1; ; attempt++) {
    const from = await oplogNow();
    try { return await step(burst && attempt === 1 ? neighbourPage : async () => {}); } catch (e) {
      const page = await client.db('local').collection('oplog.rs').find({ ts: { $gt: from } }, { limit: ENTRIES_READ, projection: { ts: 1 } }).toArray();
      if (attempt >= tries || page.length < ENTRIES_READ) throw e;
    }
  }
}

/** A neighbour's full page: more oplog entries than one held judgement reads, written to a database of its own on the same Mongo. */
async function neighbourPage() {
  const { ENTRIES_READ } = await import('../../server/dist/rdf/star/verdict-mirror.js');
  const col = client.db(`${SUITE}-neighbour`).collection('writes');
  for (let n = 0; n < ENTRIES_READ + 50; n++) await col.insertOne({ n });
}

/** The answer to `text`, and the finds it sent. */
async function askCounted(text) {
  let r;
  const finds = await findsDuring(async () => { r = await answered(sp.d, sp.readKey, S, text); });
  return { r, finds, holders: finds.filter(f => f === 'holders').length, oplog: finds.filter(f => f === 'oplog').length };
}

describe('the star path reads no source-address holders while the store took no write', { skip, timeout: 300_000 }, () => {
  before(async () => {
    sp = await openStarSpace(SUITE, S, { monitorCommands: true });
    other = await openFixtureMongo(SUITE);
    client = (await import('../../server/dist/db/mongo.js')).getMongo();
    writeKey = (await sp.d.mint(`${SUITE}-write`, { [S]: sp.d.row({ knowledge: 'write', schema: 'read' }) })).key;
    setStarPath(sp.d, 'on');
  });
  after(async () => { await other?.close(); await sp?.d.close(); });

  it('a: a repeated star query sends no holders find while nothing was written', async () => {
    await untilSnapshotCurrent(sp.d, S, ask);
    await answered(sp.d, sp.readKey, S, labelOf(NOBODY));
    const seen = [];
    for (let i = 0; i < ASKS; i++) {
      const { r, holders, oplog } = await askCounted(labelOf(NOBODY));
      assert.ok(answeredByStar(r), `the star path answers ask ${i}: ${r.headers['server-timing']}`);
      assert.deepEqual(rowsOf(r), [], 'nobody holds the address');
      seen.push(`${holders} holders/${oplog} oplog`);
    }
    const quiet = seen.filter(s => s === '0 holders/1 oplog').length;
    assert.ok(quiet >= ASKS - 1, `finds per ask (a quiet ask sends no holders find and one oplog find): ${seen.join(', ')}`);
  });

  it('e: with the star path off, every query reads the holders', async () => {
    setStarPath(sp.d, 'off');
    try {
      const seen = [];
      for (let i = 0; i < 3; i++) seen.push((await askCounted(labelOf(NOBODY))).holders);
      assert.ok(seen.every(n => n > 0), `holders finds per ask with the star path off: ${seen.join(', ')}`);
    } finally { setStarPath(sp.d, 'on'); }
  });

  it('d: after a write, the oplog position is read before the holders, and the holders are read again', async () => {
    await untilSnapshotCurrent(sp.d, S, ask);
    await answered(sp.d, sp.readKey, S, labelOf(NOBODY));
    const before = (await askCounted(labelOf(NOBODY))).holders;
    // A write to a collection of the space that the index does not read: the store took a write, the answer stays.
    await other.col(`${S}_probe`).insertOne({ _id: `probe-${Date.now()}` });
    const { finds } = await askCounted(labelOf(NOBODY));
    const firstHolders = finds.indexOf('holders');
    assert.ok(firstHolders >= 0, `the query after a write reads the holders again: ${finds.join(', ')}`);
    const firstOplog = finds.indexOf('oplog');
    assert.ok(firstOplog >= 0 && firstOplog < firstHolders, `the oplog is read before the holders: ${finds.join(', ')}`);
    // Rule a states the quiet ask; here it only shows that the lookup after the write was caused by the write.
    assert.equal(before, 0, 'the holders were held before the write');
  });

  it('c: a holder written through this process\'s own door is in the next answer', async () => {
    const address = `${FOREIGN}by-own-door`;
    const person = sp.at('person-2');
    const name = rowsOf(await answered(sp.d, sp.readKey, S, labelOf(person)));
    assert.equal(name.length, 1, 'the person has one label');
    await untilSnapshotCurrent(sp.d, S, ask);
    for (let i = 0; i < 2; i++) assert.deepEqual(rowsOf(await answered(sp.d, sp.readKey, S, labelOf(address))), [], 'nobody holds the address yet');
    const u = await sp.d.sparqlUpdate('rest', writeKey, S, `INSERT DATA { <${person}> <${OWL_SAME_AS}> <${address}> }`);
    assert.equal(u.status, 200, `the Update is answered: ${u.text.slice(0, 300)}`);
    assert.deepEqual(rowsOf(await answered(sp.d, sp.readKey, S, labelOf(address))), name, 'the next answer is the holder\'s');
  });

  it('b: a holder written behind the process\'s back is in the next answer, as the plain engine answers', async () => {
    const address = `${FOREIGN}behind-the-back`;
    const name = 'Holds behind the back';
    await untilSnapshotCurrent(sp.d, S, ask);
    for (let i = 0; i < 2; i++) assert.deepEqual(rowsOf(await answered(sp.d, sp.readKey, S, labelOf(address))), [], 'nobody holds the address yet');
    const { appliedPos } = await other.col(`${S}_rdf_state`).findOne({ _id: 'state' });
    await other.col(`${S}_entities`).insertOne({ ...entityDoc(S, 'q961-held-behind', name, 'thing', {}, { pos: appliedPos + 1 }), sourceAddresses: [address] });
    const on = rowsOf(await answered(sp.d, sp.readKey, S, labelOf(address)));
    setStarPath(sp.d, 'off');
    let off;
    try { off = rowsOf(await answered(sp.d, sp.readKey, S, labelOf(address))); } finally { setStarPath(sp.d, 'on'); }
    assert.equal(off.length, 1, `the plain engine answers the holder: ${JSON.stringify(off)}`);
    assert.ok(off[0][0].includes(name), `the plain engine answers the holder's name: ${JSON.stringify(off)}`);
    assert.deepEqual(on, off, 'the star door answers as the plain engine');
  });

  it('f: the held holders weigh at most sparql.heldHoldersBytes, a reload changes it, and the least recently used go first', async () => {
    const COUNT = 250;
    const addresses = Array.from({ length: COUNT }, (_, i) => `${FOREIGN}long-${i}/${'a'.repeat(3_000)}`);
    const name = 'Holds a long address';
    await untilSnapshotCurrent(sp.d, S, ask);
    const { appliedPos } = await other.col(`${S}_rdf_state`).findOne({ _id: 'state' });
    await other.col(`${S}_entities`).insertOne({ ...entityDoc(S, 'q961-held-long', name, 'thing', {}, { pos: appliedPos + 1 }), sourceAddresses: [addresses[0]] });
    await untilSnapshotCurrent(sp.d, S, ask);
    /** Ask every address in turn; returns the answers' rows by address and the holders finds each ask sent. */
    const pass = async () => {
      const rows = [];
      const finds = [];
      for (const a of addresses) {
        const { r, holders } = await askCounted(labelOf(a));
        rows.push(rowsOf(r));
        finds.push(holders);
      }
      return { rows, finds };
    };
    const holdersOf = async (a) => (await askCounted(labelOf(a))).holders;
    const plain = async (a) => {
      setStarPath(sp.d, 'off');
      try { return rowsOf(await answered(sp.d, sp.readKey, S, labelOf(a))); } finally { setStarPath(sp.d, 'on'); }
    };
    try {
      // The default holds all of them: nothing is read again.
      setSparql(sp.d, { heldHoldersBytes: undefined });
      await onAQuietStore(async (neighbour) => {
        await pass();
        await neighbour();
        assert.equal(await holdersOf(addresses[0]), 0, 'by default the oldest of 250 long addresses is still held');
      }, { burst: true });

      // 1 MiB, by a reload: the 250 weigh over 1.5 MB, so the oldest are dropped and the newest stay. The map is rebuilt only when the
      // value changes, so a second try starts from the 64 MiB map and back.
      let onSmall;
      await onAQuietStore(async () => {
        setSparql(sp.d, { heldHoldersBytes: 67_108_864 });
        await askCounted(labelOf(addresses[0]));
        setSparql(sp.d, { heldHoldersBytes: 1_048_576 });
        const small = await pass();
        assert.ok(small.finds[0] > 0, 'the first ask after the reload reads the store');
        assert.equal(await holdersOf(addresses[COUNT - 1]), 0, 'the newest address is held within 1 MiB');
        assert.equal(await holdersOf(addresses[COUNT - 5]), 0, 'a recent address is held within 1 MiB');
        assert.ok(await holdersOf(addresses[1]) > 0, 'an old address was dropped to stay within 1 MiB, and is read again');
        onSmall = small.rows[0];
        assert.equal(onSmall.length, 1, `the holder of the first address is answered: ${JSON.stringify(onSmall)}`);
        assert.deepEqual(onSmall, await plain(addresses[0]), 'the answer after a drop is the plain engine\'s');
        assert.deepEqual(rowsOf(await answered(sp.d, sp.readKey, S, labelOf(addresses[0]))), onSmall, 'the answer after a drop is the same again');
      });

      // 64 MiB, by a reload: every one is held again.
      setSparql(sp.d, { heldHoldersBytes: 67_108_864 });
      await onAQuietStore(async () => {
        await pass();
        const big = await pass();
        assert.ok(big.finds.every(n => n === 0), `with 64 MiB every address is held: ${big.finds.join(',')}`);
        assert.deepEqual(big.rows[0], onSmall, 'the answers are the same with every address held');
      });
    } finally {
      setSparql(sp.d, { heldHoldersBytes: undefined });
      await client.db(`${SUITE}-neighbour`).dropDatabase();
    }
  });
});
