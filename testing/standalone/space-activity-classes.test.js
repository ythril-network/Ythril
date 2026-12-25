/**
 * Every operation the audit middleware defines is classified on purpose, or excluded on purpose.
 *
 * ## Why this is enumerated from the source
 *
 * The per-space usefulness counters key off the operation name the audit middleware ALREADY computes for every
 * request. That reuse is the whole reason the feature is cheap — no second path-matcher, and the counts cannot
 * disagree with the audit log about which space a call touched.
 *
 * It also means a new route added to the audit table becomes **invisible** to the counters unless someone
 * thinks about it: `classifyOperation` returns `null` for anything it does not recognise, and `null` is
 * silent. This test reads the middleware's own table and fails on any operation that lands in `null` without
 * being one of the deliberately excluded admin domains — so "invisible" has to be a decision, not an
 * oversight.
 *
 * The same rule that made the media metrics undiscoverable for two releases: absence of evidence is not
 * evidence of absence, and a hand-written list is how the enumeration falls behind.
 *
 * Run: node --test testing/standalone/space-activity-classes.test.js
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { execFileSync } from 'node:child_process';
import { configureSpaces } from './_configured-spaces.mjs';
import { testChildEnv } from '../_shared/test-child-env.mjs';

let classifyOperation, recordSpaceCall, drainSpaceActivity, peekSpaceActivity, hourBucket, activityDocId,
  CALL_CLASSES;

/**
 * The spaces this process configures (Q-606: a call is counted only against a configured space). Loaded at the top of the file, before
 * any import of the server, because the config loader reads `CONFIG_PATH` once. `busy`, `mixed`, `slow`, `odd`, `a` and `b` are the
 * spaces the accumulation cases below record against; the rest are the ones the configured-space cases move and remove.
 */
const CONFIGURED = ['general', 'busy', 'mixed', 'slow', 'odd', 'a', 'b'];
const config = await configureSpaces(CONFIGURED, 'space-activity-classes');

/** Every `operation: '...'` the audit middleware declares — its table, not a copy of it. */
function auditOperations() {
  const src = readFileSync('server/src/audit/middleware.ts', 'utf8');
  const found = [...src.matchAll(/operation:\s*'([a-z0-9_.]+)'/g)].map(m => m[1]);
  return [...new Set(found)].sort();
}

/**
 * The two documented exclusion lists, read from the source so they cannot drift from this test.
 *
 * Both exist because "counts as nothing" has two legitimate reasons — operator work on the instance, and
 * transport plumbing — and neither is the same as "nobody thought about it", which is what this test catches.
 */
function excluded() {
  const src = readFileSync('server/src/metrics/space-activity.ts', 'utf8');
  const admin = src.match(/const ADMIN_DOMAINS = \[([^\]]+)\]/);
  const plumbing = src.match(/const NON_USAGE_SUFFIXES = \[([^\]]+)\]/);
  assert.ok(admin, 'ADMIN_DOMAINS is gone — the exclusion list is what makes `null` a decision');
  assert.ok(plumbing, 'NON_USAGE_SUFFIXES is gone');
  const read = m => [...m[1].matchAll(/'([a-z_.]+)'/g)].map(x => x[1]);
  return { prefixes: read(admin), suffixes: read(plumbing) };
}

describe('space activity — call classification', () => {
  before(async () => {
    ({ classifyOperation, recordSpaceCall, drainSpaceActivity, peekSpaceActivity, hourBucket, activityDocId,
      CALL_CLASSES } = await import('../../server/dist/metrics/space-activity.js'));
  });

  it('reads a meaningful number of operations from the middleware (the scan still works)', () => {
    const ops = auditOperations();
    assert.ok(ops.length > 60, `only found ${ops.length} operations in the audit table`);
  });

  it('classifies EVERY operation, or excludes it through a named list', () => {
    const { prefixes, suffixes } = excluded();
    const unexplained = auditOperations().filter(op => classifyOperation(op) === null
      && !prefixes.some(d => op.startsWith(d)) && !suffixes.some(s => op.endsWith(s)));
    assert.deepEqual(unexplained, [], 'these count as nothing and are in neither exclusion list:\n  '
      + `${unexplained.join('\n  ')}\n\n`
      + 'Either give it a class, or add it to ADMIN_DOMAINS / NON_USAGE_SUFFIXES with a reason. Silence is the\n'
      + 'failure mode this test exists for — an unclassified route is a space whose usage does not count.');
  });

  it('puts recall, filter and similar in the demand class', () => {
    for (const op of ['brain.recall', 'brain.filter', 'brain.similar']) {
      assert.equal(classifyOperation(op), 'recall', op);
    }
  });

  it('puts a SPARQL query with the reads: whether it found something has no answer', () => {
    // A count that finds nothing answers one row and `ASK` always answers, so a query cannot say `answered`. Among the searches each one would
    // count as a search the space failed (Q-1214).
    assert.equal(classifyOperation('brain.sparql_query'), 'read');
    assert.equal(classifyOperation('brain.sparql_update'), 'write');
  });

  it('counts no scan: it looks for work in a space and changes no record of it', () => {
    for (const op of ['duplicate.scan', 'contradiction.scan']) assert.equal(classifyOperation(op), null, op);
  });

  it('counts a file upload as a WRITE, not as file traffic', () => {
    // Verb before noun. Grouping all of `file.*` as file traffic hides "is anyone still adding to this space"
    // inside "is anyone reading its files" — and the first is the signal that says a space is alive.
    assert.equal(classifyOperation('file.create'), 'write');
    assert.equal(classifyOperation('file.update'), 'write');
    assert.equal(classifyOperation('file.delete'), 'write');
    assert.equal(classifyOperation('file.mkdir'), 'write');
    assert.equal(classifyOperation('file.retry_embedding'), 'write');
    // …and a file READ is file traffic.
    assert.equal(classifyOperation('file.read'), 'file');
    assert.equal(classifyOperation('file.list'), 'file');
  });

  it('counts curation as a write — someone tending a space is using it', () => {
    for (const op of ['conflict.resolve', 'duplicate.merge', 'contradiction.resolve', 'bulk.write']) {
      assert.equal(classifyOperation(op), 'write', op);
    }
  });

  it('counts NOTHING for operator work, even when it ends in a write verb', () => {
    // set-claim: OPERATOR operations, as inputs that must classify to null. A sample of instance-level
    // work rather than a copy of the operation table, which is far larger and lives in the middleware.
    // `space.create` and `network.vote` carry a spaceId. Counting them would credit a brand-new empty space
    // with activity it never had.
    for (const op of ['space.create', 'space.delete', 'space.rename', 'token.create', 'network.vote',
      'data.backup', 'audit.export', 'config.reload', 'auth.failed', 'about.logs.ticket', 'sync.trigger']) {
      assert.equal(classifyOperation(op), null, op);
    }
  });

  it('classifies into the closed set and nothing else', () => {
    for (const op of auditOperations()) {
      const cls = classifyOperation(op);
      assert.ok(cls === null || CALL_CLASSES.includes(cls), `${op} -> ${cls}`);
    }
  });
});

describe('space activity — accumulation', () => {
  before(async () => {
    ({ classifyOperation, recordSpaceCall, drainSpaceActivity, peekSpaceActivity, hourBucket, activityDocId,
      CALL_CLASSES } = await import('../../server/dist/metrics/space-activity.js'));
    drainSpaceActivity();   // a previous suite in the same process may have left counts
  });

  it('accumulates demand AND payoff, because a count alone would mislead', () => {
    recordSpaceCall('busy', 'recall', { ms: 40, answered: true, topScore: 0.9 });
    recordSpaceCall('busy', 'recall', { ms: 60, answered: false });
    recordSpaceCall('busy', 'recall', { ms: 20, answered: true, topScore: 0.7 });
    const row = peekSpaceActivity().find(r => r.space === 'busy' && r.cls === 'recall');
    assert.equal(row.totals.n, 3);
    assert.equal(row.totals.answered, 2, 'two of three found something — this is the whole point');
    assert.equal(Number(row.totals.sumTopScore.toFixed(2)), 1.6);
    assert.equal(row.totals.sumMs, 120);
    assert.equal(row.totals.maxMs, 60);
  });

  it('ignores a score on an UNANSWERED call, or the mean leaves the 0..1 range', () => {
    // `sumTopScore` is divided by `answered`. Accumulating a score from a call that found nothing produced
    // means above 1.0 — a similarity score that cannot exist — and a caller with a score to hand will pass it
    // whether or not the call was answered.
    drainSpaceActivity();
    recordSpaceCall('mixed', 'recall', { ms: 10, answered: false, topScore: 0.3 });
    recordSpaceCall('mixed', 'recall', { ms: 10, answered: true, topScore: 0.8 });
    const row = peekSpaceActivity().find(r => r.space === 'mixed');
    assert.equal(row.totals.answered, 1);
    assert.equal(row.totals.sumTopScore, 0.8);
    assert.ok(row.totals.sumTopScore / row.totals.answered <= 1, 'a mean score must stay inside 0..1');
  });

  it('says how many answered calls had a score, which is what the mean is divided by', () => {
    // A record found by its words alone has no similarity, and a `filter` never has one. Divided by every ANSWERED call, each of them would
    // count as a hit of score 0 and pull the mean of a good space down (Q-1214).
    drainSpaceActivity();
    recordSpaceCall('mixed', 'recall', { ms: 10, answered: true, topScore: 0.8 });
    recordSpaceCall('mixed', 'recall', { ms: 10, answered: true });
    recordSpaceCall('mixed', 'recall', { ms: 10, answered: true, topScore: NaN });
    recordSpaceCall('mixed', 'recall', { ms: 10, answered: false, topScore: 0.3 });
    const { totals } = peekSpaceActivity().find(r => r.space === 'mixed');
    assert.deepEqual({ answered: totals.answered, scored: totals.scored, sumTopScore: totals.sumTopScore }, { answered: 3, scored: 1, sumTopScore: 0.8 });
  });

  it('counts slow calls instead of pretending to store a percentile', () => {
    drainSpaceActivity();
    recordSpaceCall('slow', 'recall', { ms: 1_500 });
    recordSpaceCall('slow', 'recall', { ms: 999 });
    const row = peekSpaceActivity().find(r => r.space === 'slow');
    assert.equal(row.totals.over1s, 1);
    assert.equal(row.totals.maxMs, 1_500);
  });

  it('never lets a non-finite duration poison the bucket', () => {
    // `$inc` with NaN does not error — the field simply stops being a number, and the mean is gone for good.
    drainSpaceActivity();
    for (const ms of [NaN, Infinity, -5, undefined]) recordSpaceCall('odd', 'read', { ms });
    const row = peekSpaceActivity().find(r => r.space === 'odd');
    assert.equal(row.totals.n, 4);
    assert.ok(Number.isFinite(row.totals.sumMs), `sumMs is ${row.totals.sumMs}`);
    assert.equal(row.totals.sumMs, 0);
    assert.ok(Number.isFinite(row.totals.maxMs));
  });

  it('ignores a call with no space — a global recall belongs to nothing', () => {
    drainSpaceActivity();
    recordSpaceCall('', 'recall', { ms: 10 });
    assert.deepEqual(peekSpaceActivity(), []);
  });

  it('draining clears, so the next flush cannot double-count', () => {
    drainSpaceActivity();
    recordSpaceCall('a', 'write', { ms: 5 });
    assert.equal(drainSpaceActivity().length, 1);
    assert.deepEqual(drainSpaceActivity(), [], 'a second drain must be empty');
  });

  it('keeps spaces and classes separate', () => {
    drainSpaceActivity();
    recordSpaceCall('a', 'recall', { ms: 1 });
    recordSpaceCall('a', 'write', { ms: 1 });
    recordSpaceCall('b', 'recall', { ms: 1 });
    const rows = drainSpaceActivity();
    assert.equal(rows.length, 3);
    assert.equal(rows.filter(r => r.space === 'a').length, 2);
  });
});

/*
 * Q-1214: `countCall` is the one rule from a finished call to the counters. Both exits that write an audit row (the tool door's and the
 * address rule's) hand it what they know, so a call cannot count differently by the door it came through.
 */
describe('space activity — one finished call (Q-1214)', () => {
  let countCall;
  before(async () => {
    ({ countCall, drainSpaceActivity, peekSpaceActivity } = await import('../../server/dist/metrics/space-activity.js'));
  });
  const after = (call) => {
    drainSpaceActivity();
    countCall({ operation: 'brain.recall', status: 200, ms: 100, uses: [{ space: 'a' }], ...call });
    return peekSpaceActivity().map(({ space, cls, totals: { n, answered, sumMs } }) => ({ space, cls, n, answered, sumMs }));
  };

  it('counts one call in every space, the time shared out so that the sum is the time the call took', () => {
    assert.deepEqual(after({ uses: [{ space: 'a', answered: true, topScore: 0.5 }, { space: 'b' }] }),
      [{ space: 'a', cls: 'recall', n: 1, answered: 1, sumMs: 50 }, { space: 'b', cls: 'recall', n: 1, answered: 0, sumMs: 50 }]);
  });
  it('gives every space the whole time as its slowest call, so a slow call over two spaces is slow in both', () => {
    after({ ms: 1_500, uses: [{ space: 'a' }, { space: 'b' }] });
    assert.deepEqual(peekSpaceActivity().map(({ totals: { sumMs, maxMs, over1s } }) => ({ sumMs, maxMs, over1s })),
      [{ sumMs: 750, maxMs: 1_500, over1s: 1 }, { sumMs: 750, maxMs: 1_500, over1s: 1 }]);
  });
  it('counts nothing for a call turned away, whichever way', () => {
    for (const status of [400, 401, 403, 429]) assert.deepEqual(after({ status }), [], `a call answered ${status} was counted`);
  });
  it('counts a let-in call that failed: the space was asked and did not answer', () => {
    for (const status of [404, 503]) assert.equal(after({ status }).length, 1, `a call answered ${status} was not counted`);
  });
  it('counts nothing for operator work, and nothing for a call that used no space', () => {
    assert.deepEqual(after({ operation: 'space.rename' }), []);
    assert.deepEqual(after({ uses: [] }), []);
  });
  it('takes the class the caller knows better than the operation does', () => {
    assert.equal(after({ operation: 'brain.filter', cls: 'read' })[0].cls, 'read');
  });
});

/*
 * Q-606 — only a CONFIGURED space is counted. The key of the pending map is the raw path segment of an unauthenticated request, so
 * "bounded by spaces x 4" was false: every distinct string a caller sent became a map key and, at the flush, a stored document kept 90
 * days and listed by the admin overview. Membership is asked of the live config (a space created after boot, or renamed, is counted under
 * its current id), on the branch that would add a key, and again when the map is drained for a flush, so counts pending at a delete or a
 * rename never write back under the old id. It reads the config only through `isConfigLoaded`: it runs in a response's `finish` handler
 * with no try, where a throw takes the process down.
 */
describe('space activity — only a configured space is counted (Q-606)', () => {
  before(async () => {
    ({ recordSpaceCall, drainSpaceActivity, peekSpaceActivity } = await import('../../server/dist/metrics/space-activity.js'));
  });
  const keys = () => [...new Set(peekSpaceActivity().map(r => r.space))].sort();

  it('a space the config does not hold leaves no key, however many distinct ids arrive', () => {
    drainSpaceActivity();
    for (let i = 0; i < 50; i++) recordSpaceCall(`invented-${i}`, 'read', { ms: 1 });
    recordSpaceCall('busy', 'read', { ms: 1 });
    assert.deepEqual(keys(), ['busy'], 'the pending map holds ids no space has');
  });

  it('an id that differs from a configured one only in case is not that space', () => {
    drainSpaceActivity();
    recordSpaceCall('BUSY', 'read', { ms: 1 });
    recordSpaceCall('busy ', 'read', { ms: 1 });
    assert.deepEqual(keys(), [], 'a near-miss of a configured id was counted as a space of its own');
  });

  it('a call on a configured space still counts, once its key exists (the hot path)', () => {
    drainSpaceActivity();
    for (let i = 0; i < 5; i++) recordSpaceCall('busy', 'read', { ms: 1 });
    assert.equal(peekSpaceActivity().find(r => r.space === 'busy').totals.n, 5);
  });

  it('a space created after boot is counted under its id', () => {
    drainSpaceActivity();
    config.addSpace('latecomer');
    try {
      recordSpaceCall('latecomer', 'write', { ms: 1 });
      assert.deepEqual(keys(), ['latecomer']);
    } finally { config.removeSpace('latecomer'); }
  });

  it('a renamed space is counted under its current id, and the old one is no longer a space', () => {
    drainSpaceActivity();
    config.addSpace('before-rename');
    try {
      config.renameSpace('before-rename', 'after-rename');
      recordSpaceCall('before-rename', 'write', { ms: 1 });
      recordSpaceCall('after-rename', 'write', { ms: 1 });
      assert.deepEqual(keys(), ['after-rename']);
    } finally { config.removeSpace('after-rename'); }
  });

  it('counts pending when a space is deleted are dropped at the drain, never written back under the old id', () => {
    drainSpaceActivity();
    config.addSpace('doomed');
    recordSpaceCall('doomed', 'write', { ms: 1 });
    recordSpaceCall('busy', 'write', { ms: 1 });
    config.removeSpace('doomed');
    const rows = drainSpaceActivity();
    assert.deepEqual([...new Set(rows.map(r => r.space))].sort(), ['busy'], 'a deleted space\'s pending counts reached the flush');
  });

  it('counts pending when a space is renamed are dropped at the drain under the old id', () => {
    drainSpaceActivity();
    config.addSpace('rename-me');
    recordSpaceCall('rename-me', 'write', { ms: 1 });
    config.renameSpace('rename-me', 'renamed');
    try {
      assert.deepEqual(drainSpaceActivity(), [], 'a renamed space\'s pending counts were written under the old id');
    } finally { config.removeSpace('renamed'); }
  });

  it('before setup (no config loaded) a call neither throws nor leaves a key', () => {
    // A fresh process that imported the counters and never loaded a config: an unauthenticated request can reach `recordSpaceCall` before setup,
    // from a handler with no try. The answer is "no space is configured yet", never a throw from `getConfig()`.
    const code = `
      const m = await import(${JSON.stringify(new URL('../../server/dist/metrics/space-activity.js', import.meta.url).href)});
      let threw = null;
      try { m.recordSpaceCall('anything', 'read', { ms: 1 }); } catch (e) { threw = String(e && e.message || e); }
      console.log(JSON.stringify({ threw, keys: m.peekSpaceActivity().map(r => r.space) }));
    `;
    const env = testChildEnv({ CONFIG_PATH: `${config.dir}/no-such-config.json` });
    const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8' }).trim().split('\n').at(-1));
    assert.equal(out.threw, null, `recordSpaceCall threw before setup: ${out.threw}`);
    assert.deepEqual(out.keys, [], 'a call before setup was counted against a space nobody configured');
  });
});

describe('space activity — bucketing', () => {
  before(async () => {
    ({ hourBucket, activityDocId } = await import('../../server/dist/metrics/space-activity.js'));
  });

  it('buckets by the hour, in UTC', () => {
    // UTC because a fleet spans zones: a bucket that shifts with the server's offset makes two instances
    // disagree about which hour a call belongs to.
    assert.equal(hourBucket(Date.parse('2026-08-01T14:37:12.000Z')), '2026-08-01T14');
    assert.equal(hourBucket(Date.parse('2026-08-01T14:00:00.000Z')), '2026-08-01T14');
    assert.equal(hourBucket(Date.parse('2026-08-01T13:59:59.999Z')), '2026-08-01T13');
  });

  it('builds a document id that needs no lookup', () => {
    assert.equal(activityDocId('general', '2026-08-01T14'), 'general:2026-08-01T14');
  });

  it('hours sum into any window an operator asks for', () => {
    // The reason for hourly rather than daily: "this morning" is a question daily buckets cannot answer.
    const day = new Set();
    for (let h = 0; h < 24; h++) day.add(hourBucket(Date.parse(`2026-08-01T${String(h).padStart(2, '0')}:30:00Z`)));
    assert.equal(day.size, 24);
  });
});
