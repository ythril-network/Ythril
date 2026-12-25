/**
 * A member that answers one space with a body nobody can read fails for that space, and its later spaces are still exchanged (Q-1124).
 *
 * ## Why
 *
 * A fault thrown inside one space's turn left the loop over the member's spaces. Every space behind it was not exchanged, and since the same space came
 * first again in the next cycle, it blocked them for as long as its answer stayed broken.
 *
 * ## The rule
 *
 * Two faults are the SPACE's: a body that is no JSON, and one over the size limit. The member answered, and only that answer is of no use. Every other
 * fault is the member's and ends its turn, because the next space would meet it again: nobody answers, or the answer is cut off half way. The first of
 * the two has a class of its own: a plain `SyntaxError` can also come from a file of this instance that does not parse.
 *
 * ## The guard a hand-written copy drops
 *
 * The broken space has to stand BETWEEN two others. In last place the case passes on the broken code, since nothing comes after it.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/an-unreadable-answer-ends-one-spaces-turn-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';
import { clearPositionMarks, positioned, readMark, setMark } from './_b81b-positions.mjs';
import { logLinesDuring } from './_log-lines.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const FIRST = 'q1124first';
const BROKEN = 'q1124broken';
const LAST = 'q1124last';
/** Spaces beyond the five names one message carries. */
const MORE = ['q1124m1', 'q1124m2', 'q1124m3', 'q1124m4'];
const SENTINEL = 3;
const SEEDED = 3;
/** What a proxy answers with status 200, with a word that must never reach the history. */
const PROXY_PAGE = '<html><body>gateway-page-word</body></html>';

let door, loader;

const factOf = (space) => `${space}-there`;
const arrived = async (space) => (await door.coll(space, 'facts').findOne({ _id: factOf(space) })) !== null;
const sendPage = (res) => { res.status(200).type('text/html').send(PROXY_PAGE); };

/** Change the live network and the member, and save: a cycle's own config writes read the file again. */
function persist(apply) {
  const cfg = loader.getConfig();
  const n = cfg.networks.find(x => x.id === door.NET);
  apply(n, n.members.find(m => m.instanceId === PEER));
  loader.saveConfig(cfg);
}

/** Answer the fact page of `spaces` with `answer`; every other page comes from the real handler. */
const breakFactsOf = (spaces, answer) => {
  door.state.family = async (req, res, family) => {
    if (family === 'facts' && spaces.includes(req.query.spaceId)) { answer(res); return; }
    await door.serveFamily(req, res, family);
  };
};

/** One scheduled cycle: the member's outcome and counter, and the history's lines. */
async function cycle() {
  const { out, historyErrors } = await door.cycle();
  return { outcome: door.memberOf(out)?.outcome, failures: door.member().consecutiveFailures ?? 0, historyErrors };
}

describe('an unreadable answer ends one space\'s turn, not the member\'s', { skip }, () => {
  before(async () => {
    door = await openPullDoor({ suite: 'q1124', spaces: [FIRST, BROKEN, LAST, ...MORE], direction: 'pull' });
    loader = await import('../../server/dist/config/loader.js');
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => {
    await door.reset();
    clearPositionMarks(door);
    persist((n, m) => {
      n.spaces = [FIRST, BROKEN, LAST];
      delete m.declinedSpaces; delete m.declineReasons;
      m.url = door.url; m.consecutiveFailures = SEEDED;
    });
    for (const s of [FIRST, BROKEN, LAST]) {
      setMark(door, 'received', s, SENTINEL);
      await door.seedPeerRecords(s, 'facts', [positioned(build.fact(s, factOf(s), 40, { author: PEER_AUTHOR }))]);
    }
    persist(() => {});
    door.state.family = door.serveFamily;
  });

  it('control: with every answer whole, all three spaces arrive', async () => {
    const { outcome, failures } = await cycle();
    assert.deepEqual({ outcome, failures }, { outcome: 'success', failures: 0 });
    for (const s of [FIRST, BROKEN, LAST]) assert.ok(await arrived(s), `${s} did not arrive`);
  });

  it('a body that is no JSON: the space behind it is exchanged and its mark moves, the broken one keeps its mark and is named', async () => {
    breakFactsOf([BROKEN], sendPage);
    const { outcome, failures, historyErrors } = await cycle();
    assert.ok(await arrived(LAST), 'the space behind the broken one was not exchanged');
    assert.ok(readMark(door, 'received', LAST) > SENTINEL, 'the mark of the space behind the broken one did not move');
    assert.equal(readMark(door, 'received', BROKEN), SENTINEL, 'the mark of the broken space moved past a page nobody could read');
    assert.deepEqual({ outcome, failures }, { outcome: 'failed', failures: SEEDED + 1 });
    assert.ok(historyErrors.some(e => e.includes(BROKEN)), `the broken space is not named: ${JSON.stringify(historyErrors)}`);
    assert.ok(!historyErrors.some(e => e.includes('gateway-page-word')), 'the history quotes the page the member sent');
  });

  it('the log says which space, which part of its turn and what was wrong with the answer: the history leaves the last two out', async () => {
    breakFactsOf([BROKEN], sendPage);
    const { lines } = await logLinesDuring(cycle);
    const said = lines.filter(l => l.includes(BROKEN) && /could not be read/.test(l) && /receive/.test(l));
    assert.equal(said.length, 1, `not one line for the unreadable answer: ${JSON.stringify(lines.filter(l => l.includes(BROKEN)))}`);
    assert.match(said[0], /sync peer/, 'the line does not carry the reader\'s own words');
  });

  it('an unreadable answer to a push is the space\'s too: the space behind it is sent, the broken one keeps its mark, and the member does not read as too old', async () => {
    const mine = (space) => `${space}-here`;
    persist((_n, m) => { m.direction = 'push'; });
    for (const s of [FIRST, BROKEN, LAST]) {
      setMark(door, 'pushed', s, SENTINEL);
      await door.coll(s, 'facts').insertOne(positioned(build.fact(s, mine(s), 40, { author: { instanceId: door.instanceId, instanceLabel: 'Receiver' } }), { writtenHere: true }));
      await door.raiseVersionTo(s, 40);
    }
    persist(() => {});
    let broken = 0;
    door.state.batchUpsert = (_key, items) => {
      if (!items.some(i => i._id === mine(BROKEN))) return undefined;
      broken++;
      return { raw: PROXY_PAGE };
    };
    const { outcome, failures, historyErrors } = await cycle();
    assert.ok(broken > 0, 'control: the broken space was never pushed');
    assert.ok(door.state.pushedRecords.some(r => r._id === mine(LAST)), 'the space behind the broken one was not sent');
    assert.ok(readMark(door, 'pushed', LAST) > SENTINEL, 'the mark of the space behind the broken one did not move');
    assert.equal(readMark(door, 'pushed', BROKEN), SENTINEL, 'the mark of the broken space moved past a push nobody confirmed');
    assert.deepEqual({ outcome, failures }, { outcome: 'failed', failures: SEEDED + 1 });
    assert.ok(historyErrors.some(e => e.includes(BROKEN)), `the broken space is not named: ${JSON.stringify(historyErrors)}`);
  });

  it('a body over the size limit is the space\'s too', async () => {
    const open = [];
    breakFactsOf([BROKEN], (res) => {
      // Declared too long and never sent: the reader refuses it by the header, before a byte is read.
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(1024 ** 4), 'content-encoding': 'identity' });
      res.write('{');
      open.push(res);
    });
    let outcome;
    // The answer never ends by itself, and a connection left open keeps the fake member's server from closing.
    try { ({ outcome } = await cycle()); } finally { for (const res of open) res.destroy(); }
    assert.ok(open.length > 0, 'control: the oversize page was never asked for');
    assert.equal(outcome, 'failed');
    assert.ok(await arrived(LAST), 'the space behind the oversize one was not exchanged');
  });

  it('several unreadable spaces of one turn count one failure and make one entry, with at most five names', async () => {
    const all = [FIRST, BROKEN, LAST, ...MORE];
    persist((n) => { n.spaces = all; });
    breakFactsOf(all, sendPage);
    const { outcome, failures, historyErrors } = await cycle();
    assert.deepEqual({ outcome, failures }, { outcome: 'failed', failures: SEEDED + 1 });
    const text = historyErrors.join('\n');
    assert.equal(all.filter(s => text.includes(s)).length, 5, `not five names: ${text}`);
    assert.match(text, /and 2 more/);
  });

  describe('controls: a fault that is the member\'s still ends its turn', () => {
    it('a connection that breaks: no request for the space behind', async () => {
      breakFactsOf([BROKEN], (res) => { res.req.socket.destroy(); });
      const { outcome } = await cycle();
      assert.equal(outcome, 'failed');
      assert.ok(!door.state.familyRequests.some(r => r.spaceId === LAST), 'a member that does not answer was asked for its next space');
      assert.equal(await arrived(LAST), false);
    });

    it('an answer cut off half way is a broken connection, not an unreadable body', async () => {
      let asked = 0;
      breakFactsOf([BROKEN], (res) => {
        asked++;
        res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'identity' });
        res.write('{"items":[');
        setImmediate(() => res.req.socket.destroy());
      });
      const { outcome } = await cycle();
      assert.ok(asked > 0, 'control: the page that is cut off was never asked for');
      assert.equal(outcome, 'failed');
      assert.equal(await arrived(LAST), false, 'an answer that was cut off was read as a fault of its space alone');
    });

    it('a 500 stops only its own transfer, as before', async () => {
      breakFactsOf([BROKEN], (res) => { res.status(500).json({ error: 'scripted' }); });
      const { outcome } = await cycle();
      assert.equal(outcome, 'failed');
      assert.ok(await arrived(LAST));
    });
  });

  describe('an unreadable answer is no word from the member', () => {
    const declined = (m) => {
      const since = new Date(Date.now() - 3_600_000).toISOString();
      m.declinedSpaces = [FIRST, BROKEN, LAST];
      m.declineReasons = Object.fromEntries(m.declinedSpaces.map(s => [s, { reason: 'not-carried', since }]));
    };

    it('every space declined, and a page of a proxy on both gossip requests: the member did not answer', async () => {
      persist((_n, m) => declined(m));
      door.state.network = (_req, res) => sendPage(res);
      const { outcome, historyErrors } = await cycle();
      assert.equal(outcome, 'failed', 'a proxy\'s page counted as the member answering');
      assert.ok(historyErrors.some(e => /did not answer/.test(e)), JSON.stringify(historyErrors));
    });

    it('a decline that is due stands when the space\'s page cannot be read', async () => {
      persist((_n, m) => {
        m.declinedSpaces = [BROKEN];
        m.declineReasons = { [BROKEN]: { reason: 'not-carried', since: new Date(Date.now() - 48 * 3_600_000).toISOString() } };
      });
      let asked = 0;
      breakFactsOf([BROKEN], (res) => { asked++; sendPage(res); });
      const { outcome } = await cycle();
      assert.ok(asked > 0, 'control: the space whose decline is due was not asked again');
      assert.equal(outcome, 'failed');
      assert.deepEqual(door.member().declinedSpaces, [BROKEN], 'an unreadable page lifted the decline');
    });
  });
});

// Behind the suite with the door: the reader's module loads the config module, which reads its path once, and the door sets that path.
describe('a broken answer has a class of its own, because this instance\'s own files can fail to parse too', () => {
  it('the reader throws UnreadableAnswerError, still a SyntaxError for the callers that ask for that; a parse of ours is none', async () => {
    const bounded = await import('../../server/dist/util/bounded-read.js');
    assert.equal(typeof bounded.UnreadableAnswerError, 'function', 'the reader has no class for an answer nobody can read');
    await assert.rejects(bounded.boundedJson(new Response(PROXY_PAGE), 'sync peer'),
      (err) => err instanceof bounded.UnreadableAnswerError && err instanceof SyntaxError);
    // What a config file broken on disk throws inside a turn: were it taken for the peer's, the member would be blamed for a fault of this instance.
    assert.throws(() => JSON.parse('{'), (err) => err instanceof SyntaxError && !(err instanceof bounded.UnreadableAnswerError));
  });
});
