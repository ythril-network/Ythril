/**
 * A companion key that breaks the naming rule is refused alike on every MCP write door, the schema dry run lists the rows, and a peer's
 * push of the same document is stored and answered with the same sentence, in every validation mode (Q-993, plan D-92).
 * This is the `mcp` shard of the refusal test; `a-companion-key-is-refused-alike-on-every-door-rest-db.test.js` is the other (Q-1037).
 *
 * ## The rule
 *
 * See the REST file: a write naming `label@english`, `weight@g` or `weight@unit: "m"` is refused in `strict`, `warn` and `off` alike with
 * nothing stored and the schema package's own sentence in the row; a valid companion is stored in every mode.
 *
 * This file runs the MCP save, update and `save_bulk` doors of the four kinds (`mcp-*` of `_companion-key-doors.mjs` `BUILDERS`), the
 * `schema_validate` dry run and the push door (`POST /api/sync/entities`). The cases and the fixture they share are in
 * `_companion-key-refusal-run.mjs` (`refusalShard`, which hands them back as data: a test is declared in the file that runs it) and
 * `_companion-key-refusal-cases.mjs`; `a-companion-key-refusal-shards-run-every-door-once.test.js` holds the two files to every door once.
 *
 * Seen red on the base: the base judges a companion as an undeclared key (strict refuses the valid ones; off and warn store the bad ones).
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-companion-key-is-refused-alike-on-every-door-mcp-db.test.js   (needs a prior build of schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import { refusalShard } from './_companion-key-refusal-run.mjs';

const shard = await refusalShard('mcp', { suite: 'cmpkeyrefusedmcp' });
before(shard.before);
after(shard.after);
for (const g of shard.groups) {
  describe(g.title, { skip: shard.skip }, () => { for (const c of g.cases) it(c.title, c.run); });
}
