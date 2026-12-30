/**
 * One verdict for a sync cycle: `syncVerdict(members)` is ONE ordered table over the members' outcomes, and
 * `classifyMemberTurn` gives each member ONE outcome by one precedence (bundle-39, Q-331, Q-220; plan D2 v3 / v5, v6 S13).
 *
 * ## The failure that bought it
 *
 * A waited sync answered the same cycle three ways: the REST trigger said `ok: true` whenever the cycle RAN (every member
 * failed included), the MCP tool said `isError` from an error count written by hand in three branches, and the generic
 * `POST /api/network_sync` door answered 422 for the same thing. The owner (2026-11-01): "how can they differ? its
 * different doors to the same house?? the answer should be truthful". The verdict is now computed once, from the members'
 * outcomes, by the one table below, and every door, the history row and the metric read it.
 *
 * The regex pins that held the old hand-written rules (`a-refused-push-is-not-counted-as-pushed`'s engine text,
 * `read-tools-state-their-blind-spots`' `isError: result.errors > 0`) are replaced by THIS truth table: it asserts what
 * each mix of member outcomes comes to, not how a source file spells it.
 *
 * ## The contract this file asserts (the implementation is written against it)
 *
 * - `server/dist/sync/cycle-outcome.js` exports `syncVerdict(members)`, `members` being `[{ outcome, ... }]` (a MemberResult:
 *   `networkId`, `instanceId`, `label`, `outcome`, `reason`), and it returns `{ outcome, ok, status, code? }`:
 *   `outcome` the cycle's one word (success | partial | refused | failed | interrupted), `ok` true only for `success`,
 *   `status` the HTTP status the REST doors answer, `code` the refusal code a 502 / 503 carries.
 * - It also exports `classifyMemberTurn(exchangeOrThrown)`, returning the member's outcome word (a string, or an object whose
 *   `outcome` is that word). A thrown `PeerPagesBySeq` / `PeerBelowFloor` is `peer-too-old`; any other throw is `failed`;
 *   a `MemberExchange` (plus its `localFaults`) is read by the precedence below.
 * - Member outcome words (one closed list, read from `MEMBER_OUTCOMES`): success | catching-up | records-refused | peer-too-old | local-fault |
 *   interrupted | failed, and `not-carried` (Q-1123 S-R1: the member answered and declined a space it does not carry, with a reason
 *   `not-carried` or `waiting`), and `held-for-room` (Q-982: a storage limit, here or at the member, has no room for something, which waits).
 * - "The members that answered" below are {success, catching-up, held-for-room, records-refused, not-carried}: a not-carried member moved its other
 *   spaces, and one with which something waits for room moved the deletions and what fits.
 *
 * ## The ordered table (first row that matches wins)
 *
 *  1. any `interrupted`                                                         -> interrupted, 503 `shutting_down`
 *  2. every member `success` (and none: `[]`)                                   -> success, 200
 *  3. no member in {success, catching-up, records-refused}, every one `peer-too-old` -> refused, 200
 *  4. no member in {success, catching-up, records-refused}, every member that is not `peer-too-old` is `local-fault` -> failed, 503 `sync_store_failed`
 *  5. no member in {success, catching-up, records-refused}                      -> failed, 502 `sync_failed`
 *     (Design v7: a too-old member no longer keeps a cycle in which nothing synced out of `failed`)
 *  6. otherwise                                                                 -> partial, 200
 *
 * A member's own outcome is the first that holds of: interrupted > failed > local-fault > peer-too-old > records-refused > not-carried >
 * held-for-room > catching-up > success (v6 S13).
 *
 * Rows 3-5 read "no member that answered". Red at a0efade0a: neither export exists. Red at d03b04db8 (Q-1123): `not-carried` is no word of
 * `MEMBER_OUTCOMES` and has no sentence, and `syncVerdict(['not-carried'])` falls to row 5 (failed, 502) instead of partial.
 *
 * Run: node --test testing/standalone/sync-verdict-is-one-table.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripComments } from './_strip-comments.mjs';

/**
 * Every member outcome word: the server's own closed list (`MEMBER_OUTCOMES`, read from the build), never a copy of it here (Q-681). A word added
 * to the server is enumerated by the mixes below the moment it exists (and the count of mixes follows the list). `sync-status-words-are-one-list`
 * holds that no test file carries the list by hand.
 */
let WORDS;

let cycle, errors, floor;

before(async () => {
  cycle = await import('../../server/dist/sync/cycle-outcome.js');
  WORDS = [...cycle.MEMBER_OUTCOMES];
  assert.ok(WORDS.length >= 7, `MEMBER_OUTCOMES lists ${WORDS.length} words: the export moved or shrank`);
  errors = await import('../../server/dist/util/errors.js');
  floor = await import('../../server/dist/sync/peer-floor.js');
});

const member = (outcome, i = 0) => ({ networkId: 'net', instanceId: `peer-${i}`, label: `Peer ${i}`, outcome, reason: `a reason for ${outcome}` });
const verdictOf = (outcomes) => {
  assert.equal(typeof cycle.syncVerdict, 'function', 'sync/cycle-outcome.js does not export syncVerdict: there is no one function a door asks for the cycle\'s verdict');
  const members = outcomes.map(member);
  const copy = structuredClone(members);
  const v = cycle.syncVerdict(members);
  assert.deepEqual(members, copy, 'syncVerdict changed the members it was given');
  return v;
};

/** The table, row by row, as the plan states it: the ONE place this file spells the rules out (the cases below are the authority; this cross-checks every mix). */
function reference(outcomes) {
  const has = (...ws) => outcomes.some(o => ws.includes(o));
  const every = (w) => outcomes.every(o => o === w);
  // The members that ANSWERED: a not-carried member answered and moved its other spaces (Q-1123 S-R1), so it keeps a cycle out of rows 3-5. So does one
  // with which something waits for room (Q-982): the deletions and what fits went over.
  const ANSWERED = ['success', 'catching-up', 'held-for-room', 'records-refused', 'not-carried'];
  if (has('interrupted')) return { outcome: 'interrupted', ok: false, status: 503, code: 'shutting_down' };
  if (outcomes.length === 0 || every('success')) return { outcome: 'success', ok: true, status: 200 };
  if (!has(...ANSWERED) && every('peer-too-old')) return { outcome: 'refused', ok: false, status: 200 };
  if (!has(...ANSWERED)) {
    return outcomes.every(o => o === 'local-fault' || o === 'peer-too-old')
      ? { outcome: 'failed', ok: false, status: 503, code: 'sync_store_failed' }
      : { outcome: 'failed', ok: false, status: 502, code: 'sync_failed' };
  }
  return { outcome: 'partial', ok: false, status: 200 };
}

/** The pinned rows: what a mix comes to, in words, so a failure names the mix. */
const ROWS = [
  // row 2, and the empty network (a network with no members, or a start refused while closing is NOT this: it is row 1's answer at the door)
  { name: '[] (a network with no members) is success', mix: [], outcome: 'success', ok: true, status: 200 },
  { name: 'one success', mix: ['success'], outcome: 'success', ok: true, status: 200 },
  { name: 'every member success', mix: ['success', 'success', 'success'], outcome: 'success', ok: true, status: 200 },
  // catching-up is not success (decision 33): partial on its own, and beside success
  { name: 'catching-up alone is partial', mix: ['catching-up'], outcome: 'partial', ok: false, status: 200 },
  { name: 'success + catching-up is partial', mix: ['success', 'catching-up'], outcome: 'partial', ok: false, status: 200 },
  { name: 'records-refused alone is partial (the peer answered, it discarded some)', mix: ['records-refused'], outcome: 'partial', ok: false, status: 200 },
  // row 3
  { name: 'every member too old is refused', mix: ['peer-too-old', 'peer-too-old'], outcome: 'refused', ok: false, status: 200 },
  { name: 'one member too old and alone is refused', mix: ['peer-too-old'], outcome: 'refused', ok: false, status: 200 },
  { name: 'too old + success is partial', mix: ['peer-too-old', 'success'], outcome: 'partial', ok: false, status: 200 },
  { name: 'too old + catching-up is partial', mix: ['peer-too-old', 'catching-up'], outcome: 'partial', ok: false, status: 200 },
  // row 4
  { name: 'all local-fault is failed, 503 sync_store_failed', mix: ['local-fault'], outcome: 'failed', ok: false, status: 503, code: 'sync_store_failed' },
  { name: 'two local-faults are failed, 503 sync_store_failed', mix: ['local-fault', 'local-fault'], outcome: 'failed', ok: false, status: 503, code: 'sync_store_failed' },
  // row 5
  { name: 'every member failed is failed, 502 sync_failed', mix: ['failed', 'failed'], outcome: 'failed', ok: false, status: 502, code: 'sync_failed' },
  { name: 'one member failed and alone is failed, 502 sync_failed', mix: ['failed'], outcome: 'failed', ok: false, status: 502, code: 'sync_failed' },
  { name: 'local-fault + failed: nobody succeeded and not all are this instance\'s: 502 sync_failed', mix: ['local-fault', 'failed'], outcome: 'failed', ok: false, status: 502, code: 'sync_failed' },
  // rows 4 and 5 with a too-old member (Design v7), then row 6
  { name: 'success + failed is partial', mix: ['success', 'failed'], outcome: 'partial', ok: false, status: 200 },
  { name: 'success + local-fault is partial', mix: ['success', 'local-fault'], outcome: 'partial', ok: false, status: 200 },
  { name: 'records-refused + failed is partial (a member that answered is not "no member succeeded")', mix: ['records-refused', 'failed'], outcome: 'partial', ok: false, status: 200 },
  { name: 'catching-up + failed is partial', mix: ['catching-up', 'failed'], outcome: 'partial', ok: false, status: 200 },
  { name: 'too old + failed is failed, 502 sync_failed (v7: nothing synced)', mix: ['peer-too-old', 'failed'], outcome: 'failed', ok: false, status: 502, code: 'sync_failed' },
  { name: 'too old + local-fault is failed, 503 sync_store_failed (v7: every member that is not too old is a local fault)', mix: ['peer-too-old', 'local-fault'], outcome: 'failed', ok: false, status: 503, code: 'sync_store_failed' },
  { name: 'too old + local-fault + failed is failed, 502 sync_failed', mix: ['peer-too-old', 'local-fault', 'failed'], outcome: 'failed', ok: false, status: 502, code: 'sync_failed' },
  // row 1 beats every other row
  { name: 'interrupted alone', mix: ['interrupted'], outcome: 'interrupted', ok: false, status: 503, code: 'shutting_down' },
  { name: 'success + interrupted is interrupted, not partial', mix: ['success', 'interrupted'], outcome: 'interrupted', ok: false, status: 503, code: 'shutting_down' },
  { name: 'failed + interrupted is interrupted, not failed (a shutdown is not a sync result)', mix: ['failed', 'interrupted'], outcome: 'interrupted', ok: false, status: 503, code: 'shutting_down' },
  { name: 'local-fault + interrupted is interrupted, not a store failure', mix: ['local-fault', 'interrupted'], outcome: 'interrupted', ok: false, status: 503, code: 'shutting_down' },
  // Q-1123 (F1, S-R1): a member that does not carry a space answered and moved the others; the cycle is partial, never success and never failed
  { name: 'not-carried alone is partial (a space that never syncs is not a green cycle)', mix: ['not-carried'], outcome: 'partial', ok: false, status: 200 },
  { name: 'success + not-carried is partial', mix: ['success', 'not-carried'], outcome: 'partial', ok: false, status: 200 },
  { name: 'not-carried + failed is partial (a member answered)', mix: ['not-carried', 'failed'], outcome: 'partial', ok: false, status: 200 },
  { name: 'not-carried + local-fault is partial, not a store failure', mix: ['not-carried', 'local-fault'], outcome: 'partial', ok: false, status: 200 },
  { name: 'too old + not-carried is partial, not refused', mix: ['peer-too-old', 'not-carried'], outcome: 'partial', ok: false, status: 200 },
  { name: 'not-carried + interrupted is interrupted', mix: ['not-carried', 'interrupted'], outcome: 'interrupted', ok: false, status: 503, code: 'shutting_down' },
  // Q-982: what waits for room did not go over, and nobody failed
  { name: 'held-for-room alone is partial (what waits is not a green cycle, and a full member is no failing one)', mix: ['held-for-room'], outcome: 'partial', ok: false, status: 200 },
  { name: 'success + held-for-room is partial', mix: ['success', 'held-for-room'], outcome: 'partial', ok: false, status: 200 },
  { name: 'held-for-room + failed is partial (a member answered)', mix: ['held-for-room', 'failed'], outcome: 'partial', ok: false, status: 200 },
];

/** Every order of a mix the table must not depend on: the original, reversed and each rotation. */
const orders = (mix) => [mix, [...mix].reverse(), ...mix.map((_, i) => [...mix.slice(i), ...mix.slice(0, i)])];

describe('syncVerdict is one ordered table over the members\' outcomes', () => {
  it('the closed list names not-carried, with a sentence of its own (Q-1123 S-R1)', () => {
    assert.ok(WORDS.includes('not-carried'), `MEMBER_OUTCOMES has no word for a member that does not carry a space: ${JSON.stringify(WORDS)}`);
    const said = cycle.REASONS?.['not-carried'];
    assert.equal(typeof said, 'string', 'REASONS has no sentence for not-carried: the member\'s reason would read as another outcome\'s');
    assert.ok(said.length > 0 && said.length <= 200, `the not-carried sentence is empty or longer than 200 characters: ${JSON.stringify(said)}`);
    assert.notEqual(said, cycle.REASONS.failed, 'not-carried says the failed sentence');
    assert.notEqual(said, cycle.REASONS.success, 'not-carried says the success sentence');
  });

  for (const row of ROWS) {
    it(row.name, () => {
      for (const mix of orders(row.mix)) {
        const v = verdictOf(mix);
        assert.equal(v.outcome, row.outcome, `${JSON.stringify(mix)} came to outcome '${v.outcome}', not '${row.outcome}'`);
        assert.equal(v.ok, row.ok, `${JSON.stringify(mix)}: ok is ${v.ok}; ok is true only when the outcome is success`);
        assert.equal(v.status, row.status, `${JSON.stringify(mix)}: the REST status is ${v.status}, not ${row.status}`);
        assert.equal(v.code, row.code, `${JSON.stringify(mix)}: the code is ${String(v.code)}, not ${String(row.code)}`);
      }
    });
  }

  it('every mix of up to three members comes to what the table says (the pinned rows above are the authority; this finds the mix no row names)', () => {
    let checked = 0;
    const seen = [[]];
    for (const a of WORDS) {
      seen.push([a]);
      for (const b of WORDS) {
        seen.push([a, b]);
        for (const c of WORDS) seen.push([a, b, c]);
      }
    }
    for (const mix of seen) {
      const want = reference(mix);
      const got = verdictOf(mix);
      assert.deepEqual({ outcome: got.outcome, ok: got.ok, status: got.status, code: got.code },
        { outcome: want.outcome, ok: want.ok, status: want.status, code: want.code },
        `the members ${JSON.stringify(mix)} came to ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
      checked++;
    }
    const n = WORDS.length;
    assert.equal(checked, 1 + n + n ** 2 + n ** 3, 'fixture check: the enumeration did not cover every mix');
  });

  it('`ok` is true for the one outcome `success` and for nothing else, over every mix', () => {
    for (const a of WORDS) for (const b of [...WORDS, null]) {
      const mix = b === null ? [a] : [a, b];
      const v = verdictOf(mix);
      assert.equal(v.ok, v.outcome === 'success', `${JSON.stringify(mix)}: ok ${v.ok} beside outcome '${v.outcome}'`);
    }
  });

  it('only the 502 and the 503 rows carry a code; a cycle that ran and says what happened is a 200 with none', () => {
    for (const a of WORDS) for (const b of [...WORDS, null]) {
      const mix = b === null ? [a] : [a, b];
      const v = verdictOf(mix);
      assert.equal(v.status >= 500, v.code !== undefined, `${JSON.stringify(mix)}: status ${v.status} and code ${String(v.code)} disagree`);
      assert.ok([200, 502, 503].includes(v.status), `${JSON.stringify(mix)}: status ${v.status} is none of 200, 502, 503`);
    }
  });
});

describe('classifyMemberTurn gives a member ONE outcome, by one precedence (v6 S13)', () => {
  const zero = () => ({ facts: 0, entities: 0, chrono: 0, filemeta: 0, edges: 0, links: 0, files: 0 });
  /** A member exchange that moved nothing, with the facets a case sets. */
  const exchange = (over = {}) => ({ pulled: zero(), pushed: zero(), incomplete: [], capped: [], waitsForRoom: [], refused: [], recorded: [], held: [], declined: [], localFaults: [], ...over });
  const wordOf = (r) => (typeof r === 'string' ? r : r?.outcome);
  const classify = (x) => {
    assert.equal(typeof cycle.classifyMemberTurn, 'function', 'sync/cycle-outcome.js does not export classifyMemberTurn: the two doors classify a member\'s turn by their own hand-written copies');
    return wordOf(cycle.classifyMemberTurn(x));
  };

  const EXCHANGES = [
    ['an exchange that moved everything is success', {}, 'success'],
    ['a pull that stopped at the cap is catching-up', { capped: ['facts of s'] }, 'catching-up'],
    ['records the peer refused are records-refused', { refused: ['facts: 2 refused by the peer'] }, 'records-refused'],
    ['refused records beat catching-up', { refused: ['facts: 2 refused'], capped: ['facts of s'] }, 'records-refused'],
    ['a page that failed to land on this instance is local-fault', { localFaults: ['facts of s: this instance could not land the page'] }, 'local-fault'],
    ['local-fault beats refused records and catching-up', { localFaults: ['facts of s'], refused: ['x'], capped: ['y'] }, 'local-fault'],
    ['a transfer the peer left incomplete is failed', { incomplete: ['facts of s: error'] }, 'failed'],
    ['failed beats local-fault, refused records and catching-up', { incomplete: ['facts'], localFaults: ['entities'], refused: ['x'], capped: ['y'] }, 'failed'],
    ['a family held by the peer or by this instance is not a failure (held is its own list)', { held: [{ spaceId: 's', reason: 'held by the member' }] }, 'success'],
    ['a space the member left (declined, no reason) is not a failure and not a shortfall', { declined: [{ spaceId: 's' }] }, 'success'],
    ['a space the member does not carry is not-carried (Q-1123)', { declined: [{ spaceId: 's', reason: 'not-carried' }] }, 'not-carried'],
    ['a space waiting for the member\'s operator is not-carried', { declined: [{ spaceId: 's', reason: 'waiting' }] }, 'not-carried'],
    ['not-carried beats catching-up', { declined: [{ spaceId: 's', reason: 'not-carried' }], capped: ['facts of t'] }, 'not-carried'],
    ['refused records beat not-carried', { declined: [{ spaceId: 's', reason: 'not-carried' }], refused: ['facts: 2 refused'] }, 'records-refused'],
    ['a space that waits for room is held-for-room (Q-982)', { waitsForRoom: ['space s (facts)'], held: [{ spaceId: 's', reason: 'no room' }] }, 'held-for-room'],
    ['held-for-room beats catching-up', { waitsForRoom: ['space s (facts)'], capped: ['facts of t'] }, 'held-for-room'],
    ['not-carried beats held-for-room', { waitsForRoom: ['space s (facts)'], declined: [{ spaceId: 't', reason: 'not-carried' }] }, 'not-carried'],
    ['refused records beat held-for-room', { waitsForRoom: ['space s (facts)'], refused: ['facts: 2 refused'] }, 'records-refused'],
    ['failed beats held-for-room', { waitsForRoom: ['space s (facts)'], incomplete: ['facts of t: error'] }, 'failed'],
    ['failed beats not-carried', { declined: [{ spaceId: 's', reason: 'not-carried' }], incomplete: ['facts of t: error'] }, 'failed'],
  ];
  for (const [name, over, outcome] of EXCHANGES) {
    it(name, () => { assert.equal(classify(exchange(over)), outcome); });
  }

  it('a thrown PeerPagesBySeq (a pre-6.0 peer) is peer-too-old', () => {
    assert.equal(classify(new errors.PeerPagesBySeq()), 'peer-too-old');
  });
  it('a thrown PeerBelowFloor (a peer below the version floor) is peer-too-old, the same word, no counter move', () => {
    assert.equal(typeof floor.PeerBelowFloor, 'function', 'sync/peer-floor.js does not export PeerBelowFloor: a pre-6.0 peer after its first refusal is a plain Error and counts as failing every cycle');
    assert.equal(classify(new floor.PeerBelowFloor('peer is below the floor')), 'peer-too-old');
  });
  it('any other throw is failed (a peer\'s transport or JSON fault, an unknown error)', () => {
    assert.equal(classify(new Error('connect ECONNREFUSED')), 'failed');
    assert.equal(classify(new TypeError('x is not a function')), 'failed');
  });
});

describe('no door keeps its own copy of the verdict', () => {
  /**
   * The lines of a server source (comments out) that match `re`, as `file:line: text`, so a failure names the line to look at and not the
   * whole file. Block comments are replaced by their newlines, so the line numbers are the file's own.
   */
  const offenders = (rel, re) => {
    const raw = fs.readFileSync(new URL(`../../server/src/${rel}`, import.meta.url), 'utf8');
    const code = stripComments(raw.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, '')));
    return code.split('\n').flatMap((line, i) => (re.test(line) ? [`server/src/${rel}:${i + 1}: ${line.trim()}`] : []));
  };

  it('the MCP network_sync tool decides isError from the verdict, not from an error count written in each branch', () => {
    assert.deepEqual(offenders('mcp/tools/sync.ts', /errors\s*>\s*0/), [],
      'mcp/tools/sync.ts still decides a waited answer by `errors > 0` (once per branch: network, peer, all networks) instead of by the verdict');
    assert.deepEqual(offenders('mcp/tools/sync.ts', /totalErrors\s*>\s*0/), [], 'the all-networks branch still decides `isError` by `totalErrors > 0`');
  });

  it('the REST trigger does not answer `ok: true` for every cycle that ran', () => {
    assert.deepEqual(offenders('sync/trigger.ts', /ok:\s*true,\s*status:\s*'completed'/), [],
      'sync/trigger.ts still answers `ok: true, status: \'completed\'` whatever the members came to');
  });

  it('what a turn\'s legs stopped short of is judged at one place, the file leg\'s like the record legs\' (Q-1125)', () => {
    const file = 'sync/space-exchange.ts';
    // Each transfer of a turn that answers for a whole leg, by the call that runs it; its result has to reach the one judge.
    const legs = offenders(file, /const \w+ = await (pullFromPeer|pushToPeer|syncFiles)\(/).map(l => /const (\w+) = await (\w+)\(/.exec(l).slice(1, 3));
    assert.deepEqual(legs.map(([, leg]) => leg), ['pullFromPeer', 'pushToPeer', 'syncFiles'], 'the legs of a turn moved: re-anchor this case');
    const judged = offenders(file, /^\s*legOutcome\(/).map(l => /legOutcome\(out, spaceId, '([\w-]+)', \w+/.exec(l)?.[1]);
    assert.deepEqual(judged, ['receive', 'push', 'files'], 'a leg of the turn reports its stops nowhere: a member that refuses it reads as success');
    assert.equal(offenders(file, /\.stoppedEarly\.join\(/).length, 1, 'a second place words what a leg stopped short of');
  });
});
