/**
 * The cases of "a companion key is refused alike on every door", cut into shard files (Q-1037, bundle-392): which doors a shard file runs,
 * the bad writes each door is asked, and the title of every case. Pure: no database, no server build, so the gate that holds the shards
 * to the door table (`a-companion-key-refusal-shards-run-every-door-once.test.js`) and the database helper that runs them
 * (`_companion-key-refusal-run.mjs`) read one list.
 *
 * ## What it prevents
 *
 * One file held the 462 cases and took 219 s in CI, so its shard waited on it. A cut into files is exactly where a door stops being asked
 * without anything going red: a shard that lists a door the table lacks, a door in no shard, a door in two. The shard of a door is a
 * function of its name (`SHARDS[...].prefix`), the doors are the builders (`BUILDER_NAMES`, which the gate holds to the names `_companion-key-door-table.mjs` lists), and the titles are made
 * here once, so the gate compares the union of the shards with the table's own doors times the modes times the bad writes.
 */

/** The three validation modes, one space each, and the four kinds (`_companion-key-doors.mjs` re-exports them). */
export const MODES = Object.freeze(['strict', 'warn', 'off']);
export const KINDS = Object.freeze(['entity', 'fact', 'edge', 'chrono']);

/**
 * The request builders `_companion-key-doors.mjs` `BUILDERS` holds, by name: six per kind. The database helper holds this list to the real
 * `BUILDERS` keys, so a builder added there and left out here (or the reverse) throws before a case runs.
 */
export const BUILDER_NAMES = Object.freeze(KINDS.flatMap(kind => ['rest-create', 'rest-update', 'mcp-save', 'mcp-update', 'rest-bulk', 'mcp-bulk'].map(verb => `${verb}-${kind}`)));

/**
 * Each bad write: its name, the properties sent, the row's field and its code. The sentence a row must carry is the schema package's and
 * is attached by the database helper (it needs `schema/dist`).
 */
export const BAD = Object.freeze([
  { name: 'a bad tag', props: { 'label@english': 'Chair' }, field: 'properties.label@english', code: 'language_tag_invalid' },
  { name: 'a companion of the wrong kind', props: { 'weight@g': 1 }, field: 'properties.weight@g', code: 'companion_kind_mismatch' },
  { name: 'a unit that does not convert', props: { weight: 1, 'weight@unit': 'm' }, field: 'properties.weight@unit', code: 'unit_not_convertible' },
  { name: 'a unit no table reads', props: { weight: 1, 'weight@unit': 'kilo' }, field: 'properties.weight@unit', code: 'unit_unknown' },
  { name: 'a unit that is not text', props: { weight: 1, 'weight@unit': 5 }, field: 'properties.weight@unit', code: 'unit_unknown' },
]);

/** A case's key for a record id or a marker: the bad write's NAME, never its code (two bad writes share `unit_unknown`). */
export const slugOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * The shards: the doors a shard runs are the builder names that start with its `prefix`; `dryRunAndPush` says it also runs the schema dry
 * run and the push cases (once between the shards, never in each).
 */
export const SHARDS = Object.freeze({
  rest: { prefix: 'rest-', dryRunAndPush: false },
  mcp: { prefix: 'mcp-', dryRunAndPush: true },
});

/** The builder names a shard runs, of `names` (default: every builder). */
export const doorsOfShard = (shard, names = BUILDER_NAMES, shards = SHARDS) => {
  if (!Object.hasOwn(shards, shard)) throw new Error(`no shard '${shard}' (known: ${Object.keys(shards).join(', ')})`);
  return names.filter(n => n.startsWith(shards[shard].prefix));
};

/**
 * Every case of a shard, in run order: `{ kind, title, door?, mode, bad? }`. `kind` is `door` (a bad write on a door), `good` (a valid
 * companion on a door), `dry` (the schema dry run) or `push`. The title is the test's name; two cases never share one.
 */
export function refusalCases(shard, names = BUILDER_NAMES, shards = SHARDS) {
  const out = [];
  for (const door of doorsOfShard(shard, names, shards)) {
    for (const mode of MODES) {
      for (const bad of BAD) out.push({ kind: 'door', title: `${door} ${mode}: ${bad.name}`, door, mode, bad });
      out.push({ kind: 'good', title: `${door} ${mode}: valid companions are stored`, door, mode });
    }
  }
  if (shards[shard].dryRunAndPush) {
    for (const mode of MODES) {
      for (const bad of BAD) out.push({ kind: 'dry', title: `schema_validate ${mode}: ${bad.name}`, mode, bad });
      for (const bad of BAD) out.push({ kind: 'push', title: `push ${mode}: ${bad.name} is stored and recorded`, mode, bad });
    }
  }
  return out;
}
