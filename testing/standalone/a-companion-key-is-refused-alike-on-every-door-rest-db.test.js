/**
 * A companion key that breaks the naming rule is refused alike on every REST write door, in every validation mode (Q-993, plan D-92).
 * This is the `rest` shard of the refusal test; `a-companion-key-is-refused-alike-on-every-door-mcp-db.test.js` is the other (Q-1037).
 *
 * ## The rule
 *
 * On every door that stores a typed record's properties (REST create and update, the MCP save and update tools, REST bulk and `save_bulk`,
 * for each of the four kinds), a write naming `label@english` (a bad tag), `weight@g` (a companion of the wrong kind) or `weight@unit: "m"`
 * (a unit that does not convert to kg) is refused in `strict`, `warn` and `off` alike, nothing is stored, and the refusal's row carries the
 * code and the schema package's own sentence, byte for byte. A valid companion (`label@de`, `weight@unit: "g"`) is stored in every mode,
 * a strict space included (it was an undeclared key there). The schema dry run lists the same rows; a peer's push of the same document
 * is stored, never refused, and its answer row carries the same sentence, in all three modes.
 *
 * This file runs the REST create, update and bulk doors of the four kinds (`rest-*` of `_companion-key-doors.mjs` `BUILDERS`); the MCP doors,
 * the schema dry run and the push are the other file's. The cases and the fixture they share are in `_companion-key-refusal-run.mjs`
 * (`refusalShard`, which hands them back as data: a test is declared in the file that runs it) and `_companion-key-refusal-cases.mjs`;
 * `a-companion-key-refusal-shards-run-every-door-once.test.js` holds the two files to every door once.
 *
 * Seen red on the base: the base judges a companion as an undeclared key (strict refuses the valid ones; off and warn store the bad ones).
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-companion-key-is-refused-alike-on-every-door-rest-db.test.js   (needs a prior build of schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import { refusalShard } from './_companion-key-refusal-run.mjs';

const shard = await refusalShard('rest', { suite: 'cmpkeyrefusedrest' });
before(shard.before);
after(shard.after);
for (const g of shard.groups) {
  describe(g.title, { skip: shard.skip }, () => { for (const c of g.cases) it(c.title, c.run); });
}
