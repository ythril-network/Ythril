/**
 * A failing or hung space does not stop the contradiction scanner (Q-274, Q-358): the cases are `describeScannerIsolation` in
 * `_scanner-isolation.mjs`, one shard file per scanner so each stays under the 60 s per-file budget (bundle-445: the one file took 72.1 s crowded
 * on CI 47449762418). The dupe shard holds that the shard files name every scanner exactly once.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-failing-space-does-not-stop-the-contradiction-scanner-db.test.js
 * (requires a prior `npm run build:server`)
 */
import { describeScannerIsolation } from './_scanner-isolation.mjs';

describeScannerIsolation('contra');
