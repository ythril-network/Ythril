/**
 * A failing or hung space does not stop either background scanner's pass over the others — `Q-274`, `Q-358`, bundle-53 G16.
 *
 * ## The defect it prevents
 *
 * The duplicate scanner (`brain/dupe-scanner.ts`) and the contradiction scanner (`brain/contradiction-scanner.ts`) each walk every
 * concrete space once a night, and each had its own answer to "what if one space fails": a `try`/`catch` in the loop that said
 * one line per pass, every pass, in words of its own — and no answer at all to "what if one read HANGS". A space whose read never
 * returned held the pass, and the schedule's single-flight guard (`runExclusive`) then skipped every later night against it.
 * Inside a seed the same shape hid one level down: a per-seed `catch {}` ("no stored vector, record merged away, or search
 * failed") read a TIMEOUT as one record's trouble, so a space that hung paid one bound for each of its records.
 *
 * ## What is held, for each scanner (the table below is derived from the scanners, not typed per case)
 *
 *  - a space whose read FAILS is reported once, in the shared reporter's words (`<step> failed for space '<id>': … — retried next
 *    cycle`), a second pass says nothing again inside the window, and the space after it is still scanned (its cursor moves);
 *  - a space whose read HANGS ends at the housekeeping bound, not at the stall, is reported once with the bound in the line, and
 *    the space after it is scanned;
 *  - a TIMEOUT inside a seed's own reads ends the SPACE: the space's remaining seeds are not asked (one bound spent, not one per
 *    record), and it is reported once. A record with no stored vector (`NotFoundError`) is the expected skip and is not a failure
 *    of its space; any OTHER failure of a seed is said once under its type (not once per seed, and no longer not at all), and the
 *    cursor still moves past it, so one record that fails every night cannot hold the scan.
 *
 * ## The stub, and why there is none
 *
 * Nothing here needs an embedder: the scan walks records by position and a record with no stored vector is skipped per seed
 * (`findSimilar` throws `NotFoundError`), which is the cheapest honest stand-in for "the model has not embedded it yet". What the
 * test observes is the CURSOR (`ythril_dupe_scan_state`), which moves past a seed that was asked, and the log.
 *
 * ## What a stall costs
 *
 * `withStalledReads` makes a source document cost a read one sleep, but only for a document that matches the READER's filter; the
 * scanner's batch read is `{ pos in the settled range }` (no `spaceId`: the collection is the space's own, and a constant field would
 * stop the keyset index covering the read), so the hung space is stalled over `seed` documents that match it and the guard reads with
 * that filter (`readerFilter`), built by the keyset module as the scanners build it. The fixture's own default seeds carry no `seq`
 * in range and would cost the scan nothing.
 *
 * ## Why it is a helper (bundle-445)
 *
 * One file held both scanners and took 72.1 s crowded on main CI 47449762418, over the 60 s per-file budget. Each scanner is a shard file of its
 * own (`a-failing-space-does-not-stop-the-<scanner>-scanner-db.test.js`) that declares the cases {@link scannerIsolationCases} returns for its
 * prefix (the cases are data here and declared in the test file, so node records them under the file that ran them); the dupe
 * shard holds that the shard files name every scanner exactly once. A process per scanner also keeps the `findOne` patch and the process-wide
 * quarantine of a hung space to one scanner.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then one of the shard files
 * (requires a prior `npm run build:server`)
 */
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor } from './_push-door.mjs';
import { withWriteBound, settleWithin, withCollectionAsView } from './_write-faults.mjs';
import { withStalledReads, HUNG_READ_STALL_MS, hungReadLookMs } from './_stalled-reads.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { searchPresenceSettled } from './_search-presence-settled.mjs';

const skip = await mongoSkipReason();
const BOUND_MS = 1000;
/** How long the hung read stalls: the shared figure and the rule for its length are `HUNG_READ_STALL_MS` and `hungReadLookMs` in `_stalled-reads.mjs`. */
const STALL_MS = HUNG_READ_STALL_MS;
/** What `withStalledReads` costs one source document, ms (`_stalled-reads.mjs`). */
const STALL_STEP_MS = 200;
const SEEDS = 4;

/**
 * The scanners, as this file asks them. Each has its OWN spaces: a hung space is quarantined for a minute by the process-wide
 * walk, and a second scanner over the same id would be skipped instead of tried.
 */
const SCANNERS = [
  {
    name: 'dupe scanner', step: 'Dupe scan', prefix: 'dupe',
    load: () => import('../../server/dist/brain/dupe-scanner.js').then(m => m.runDupeScanAllSpaces),
    cursorId: (space) => `${space}:fact`,
    summary: (lines) => lines.some(l => /Dupe scan 'scan-ok': scanned 3, pairs 0$/.test(l)),
  },
  {
    name: 'contradiction scanner', step: 'Contradiction scan', prefix: 'contra',
    load: () => import('../../server/dist/brain/contradiction-scanner.js').then(m => m.runContradictionScanAllSpaces),
    cursorId: (space) => `${space}:fact:contradiction`,
    summary: (lines) => lines.some(l => /Contradiction scan: scanned 3, /.test(l)),
  },
];
const FAIL = (s) => `${s.prefix}-fail`;
const HANG = (s) => `${s.prefix}-hang`;
const SEEDTO = (s) => `${s.prefix}-seedto`;
const SEEDFAIL = (s) => `${s.prefix}-seedfail`;
/** Last in the config, so a pass that stops at the first failure leaves exactly this one unscanned. */
const OK = 'scan-ok';
/** The scanners by prefix, for the shard files and their coverage check. */
export const SCANNER_PREFIXES = Object.freeze(SCANNERS.map(s => s.prefix));

// A scanner reads by POSITION (bundle-81), and a carried row's position is its seq.
const fact = (space, i) => ({ _id: `${space}-f${i}`, spaceId: space, fact: `fact ${i} of ${space}`, seq: i, pos: i, posAtSeq: i, createdAt: '2025-01-01T00:00:00.000Z' });

/**
 * The cases for the scanner `prefix` names (one of {@link SCANNER_PREFIXES}), as data the shard file declares:
 * `{ title, skip, before, after, beforeEach, scanner, beforeScanner, cases: [{ title, options, fn }] }`. THROWS for any other prefix, so a
 * shard file with a typo fails loudly.
 *
 * @param {string} prefix
 */
export function scannerIsolationCases(prefix) {
  const scanner = SCANNERS.find(s => s.prefix === prefix);
  if (!scanner) throw new Error(`no scanner has the prefix ${JSON.stringify(prefix)}; the prefixes are ${SCANNER_PREFIXES.join(', ')}`);
  const ALL = [FAIL(scanner), HANG(scanner), SEEDTO(scanner), SEEDFAIL(scanner), OK];
  const suite = { title: `a failing or hung space does not stop the ${scanner.name}`, skip, scanner: scanner.name, cases: [] };
  const it = (title, options, fn) => suite.cases.push({ title, options, fn });
  let door; let proto; let realFindOne; let StoreTimeout;
  /**
   * The `findOne` calls the patch saw, per collection, and the collections it is armed to answer with a timeout. A case arms its collection once
   * `searchPresenceSettled` has answered: every write is followed by one read of its own (does the collection need a search index?), which is not the scan's.
   */
  const findOneSeen = new Map();
  const armed = new Map();

  suite.before = async () => {
    // Each name a literal, so the harness-name sweep (a-db-harness-name-is-unique) sees both claims; a third scanner adds its own here.
    door = await openPushDoor({ suite: scanner.prefix === 'dupe' ? 'scanisol-dupe' : 'scanisol-contra', spaces: ALL.map(id => ({ id, label: id, folders: [] })) });
    const available = await door.mongo.checkVectorSearchAvailability();
    assert.equal(available.available, true, 'the harness Mongo has no $vectorSearch: the scanners return before reading anything, so every case below would pass for no reason');
    ({ StoreTimeout } = await import('../../server/dist/db/write-timeout.js'));
    const { raiseVersionTo } = await import('../../server/dist/util/version-stamp.js');
    for (const space of ALL) await raiseVersionTo(space, 20);
    // No bound is set here: only the HANGS case needs the short one (`withWriteBound`), and every other case runs at the product's own, so an
    // ordinary read of a healthy space on a loaded host cannot run past a 1 s bound and stop a pass that planted some other fault.
    proto = Object.getPrototypeOf(door.mongo.col('probe'));
    realFindOne = proto.findOne;
    proto.findOne = function recording(filter, ...rest) {
      const name = this.collectionName;
      // Only the reads made while a case has armed the collection: the fixture's own deletes and inserts read too.
      if (armed.has(name)) {
        findOneSeen.set(name, (findOneSeen.get(name) ?? 0) + 1);
        return Promise.reject(armed.get(name)());
      }
      return realFindOne.call(this, filter, ...rest);
    };
  };
  suite.after = async () => {
    if (proto && realFindOne) proto.findOne = realFindOne;
    await door?.close();
  };
  suite.beforeEach = async () => {
    findOneSeen.clear();
    armed.clear();
    await door.mongo.col('ythril_dupe_scan_state').deleteMany({});
    await door.coll(OK, 'facts').deleteMany({});
    await door.coll(OK, 'facts').insertMany([1, 2, 3].map(i => fact(OK, i)));
  };

  const cursorOf = async (of, space) => (await door.mongo.col('ythril_dupe_scan_state').findOne({ _id: of.cursorId(space) }))?.cursorSeq ?? null;
  const said = (lines, step, space) => lines.filter(l => l.includes(`${step} failed for space '${space}'`));

  let run;
  suite.beforeScanner = async () => { run = await scanner.load(); };

  it('a space whose read FAILS is reported once in the shared words, and the space behind it is scanned', { timeout: 60_000 }, async () => {
    const space = FAIL(scanner);
    const db = door.mongo.getDb();
    await db.collection(`${space}_facts_src`).insertOne({ _id: 'bad', spaceId: space, seq: 1, pos: 1, posAtSeq: 1, f: 'not a number' });
    let first; let second;
    try {
      // The stage sits on the SOURCE and the scanner's batch filter on the view: the read throws when the bad document reaches it.
      await withCollectionAsView(db, `${space}_facts`, `${space}_facts_src`, async () => {
        first = await logLinesDuring(() => run());
        second = await logLinesDuring(() => run());
      }, { pipeline: [{ $addFields: { _x: { $toInt: '$f' } } }] });
    } finally {
      await db.collection(`${space}_facts_src`).drop().catch(() => {});
    }
    assert.equal(await cursorOf(scanner, OK), 3, 'the space behind the failing one sits after it in the config and was not scanned');
    assert.ok(scanner.summary(first.lines), `the pass still reports what it scanned: ${first.lines.join(' | ')}`);
    const said1 = said(first.lines, scanner.step, space);
    assert.equal(said1.length, 1, `one line, in the reporter's words: ${first.lines.join(' | ')}`);
    assert.match(said1[0], /— retried next cycle$/, 'and when it is tried again');
    assert.equal(said(second.lines, scanner.step, space).length, 0, 'a failure that repeats is a rate, not a line, inside the reporter\'s window');
  });

  it('a space whose read HANGS ends at the housekeeping bound, is reported once, and the space behind it is scanned', { timeout: 60_000 }, async () => {
    const space = HANG(scanner);
    const db = door.mongo.getDb();
    // The scanner's own batch read, built by the function the scanners' reader builds it with (`positionKeysetFilters`,
    // `util/position-keyset.ts`, reached through `readAfterPosition` by `brain/dupe-scanner.ts` and `brain/contradiction-scanner.ts`), from the cursor a fresh
    // space starts at and below the settled cap: not a copy of what the seeds happen to match.
    const { positionKeysetFilters } = await import('../../server/dist/util/position-keyset.js');
    const { settledPositionCap } = await import('../../server/dist/util/position-clock.js');
    const { recordPositions } = await import('../../server/dist/sync/record-position-stream.js');
    const readerFilter = positionKeysetFilters({ pos: 0 }, await settledPositionCap(recordPositions, space)).range;
    // Documents that filter lets through, so each one pays the sleep (the fixture's own default seeds carry no `spaceId`).
    const seed = Array.from({ length: Math.ceil(STALL_MS / STALL_STEP_MS) }, (_, i) => fact(space, i + 1));
    const lookMs = await hungReadLookMs({ boundMs: BOUND_MS, stallMs: STALL_MS });
    let outcome; let lines;
    // The one case that needs the short bound: it asserts the pass ends at it.
    await withWriteBound({ housekeepingOpMs: BOUND_MS }, () => withStalledReads(db, `${space}_facts`, `${space}_facts_src`, { ms: STALL_MS, readerFilter, seed }, async () => {
      ({ lines, result: outcome } = await logLinesDuring(() => settleWithin(run(), lookMs)));
      if (!outcome.settled) await outcome.rest;   // the stall's own end is waited for before the view is put back
    }));
    assert.ok(outcome.settled, `the pass was still waiting after ${outcome.elapsedMs} ms on a read that stalls for ${STALL_MS} ms: nothing ended it at the ${BOUND_MS} ms bound`);
    assert.equal(outcome.ok, true, `the pass returns for a hung space: ${outcome.error}`);
    assert.equal(await cursorOf(scanner, OK), 3, 'the space behind the hung one was not scanned');
    const said1 = said(lines, scanner.step, space);
    assert.equal(said1.length, 1, `reported once: ${lines.join(' | ')}`);
    assert.match(said1[0], new RegExp(`time bound of ${BOUND_MS} ms`), 'in the words of the bound it ran into');
  });

  it('a timeout inside a seed ends the SPACE after ONE read; a seed with no stored vector is merely skipped', { timeout: 60_000 }, async () => {
    const space = SEEDTO(scanner);
    await door.coll(space, 'facts').deleteMany({});
    await door.coll(space, 'facts').insertMany(Array.from({ length: SEEDS }, (_, i) => fact(space, i + 1)));
    await searchPresenceSettled(space);
    armed.set(`${space}_facts`, () => new StoreTimeout(`the read of ${space}_facts`));
    let lines;
    try {
      ({ lines } = await logLinesDuring(() => run()));
    } finally {
      armed.clear();
      // Left behind, the seeds would be scanned (and counted) by the next scanner's pass.
      await door.coll(space, 'facts').deleteMany({});
    }

    assert.equal(findOneSeen.get(`${space}_facts`), 1,
      `the space's seeds were asked ${findOneSeen.get(`${space}_facts`)} times: a timeout was read as one record's trouble and the scan paid for each of its ${SEEDS} records`);
    const said1 = said(lines, scanner.step, space);
    assert.equal(said1.length, 1, `the space is reported once: ${lines.join(' | ')}`);
    assert.equal(await cursorOf(scanner, space), null, 'the cursor moved past a seed that was never answered');
    assert.equal(await cursorOf(scanner, OK), 3, 'the space behind it was scanned');
    assert.equal(said(lines, scanner.step, OK).length, 0, 'a record with no stored vector is skipped, not a failure of its space');
  });

  it('an ordinary failure of a seed is said ONCE under its type, the other seeds are still asked, and the cursor moves past them', { timeout: 60_000 }, async () => {
    const space = SEEDFAIL(scanner);
    await door.coll(space, 'facts').deleteMany({});
    await door.coll(space, 'facts').insertMany(Array.from({ length: SEEDS }, (_, i) => fact(space, i + 1)));
    await searchPresenceSettled(space);
    armed.set(`${space}_facts`, () => new Error('this seed cannot be read'));
    let lines;
    try {
      ({ lines } = await logLinesDuring(() => run()));
    } finally {
      armed.clear();
      await door.coll(space, 'facts').deleteMany({});
    }
    const said1 = lines.filter(l => l.includes(`${scanner.step} failed for space '${space}' (fact)`));
    assert.equal(said1.length, 1, `one line naming the unit, not one per seed and not silence: ${lines.join(' | ')}`);
    assert.match(said1[0], /— retried next cycle$/);
    assert.equal(findOneSeen.get(`${space}_facts`), SEEDS, 'a seed that failed ended the scan of the seeds behind it');
    assert.equal(await cursorOf(scanner, space), SEEDS, 'a seed that fails every time would hold the cursor: it moves past it, as it always did');
    assert.equal(await cursorOf(scanner, OK), 3, 'the space behind it was scanned');
  });
  return suite;
}
