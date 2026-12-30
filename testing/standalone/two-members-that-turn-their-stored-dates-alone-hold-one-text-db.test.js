/**
 * Two members of a network turn the dates they already store by themselves, while they sync, are edited, restored and moved between releases, and
 * end with one text, one version and one root (Q-631).
 *
 * ## The invariant
 *
 * From 7.0 each instance reads its stored entries once and turns every date with one clear meaning into the standard form, IN PLACE: no new version,
 * nothing sent. That is right only if two members that held one entry still hold one entry afterwards, whatever happened in between. So, once both
 * passes have ended and both have exchanged what they hold:
 *
 * 1. both hold the same entries, each with the same text, title and version, and their roots are equal;
 * 2. the text of a clear date is the standard form, that of an unclear one is as it was sent;
 * 3. no version appears that nobody wrote: an entry has an open version exactly where two contents exist, and each content once;
 * 4. the pass alone changes neither the version nor `updatedAt` of an entry;
 * 5. and it ends: the pass of a member finishes, a member whose pass has not ended answers `503` and keeps nothing of the page, and one whose pass
 *    has ended takes it.
 *
 * ## How it is searched
 *
 * Seeded random schedules over the real writers, planners and stores of two instances (`_mesh-members.mjs`). A schedule is a list of steps made from
 * its seed alone: a pass goes on for a few entries, the author of an entry gives it a new title, a page is carried one way, a member is restored
 * from a backup of 6.x, a member goes back to 6.x, writes an entry there and returns. A failing schedule is shortened, step by step, to the shortest
 * one that still fails, and the message is that list.
 *
 * A page carries what the other member has not read yet: the entries whose position is above its mark, as the real doors serve them. An entry that was
 * sent before the upgrade is not sent again unless its member gives it a new position.
 *
 * Each start is one state a network can be in on the day of the upgrade; `STARTS` says which. Two members differ in an entry only while a copy is
 * still on its way from one to the other: a release before 7.0 settles it when that copy arrives. The floors at the end keep a rule that refuses
 * everything, or a schedule that never carries a page, from passing.
 *
 * Not here: the serving half of the doors, which answers `503` by the same question, and a backup taken by 7.0.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/two-members-that-turn-their-stored-dates-alone-hold-one-text-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { clubNetworkOf, memberIdOf, startMember } from './_mesh-members.mjs';

const skip = await mongoSkipReason();
// This process only derives ids of open versions, but the server's modules read CONFIG_PATH when they are imported.
process.env.CONFIG_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'q631-dates-parent-')), 'config.json');
const { FORK_KINDS, forkIdOfBody, initForkFixtures } = await import('./_fork-kinds.mjs');
const { MAX_FORKS_PER_RECORD } = await import('../../server/dist/sync/upsert-plan.js');

const SPACE = 'q631dates';
const IDS = { a: memberIdOf('q631dates_a'), b: memberIdOf('q631dates_b') };
const NAMES = Object.keys(IDS);
const other = (name) => (name === 'a' ? 'b' : 'a');

/** The dates of the entries as 6.x stored them, and as every member of 7.0 holds them after its pass. */
const DATES = [
  { startsAt: ['24.12.2026', '2026-12-24'] },
  { startsAt: ['2026-12-24T10:00+01:00', '2026-12-24T09:00:00.000Z'], endsAt: ['24 grudnia 2026', '2026-12-24'] },
  { startsAt: ['2026-12-24', '2026-12-24'] },
  { startsAt: ['2026-12-24T09:00:00.000Z', '2026-12-24T09:00:00.000Z'], until: ['Dec 31, 2026', '2026-12-31'] },
  { startsAt: ['03/04/2026', '03/04/2026'] },
  { startsAt: ['2026-12-24T10:00', '2026-12-24T10:00'], endsAt: ['31.12.2026', '2026-12-31'] },
  { startsAt: ['some time in spring', 'some time in spring'], until: ['tomorrow', 'tomorrow'] },
  { startsAt: ['2026-12-24T00:00:00+02:00', '2026-12-23T22:00:00.000Z'] },
];
const ENTRIES = DATES.map((dates, i) => ({ id: `entry-${i}`, author: NAMES[i % NAMES.length], dates }));
const FIRST_SEQ = 5;
/** The version counter both members start with, above every stored version. */
const COUNTER = 100;
/** How far each member had read the other's stream on the day of the upgrade, and the position of an entry that is still on its way. */
const READ_BEFORE = 10, ON_ITS_WAY = 20;

const datesAs = (form, { startsAt, endsAt, until }) => ({
  startsAt: startsAt[form], ...(endsAt ? { endsAt: endsAt[form] } : {}), ...(until ? { recurrence: { freq: 'weekly', interval: 1, until: until[form] } } : {}),
});
const SENT = 0, KEPT = 1;

/** Entry `e` as 6.x stored it. Its position is its version, as the first carry leaves it. */
const rowOf = (e, extra = {}) => FORK_KINDS.chrono.row(SPACE, e.id, FIRST_SEQ, {
  author: { instanceId: IDS[e.author], instanceLabel: e.author.toUpperCase() }, pos: FIRST_SEQ, posAtSeq: FIRST_SEQ, ...datesAs(SENT, e.dates), ...extra,
});
/** An open version of `parent` with the body of `row`, set aside after `parent` was stored: the id is made from the text as it was sent. */
function versionOf(parent, row) {
  const fork = { ...row, forkOf: parent._id, forkAt: parent.seq, seq: parent.seq + 1, pos: parent.pos + 1, posAtSeq: parent.seq + 1 };
  delete fork._id;
  return { _id: forkIdOfBody('chrono', parent._id, fork), ...fork };
}

const FIRST = ENTRIES[0];
/** The second content of the first entry, written by the other member at the same version; it differs in its date alone, or in its title too. */
const SECOND_CONTENT = { startsAt: '25 Dec 2026', author: { instanceId: IDS[other(FIRST.author)], instanceLabel: other(FIRST.author).toUpperCase() } };
/** How both contents of the first entry read after the pass. */
const FIRST_CONTENTS = ['2026-12-24', '2026-12-25'];
/** The day of the open versions that only fill the places. */
const ANOTHER_DAY = '2026-12-31';

/** The state of the network on the day of the upgrade: what each member stores, and how many contents its first entry has. */
const STARTS = {
  'both hold the same entries': () => {
    const rows = ENTRIES.map(e => rowOf(e));
    return { a: rows, b: rows, contents: [FIRST_CONTENTS[0]] };
  },
  'two members changed one entry and have not met since': () => {
    const rest = ENTRIES.slice(1).map(e => rowOf(e));
    return { a: [rowOf(FIRST, { pos: ON_ITS_WAY }), ...rest], b: [rowOf(FIRST, { ...SECOND_CONTENT, pos: ON_ITS_WAY }), ...rest], contents: FIRST_CONTENTS };
  },
  'both hold one entry with the same open version': () => {
    const rows = [...ENTRIES.map(e => rowOf(e)), versionOf(rowOf(FIRST), rowOf(FIRST, SECOND_CONTENT))];
    return { a: rows, b: rows, contents: FIRST_CONTENTS };
  },
  'one member holds both versions, the other has its own alone': () => {
    const rest = ENTRIES.slice(1).map(e => rowOf(e));
    const mine = rowOf(FIRST, { pos: ON_ITS_WAY }), theirs = rowOf(FIRST, SECOND_CONTENT);
    return { a: [mine, versionOf(mine, theirs), ...rest], b: [theirs, ...rest], contents: FIRST_CONTENTS };
  },
  // Which content is the entry goes by the texts, and turned texts can order the other way round: the start above with the contents exchanged.
  'one member holds both versions of the contents exchanged, the other has its own alone': () => {
    const rest = ENTRIES.slice(1).map(e => rowOf(e));
    const mine = rowOf(FIRST, { ...SECOND_CONTENT, pos: ON_ITS_WAY }), theirs = rowOf(FIRST);
    return { a: [mine, versionOf(mine, theirs), ...rest], b: [theirs, ...rest], contents: FIRST_CONTENTS };
  },
};
// The same two where the entry has as many open versions as it may have, so that a second text of one content finds no place of its own.
for (const start of ['one member holds both versions, the other has its own alone', 'one member holds both versions of the contents exchanged, the other has its own alone']) {
  STARTS[`${start}, beside the most open versions`] = () => {
    const { a, b, contents } = STARTS[start]();
    const beside = Array.from({ length: MAX_FORKS_PER_RECORD - 1 }, (_, i) => versionOf(rowOf(FIRST), rowOf(FIRST, { startsAt: ANOTHER_DAY, title: `title of ${i}` })));
    return { a: [...a, ...beside], b: [...b, ...beside], contents: [...contents, ...beside.map(() => ANOTHER_DAY)] };
  };
}

/** How often each kind of step is drawn. */
const MIXES = {
  quiet: { read: 6, carry: 5, edit: 0, restore: 0, back: 0 },
  'steady writes': { read: 4, carry: 6, edit: 6, restore: 0, back: 0 },
  'restored and moved back': { read: 5, carry: 5, edit: 3, restore: 2, back: 2 },
};
const SEEDS = 5;
/** So many steps, and passes of up to all entries at once, that both members have ended theirs and exchange a page or two before the schedule does. */
const STEPS = 24;

/** Numbers from 0 to 1, the same ones for the same seed (mulberry32). */
function randomFrom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The steps of one schedule, from its seed and its mix alone. */
function scheduleOf(seed, mix) {
  const random = randomFrom(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const kinds = Object.entries(MIXES[mix]).flatMap(([kind, weight]) => Array(weight).fill(kind));
  return Array.from({ length: STEPS }, () => {
    const kind = pick(kinds);
    const at = pick(NAMES);
    if (kind === 'read') return { kind, at, rows: 1 + Math.floor(random() * ENTRIES.length) };
    // The first entry is left alone where it has two contents: a new title on one of them would be a third.
    if (kind === 'edit' || kind === 'back') return { kind, entry: pick(ENTRIES.slice(1)).id };
    return { kind, at };
  });
}
const say = (s) => [s.kind, s.at, s.entry, s.rows].filter(x => x !== undefined).join(' ');

const inst = {};
const seen = { carried: 0, brought: 0, held: 0, edited: 0, restored: 0, back: 0, passesCut: 0 };

/** The parts of an entry both members must agree on. */
const shared = ({ _id, seq, title, startsAt, endsAt, recurrence, updatedAt, forkOf }) => ({ _id, seq, title, startsAt, endsAt, recurrence, updatedAt, forkOf });
const rowsAt = async (name) => (await inst[name].call('rows', { family: 'chrono' })).map(shared);

async function store(name, rows) {
  await inst[name].call('wipe');
  await inst[name].call('seed', { family: 'chrono', rows });
  await inst[name].call('counter', { seq: COUNTER });
  await inst[name].call('startOfDates');
}

/** Play `steps` on the two members, let both come to rest, and answer what is wrong, or null. */
async function play(start, steps, count) {
  const at = STARTS[start]();
  const read = { a: false, b: false };
  /** How far each member has read the stream of the other. */
  const heard = { a: READ_BEFORE, b: READ_BEFORE };
  const newest = new Map();
  for (const name of NAMES) await store(name, at[name]);

  const goOn = async (name, rows) => {
    // As the server does: a space whose pass has ended is not held any more, and nothing reads it again.
    if (read[name]) return;
    const { finished } = await inst[name].call('readDates', { rows });
    if (!finished) count('passesCut');
    read[name] = finished;
  };
  const carry = async (from) => {
    // A member serves nothing before its own pass has ended.
    if (!read[from]) return null;
    const to = other(from);
    const { docs, upTo } = await inst[from].call('serveAfter', { family: 'chrono', after: heard[to] });
    const { code } = await inst[to].call('receive', { from: inst[from].id, family: 'chrono', docs });
    count(read[to] ? 'carried' : 'held');
    if (read[to] && docs.length > 0) count('brought');
    const expected = read[to] ? 200 : 503;
    if (code === 200) heard[to] = upTo;
    return code === expected ? null : `a page from ${from} to ${to}, whose pass has ${read[to] ? '' : 'not '}ended, was answered ${code}`;
  };
  /** The author's copy of an entry when nobody holds a newer one, so that no two people write one version. */
  const authorsCopy = async (entry) => {
    const { author } = ENTRIES.find(e => e.id === entry);
    const [mine, theirs] = await Promise.all([author, other(author)].map(name => inst[name].call('row', { family: 'chrono', id: entry })));
    return mine.seq >= theirs.seq && mine.seq >= (newest.get(entry) ?? 0) ? { author, row: mine } : null;
  };

  for (const [i, step] of steps.entries()) {
    if (step.kind === 'read') await goOn(step.at, step.rows);
    if (step.kind === 'carry') { const wrong = await carry(step.at); if (wrong) return wrong; }
    // A restored member reads the other's stream from its beginning; the other goes on from where it was.
    if (step.kind === 'restore') { await store(step.at, at[step.at]); read[step.at] = false; heard[step.at] = 0; count('restored'); }
    if (step.kind === 'edit') {
      const mine = await authorsCopy(step.entry);
      if (!mine) continue;
      newest.set(step.entry, await inst[mine.author].call('edit', { id: step.entry, title: `title ${i}` }));
      count('edited');
    }
    if (step.kind === 'back') {
      const mine = await authorsCopy(step.entry);
      if (!mine) continue;
      const { dates } = ENTRIES.find(e => e.id === step.entry);
      const row = { ...mine.row, ...datesAs(SENT, dates), title: `title ${i}`, seq: mine.row.seq + 1 };
      await inst[mine.author].call('storedBy6', { family: 'chrono', row });
      await inst[mine.author].call('startOfDates');
      newest.set(step.entry, row.seq);
      read[mine.author] = false;
      count('back');
    }
  }

  // To rest: both passes end, then each hears the other until nothing can be new.
  for (const name of NAMES) {
    for (let turn = 0; turn < ENTRIES.length && !read[name]; turn++) await goOn(name, ENTRIES.length);
    if (!read[name]) return `the pass of ${name} did not end`;
  }
  const before = Object.fromEntries(await Promise.all(NAMES.map(async name => [name, await rowsAt(name)])));
  for (let round = 0; round < 3; round++) {
    for (const name of NAMES) { const wrong = await carry(name); if (wrong) return wrong; }
  }
  return judge(before, { a: await rowsAt('a'), b: await rowsAt('b') }, at.contents);
}

/** What is wrong with the two members at rest, or null. `before` is what each held when its pass had ended and the last exchange began. */
async function judge(before, rows, contents) {
  const roots = await Promise.all(NAMES.map(name => inst[name].call('root')));
  const problems = [];
  const expect = (actual, expected, what) => {
    try { assert.deepEqual(actual, expected); } catch { problems.push(`${what}: ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`); }
  };
  expect(rows.b, rows.a, 'b holds something else than a');
  expect(roots[1], roots[0], 'the root of b is not that of a');
  for (const name of NAMES) {
    for (const e of ENTRIES) {
      const versions = rows[name].filter(r => r._id === e.id || r.forkOf === e.id);
      const main = versions.find(r => r._id === e.id);
      if (!main) { problems.push(`${name} has lost ${e.id}`); continue; }
      if (e === FIRST) {
        // The text of an open version stays as it was sent, so its content is read, not its text.
        const kept = { '24.12.2026': '2026-12-24', '25 Dec 2026': '2026-12-25' };
        expect(versions.map(r => kept[r.startsAt] ?? r.startsAt).sort(), contents, `${name}: the contents of ${e.id}`);
        expect(Object.values(kept).includes(main.startsAt), true, `${name}: ${e.id} is in the standard form`);
        continue;
      }
      expect(versions.length, 1, `${name}: ${e.id} has a version nobody wrote`);
      const { startsAt, endsAt, recurrence } = main;
      expect({ startsAt, endsAt, recurrence }, { endsAt: undefined, recurrence: undefined, ...datesAs(KEPT, e.dates) }, `${name}: the dates of ${e.id}`);
      const held = NAMES.map(n => before[n].find(r => r._id === e.id)).sort((x, y) => y.seq - x.seq)[0];
      expect([main.seq, main.title], [held.seq, held.title], `${name}: the newest version of ${e.id}`);
      if (main.seq === FIRST_SEQ) expect(main.updatedAt, rowOf(e).updatedAt, `${name}: ${e.id} was changed by nobody`);
    }
  }
  return problems.length > 0 ? problems.slice(0, 4).join('\n') : null;
}

/** The shortest schedule found that still fails: steps are taken out one by one while the rest fails. */
async function shorten(start, steps) {
  let shortest = steps;
  for (let i = shortest.length - 1; i >= 0; i--) {
    const without = shortest.filter((_, k) => k !== i);
    if (await play(start, without, () => {})) shortest = without;
  }
  return shortest;
}

describe('two members that turn their stored dates by themselves hold one text', { skip }, () => {
  before(async () => {
    await initForkFixtures();
    const startOf = (name) => ({ name, space: SPACE, networks: [clubNetworkOf('q631-dates-net', SPACE, IDS, name)] });
    await Promise.all([
      startMember({ suite: 'q631dates_a', ...startOf('a') }).then(m => { inst.a = m; }),
      startMember({ suite: 'q631dates_b', ...startOf('b') }).then(m => { inst.b = m; }),
    ]);
  });
  after(async () => { await Promise.all(NAMES.map(name => inst[name]?.stop())); });

  for (const start of Object.keys(STARTS)) {
    for (const mix of Object.keys(MIXES)) {
      it(`${start}, ${mix}: ${SEEDS} schedules end in one text, one version and one root`, async () => {
        for (let seed = 1; seed <= SEEDS; seed++) {
          const steps = scheduleOf(seed, mix);
          const wrong = await play(start, steps, (what) => { seen[what]++; });
          if (!wrong) continue;
          const shortest = await shorten(start, steps);
          const left = await play(start, shortest, () => {});
          assert.fail(`seed ${seed}:\n${left ?? wrong}\nafter: ${shortest.map(say).join(', ') || 'no step at all'}`);
        }
      });
    }
  }

  it('the schedules held pages back, let pages through, cut passes short, and edited, restored and moved back', () => {
    const schedules = Object.keys(STARTS).length * Object.keys(MIXES).length * SEEDS;
    // Three exchanges both ways end every schedule, so pages taken are counted beyond those six. Five of the seven starts have an entry on its way.
    const floors = { carried: schedules * 7, brought: schedules * 3 / 5, held: schedules / 4, passesCut: schedules, edited: schedules / 2, restored: schedules / 6, back: schedules / 6 };
    for (const [what, floor] of Object.entries(floors)) assert.ok(seen[what] >= floor, `${what}: ${seen[what]} in ${schedules} schedules, expected at least ${floor}`);
  });
});
