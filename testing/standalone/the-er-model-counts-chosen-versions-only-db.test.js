/**
 * The ER model counts a type's records, not the unchosen versions of them (bundle-431, Q-1057; design 10.5).
 *
 * ## What it prevents
 *
 * A fork row (`forkOf` set) is an unchosen version of a record, kept beside its subject until a person decides (`brain/forks.ts`). The ER
 * model's entity read (`readErShape`, server/src/brain/er-model.ts) took every stored row, so a type with one forked record was counted one
 * record larger than it is, and a fork whose body names another type drew that type as a type of the space. The Data model's statistics panel
 * shows these counts and their shares beside the type statistics answer, which leaves fork rows out (`CHOSEN_VERSION_ROWS`): the two would
 * disagree on one screen. The edge read beside it already takes the clause.
 *
 * The rule asserted here: a type's `count` is its chosen records, and a type held only by fork rows is no type of the model.
 *
 * Drives a real MongoDB through `space-shape`, the one place the model is built.
 *
 * Run: node --test testing/standalone/the-er-model-counts-chosen-versions-only-db.test.js
 * (requires a Mongo the harness accepts and a prior `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-er-fork-rows-'));
const CONFIG_PATH = path.join(tmpDir, 'config.json');
process.env['CONFIG_PATH'] = CONFIG_PATH;

const SPACE = 'general';
const AT = '2026-01-01T00:00:00.000Z';
const TYPE = 'Service';
/** The type only the fork row's body names: the unchosen version renamed its record's type. */
const FORK_ONLY_TYPE = 'RenamedInFork';
const ONE = 'cccccccc-0000-4000-8000-000000000001';
const TWO = 'cccccccc-0000-4000-8000-000000000002';
const FORK_OF_ONE = 'cccccccc-0000-4000-8000-0000000000f1';
const FORK_OF_TWO = 'cccccccc-0000-4000-8000-0000000000f2';

let mongo;
const coll = (n) => mongo.col(`${SPACE}_${n}`);
const entity = (id, name, type, extra = {}) => ({ _id: id, spaceId: SPACE, name, type, tags: [], properties: {}, seq: 1, createdAt: AT, updatedAt: AT, ...extra });

describe('the ER model counts chosen versions only', { skip }, () => {
  let model;

  before(async () => {
    mongo = await openTestMongo('erforkrows');
    fs.writeFileSync(CONFIG_PATH, JSON.stringify({
      instanceId: 'er-fork-rows-test', instanceLabel: 'test', tokens: [], networks: [],
      spaces: [{ id: SPACE, label: 'General', builtIn: true, folders: [] }],
    }, null, 2), { mode: 0o600 });
    (await import('../../server/dist/config/loader.js')).loadConfig();
    const shape = await import('../../server/dist/brain/space-shape.js');

    for (const c of ['entities', 'edges', 'facts', 'chrono', 'files', 'links']) await coll(c).deleteMany({});
    await coll('entities').insertMany([
      entity(ONE, 'billing-api', TYPE),
      entity(TWO, 'search-gateway', TYPE),
      // the unchosen version of ONE, same type: not a third Service
      entity(FORK_OF_ONE, 'billing-api', TYPE, { forkOf: ONE }),
      // the unchosen version of TWO, under another type: no type of its own
      entity(FORK_OF_TWO, 'search-gateway', FORK_ONLY_TYPE, { forkOf: TWO }),
    ]);
    shape.forgetSpaceShape(SPACE);
    model = await shape.actualSchemaOf(SPACE);
  });

  after(async () => {
    await closeTestMongo();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  it('counts a type\'s chosen records once each, and draws no type that only a fork row names', () => {
    const types = Object.fromEntries(model.entityTypes.map((t) => [t.type, t.count]));
    assert.deepEqual({ [TYPE]: types[TYPE], [FORK_ONLY_TYPE]: types[FORK_ONLY_TYPE] }, { [TYPE]: 2, [FORK_ONLY_TYPE]: undefined },
      `the model counted the fork rows: ${JSON.stringify(types)} (expected ${TYPE} 2 and no ${FORK_ONLY_TYPE})`);
  });

  it('counts the space\'s entities without their unchosen versions, as it counts its edges', () => {
    assert.equal(model.totals.entities, 2, `the total counted the fork rows: ${model.totals.entities} (expected 2)`);
  });
});
