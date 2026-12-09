/**
 * The in-flight ledger passes no barrier verdict that lets an answer show a write in part, or lack an acknowledged write, under random
 * interleavings of writes, applies, forgetting, unknown marks and barrier reads (Q-961 S13h; `server/src/rdf/triple-index/in-flight.ts`).
 *
 * ## The defect class
 *
 * Eight reviews in a row each found one more interleaving in which the ledger passes rows of a write the index holds in part, and each fix added
 * a branch for the next review to break. A person reading the code finds one at a time; a checker that plays thousands of interleavings against
 * an exact model finds the class.
 *
 * ## The rule (ticket Q-961)
 *
 * Every write acknowledged when a barrier command started is in the index at the counter the command read; a write committed and not
 * acknowledged may be missing, and is held whole or not at all. `_ledger-model.mjs` holds the model, the oracle and the step kinds.
 *
 * ## The cases
 *
 *  - **(1)** (control) writes, applies and a barrier read in order, the index whole at W: the verdict passes. A ledger that refuses everything
 *    would pass every other case here for nothing.
 *  - **(2)** (review 8, finding 1) W2 updates X and inserts Y and is held; the follower applies Y; the space is marked unknown; W3 updates X and
 *    Y and is held; the barrier reads W3's rows alone and must not pass.
 *  - **(2b)** (review 7, finding 3) the case where the follower applied the only row of a write standing: refused, with a row of it read and
 *    with none. A control: it is green at the base the checker was written against.
 *  - **(3)** a fixed list of seeds, each a random sequence of 20 to 60 steps: no verdict "passed" while a write is in part. A failure prints
 *    the seed and the sequence shrunk by dropping steps while it still fails. `FUZZ_SEED=<n>` replays one seed with the model's state after
 *    each step.
 *  - **(3b)** the same seeds: no verdict "passed" while a write acknowledged when the command started is missing from the index.
 *  - **(4)** the seeds pass enough verdicts for (3) to mean something.
 *
 * Run: node --test testing/standalone/the-in-flight-ledger-passes-no-answer-that-shows-a-write-in-part-under-random-interleavings.test.js
 * (requires a prior `npm run build:server`)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { generate, play, shrink, describeStep, REASONS } from './_ledger-model.mjs';

/** How many sequences run: each a seed, 0 to SEEDS - 1 (a fixed list, so a run is the same everywhere). */
const SEEDS = 4000;
/** The most failing seeds shrunk; the rest are counted. */
const SHRUNK_MAX = 40;

describe('the in-flight ledger passes no answer that shows a write in part, under random interleavings', () => {
  const mods = {};
  before(async () => {
    mods.ledger = await import('../../server/dist/rdf/triple-index/in-flight.js');
    mods.keptMax = mods.ledger.APPLIED_KEPT_MAX;
    mods.stream = (await import('../../server/dist/sync/record-position-stream.js')).recordPositions;
    mods.ledger.followInFlightWrites();
  });

  const text = (sequence) => sequence.steps.map((s, i) => `    ${String(i + 1).padStart(2)}. ${describeStep(s)}`).join('\n');

  it('(1) a write applied whole at a counter at most W passes', async () => {
    const steps = [
      { k: 'stamp', w: 1, recs: [0, 3], gap: 0 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'readPart', part: 'entities' }, { k: 'mark' }, { k: 'end', how: 'commit' }, { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 4, steps });
    assert.equal(played.failure, null);
    assert.equal(played.passed, 1, 'the barrier read was refused though the index holds everything stamped at W');
  });

  it('(2) a write applied in part, then every stamp so far marked unknown, is not passed when a later write holds the rows (review 8, finding 1)', async () => {
    // e0 = X, f1 = Y. R1 reads the entities (X as W1 left it, here the initial row), W2 updates X and inserts Y and commits, R1 reads the facts and applies
    // Y at W2's position; the space is marked unknown; W3 updates X and Y and commits; the barrier reads W3's rows.
    const steps = [
      { k: 'stamp', w: 1, recs: [0], gap: 0 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'run' }, { k: 'readPart', part: 'entities' },
      { k: 'stamp', w: 2, recs: [0, 3], gap: 0 }, { k: 'commit', w: 2 },
      { k: 'readPart', part: 'facts' }, { k: 'mark' }, { k: 'end', how: 'commit' },
      { k: 'unknown', up: 'high' },
      { k: 'stamp', w: 3, recs: [0, 3], gap: 0 }, { k: 'commit', w: 3 },
      { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 4, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
  });

  it('(2b) a write whose follower-applied row is the only one of it standing is not passed, with a row of it read and with none (review 7, finding 3)', async () => {
    // e0 = X, f1 = Y. W1 saves X (applied, acknowledged). R1 reads the entities. W2 updates X and inserts Y in one write; W3 updates X (and Y)
    // and stays held. R1 applies Y at W2's position. The barrier reads X@W3 and Y@W2 (W3 updates X only), or W3's rows alone (W3 updates both).
    const head = [
      { k: 'stamp', w: 1, recs: [0], gap: 0 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'run' }, { k: 'readPart', part: 'entities' },
      { k: 'stamp', w: 2, recs: [0, 3], gap: 0 }, { k: 'commit', w: 2 },
    ];
    const tail = [{ k: 'readPart', part: 'facts' }, { k: 'mark' }, { k: 'end', how: 'commit' }, { k: 'bStart' }, { k: 'bEnd' }];
    for (const [name, third] of [['a row of W2 read', [0]], ['no row of W2 read', [0, 3]]]) {
      const played = await play(mods, { seed: 0, batch: 4, steps: [...head, { k: 'stamp', w: 3, recs: third, gap: 0 }, { k: 'commit', w: 3 }, ...tail] });
      assert.equal(played.failure, null, `${name}: ${played.failure?.reason}: ${played.failure?.detail}`);
    }
  });

  /**
   * Play every seed looking for one failure kind (`only`, a {@link REASONS} value); fail with the seed and the shrunk steps of each distinct
   * failure. `FUZZ_SEED=<n>` plays that seed alone, with the model's state after each step.
   */
  async function hunt(only) {
    const replay = process.env['FUZZ_SEED'];
    if (replay !== undefined) {
      const sequence = generate(Number(replay));
      const played = await play(mods, sequence, { trace: true, only });
      console.log(`seed ${replay}: ${sequence.steps.length} steps, batch ${sequence.batch}\n${played.trace.join('\n')}`);
      if (played.failure === null) return;
      const small = await shrink(mods, sequence, only);
      assert.fail(`seed ${replay}: ${played.failure.reason} at step ${played.failure.at + 1}: ${played.failure.detail}\n  shrunk to ${small.steps.length} steps:\n${text(small)}`);
    }
    const failing = [];
    for (let seed = 0; seed < SEEDS; seed++) {
      const sequence = generate(seed);
      const played = await play(mods, sequence, { only });
      if (played.failure !== null) failing.push({ sequence, failure: played.failure });
    }
    if (failing.length === 0) return;
    const groups = new Map();
    for (const { sequence } of failing.slice(0, SHRUNK_MAX)) {
      const small = await shrink(mods, sequence, only);
      const again = (await play(mods, small, { only })).failure;
      const key = small.steps.map(s => s.k).join(' ');
      const group = groups.get(key);
      if (group) group.count++; else groups.set(key, { count: 1, seed: sequence.seed, small, failure: again });
    }
    const report = [...groups.values()].map(g => `  seed ${g.seed} (${g.count} of the shrunk seeds): ${g.failure.detail}\n${text(g.small)}`).join('\n\n');
    assert.fail(`${failing.length} of ${SEEDS} seeds (first ${failing.slice(0, 5).map(f => f.sequence.seed).join(', ')}) gave a verdict passed with "${only}"; ${groups.size} distinct shrunk sequence(s) of the first ${Math.min(SHRUNK_MAX, failing.length)}:\n\n${report}\n\nreplay one: FUZZ_SEED=<seed> node --test <this file>`);
  }

  it('(3) no verdict passed shows a write in part', () => hunt(REASONS.part));

  it('(3b) no verdict passed lacks a write acknowledged when the command started', () => hunt(REASONS.missing));

  it('(4) the seeds pass enough verdicts to mean something', async () => {
    let barriers = 0;
    let passed = 0;
    for (let seed = 0; seed < 400; seed++) {
      const played = await play(mods, generate(seed));
      barriers += played.barriers;
      passed += played.passed;
    }
    assert.ok(barriers > 500, `only ${barriers} barrier reads in 400 sequences`);
    assert.ok(passed / barriers > 0.15, `the ledger passed ${passed} of ${barriers} verdicts: a checker that sees almost no pass checks almost nothing`);
  });
});
