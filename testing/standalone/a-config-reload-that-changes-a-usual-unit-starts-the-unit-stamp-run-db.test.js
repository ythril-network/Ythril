/**
 * A hand edit of the config file that changes a usual unit starts the unit-stamp run when the reload applies it (Q-1002, design-rev Q1, amendment A6;
 * bundle-392 lens sweep B S-B10).
 *
 * ## What it prevents
 *
 * The config reload (`applyConfigFromDisk` in `app.ts`) stores a meta read from the file without `updateSpace`, so it announces the change itself
 * (`announceSpaceMetaChanged`, for each space whose meta differs from the one before the reload). With that call dropped, or its before-meta read
 * after the reload, an operator's edit of kg to g would silently change what every value stored without a unit means. No spec drove the route.
 *
 * ## What is held (through the whole app, as `a-failed-space-init-answers-the-reload-failure-db` reaches the route)
 *
 * - A reload of a file that changes no usual unit starts no run (control).
 * - A reload of a file that changes weight from kg to g starts a run that holds `stampUnit kg` of `entity` `Product`.`weight`.
 *
 * These pin behaviour that already held at b8de31675 (seen green there); the announcement is the line a later edit of the reload could drop.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-config-reload-that-changes-a-usual-unit-starts-the-unit-stamp-run-db.test.js (after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStalledWriteDoors } from './_stalled-write-doors.mjs';
import { conversionSettled } from './_conversion-settled.mjs';

const skip = await mongoSkipReason();
const SPACE = 'reloadunit';
const qty = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const typesIn = (unit, extra = {}) => ({ entity: { Product: { propertySchemas: { weight: qty(unit), ...extra } } } });
const STAMP_KG = { op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' };

describe('a config reload that changes a usual unit starts the unit-stamp run (real MongoDB)', { skip }, () => {
  let doors, configPath, col, spaceCollection;
  before(async () => {
    doors = await openStalledWriteDoors({ suite: 'reloadunit', spaces: [SPACE] });
    configPath = process.env['CONFIG_PATH'];
    const loader = await import('../../server/dist/config/loader.js');
    // The file watcher would reload on its own the moment this test edits the file: each edit is applied by the route, once.
    loader.stopConfigWatcher();
    await loader.flushConfig();
    ({ col } = await import('../../server/dist/db/mongo.js'));
    ({ spaceCollection } = await import('../../server/dist/db/space-collection.js'));
  });
  after(async () => { await doors?.close(); });

  /** Edit the space's type schemas ON DISK, as an operator's hand edit does; memory does not know it until a reload. */
  function editOnDisk(typeSchemas) {
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const space = cfg.spaces.find(s => s.id === SPACE);
    space.meta = { ...space.meta, typeSchemas };
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  }
  const reload = async () => {
    const res = await fetch(`${doors.env.base}/api/admin/reload-config`, {
      method: 'POST', headers: { Authorization: `Bearer ${doors.env.adminKey}`, 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(res.status, 200, await res.text());
  };
  const run = () => col(spaceCollection(SPACE, 'schemaConvertRun')).findOne({ _id: 'run' });

  it('control: a reload that adds a marked quantity changes no unit and starts no run', async () => {
    editOnDisk(typesIn('kg'));
    await reload();
    assert.equal(await run(), null, 'a first mark started a unit-stamp run');
  });

  it('a reload of a file that changes weight from kg to g starts a run that keeps kg', async () => {
    editOnDisk(typesIn('g'));
    await reload();
    await conversionSettled(SPACE, { what: 'the unit-stamp run the reload of the edited file starts' });
    const started = await run();
    assert.ok(started?.steps.some(s => s.op === 'stampUnit'), `the reload started no unit-stamp run once its work settled: ${JSON.stringify(started)}`);
    assert.deepEqual(started.steps.filter(s => s.op === 'stampUnit'), [STAMP_KG]);
  });
});
