/**
 * A second server process for one directory delete, ended by its parent in the middle: what a restart during a delete leaves behind.
 *
 * It is not a test (the runner picks up `*.test.js` only). It opens the parent's database and files directory (`MONGO_URI`, `CONFIG_PATH`,
 * `DATA_ROOT` of the parent) without emptying them, starts the real delete, lets the settle pass come round once while every file is still there
 * (when the parent asks for it), lets the delete remove the first files, says so, and waits to be ended.
 */
import path from 'node:path';
import { holdRemovalOf } from './_held-removal.mjs';

const { space, dir, unlinks, pass, later } = JSON.parse(process.env['HELD_DELETE']);
const say = (m) => new Promise(r => process.send(m, r));
try {
  (await import('../../server/dist/config/loader.js')).loadConfig();
  const mongo = await import('../../server/dist/db/mongo.js');
  await mongo.connectMongo();
  const { deletePath } = await import('../../server/dist/files/delete-cascade.js');
  const { settleStalePendingFileTombstones } = await import('../../server/dist/files/tombstones.js');
  const held = holdRemovalOf(path.join(process.env['DATA_ROOT'], 'files', space, dir), { unlinks });
  const act = deletePath(space, dir, { confirm: true });
  act.catch(err => say({ type: 'error', message: String(err?.stack ?? err) }));
  await held.atStart;
  if (pass) await say({ type: 'settled', result: await settleStalePendingFileTombstones(space, new Date(Date.now() + later)) });
  held.goOn();
  await held.afterSome;
  await say({ type: 'held', gone: held.gone.length });
  setInterval(() => {}, 60_000);
} catch (err) {
  await say({ type: 'error', message: String(err?.stack ?? err) });
  process.exit(1);
}
