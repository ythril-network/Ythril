/**
 * Numbers the docs quote must match the constants they are quoting.
 *
 * Slice 4d of the pre-release documentation audit. The audit's only real finding so far (#489) was
 * exactly this shape: the user guide said offsite backups were kept forever, the constant said 14, and
 * the mismatch had been silently deleting archives.
 *
 * A cited number is the most quietly dangerous thing a doc can contain. Prose that is vaguely out of
 * date reads as vague; a specific figure reads as authoritative and gets planned around. "Requests
 * time out after 30 s" sets a client's own timeout. "Entries are kept for 90 days" sets a compliance
 * answer. Nothing fails when the constant moves — the sentence just quietly becomes false.
 *
 * ── Explicit pairs, not a scanner ───────────────────────────────────────────────────────────────
 *
 * Earlier slices taught the cost of a clever scanner: matching prose numbers to code constants
 * generically produced far more noise than signal (69 and then 36 false proposals on config keys, 89
 * on routes). So this file names each pair. It is more typing and it will not catch a constant nobody
 * listed — but every failure it reports is real, which is the property that decides whether a check
 * survives or gets skipped.
 *
 * To extend: add a row. The `doc` pattern should be specific enough that it only matches the sentence
 * making the claim.
 *
 * Run: node --test testing/standalone/doc-cited-constants.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANGELOG_FILE, readWholeChangelog } from '../../scripts/_changelog-files.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
/**
 * Read a file — and treat a SPLIT guide as **the whole guide**, not its index.
 *
 * Both the integration guide and the user guide are directories of parts with a link-list index at the
 * old path. Naming a part in a row here would tie it to a numeric prefix, so renumbering on insert would
 * break checks that have nothing to do with the change. The rows say "this number is documented in the
 * guide", which stays true wherever inside it the statement lives.
 *
 * **The split is detected, not listed.** Naming `integration-guide` literally is what made the userguide
 * split a hunt for callers — and the offsite-backup row would have gone on passing against an index that
 * no longer contains the number, which is the exact bug (#489) this file exists for.
 */
const read = (rel) => {
  // The changelog stands in two files until a release; a row naming it asks what it says, in whichever of the two.
  if (rel === CHANGELOG_FILE) return readWholeChangelog();
  // `.md` stripped and then tested for being a DIRECTORY, not merely existing: rows also pass source
  // paths through here (`server/src/config/types.ts`), and an existence check alone matches the file
  // itself and hands it to `readdirSync`.
  const dir = join(ROOT, rel.replace(/\.md$/, ''));
  // The directory's own spelling, compared exactly: on a case-insensitive disk `CHANGELOG.md` would otherwise be read as the frozen
  // `changelog/` parts beside it, and a row naming the changelog fails on that disk only (bundle-266).
  if (rel.endsWith('.md') && existsSync(dir) && statSync(dir).isDirectory() && readdirSync(dirname(dir)).includes(basename(dir))) {
    return readdirSync(dir).filter(f => f.endsWith('.md')).sort()
      .map(f => readFileSync(join(dir, f), 'utf8')).join('\n');
  }
  return readFileSync(join(ROOT, rel), 'utf8');
};

/**
 * A small count as prose spells it: the numeral or the word, and `a minute` for one. For the user guide, which says
 * "ten minutes" where the integration guide says `10`; a pattern built from it still carries the VALUE read from the source.
 */
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const counted = (v, unit) => {
  assert.ok(Number.isInteger(v) && v >= 1 && v < NUMBER_WORDS.length, `${v} ${unit}(s) is not a count this helper can spell`);
  return v === 1 ? `(?:1|one|a) ${unit}` : `(?:${v}|${NUMBER_WORDS[v]}) ${unit}s`;
};

/**
 * Each row: a constant in the source, and the doc sentence that quotes its value.
 *
 * `code` must capture the number in group 1. `doc` must MATCH (the value is interpolated into it), so
 * a changed constant makes the pattern stop matching and the test names both sides.
 */
/**
 * The figures of the absent-bytes sweep (Q-337) the guides state in prose: the wait of a record with a `sha256` (one day), the wait
 * without one and after a restore (30 days, `WAIT_DAYS_FOR_BYTES`), the removals per cycle and the paths one audit entry names.
 * Each is read from the module that owns it, and every guide page that quotes a figure has its own row, so a figure that moves makes
 * the sentence stop matching and the failure names the page.
 */
const ABSENT_BYTES_SWEEP = 'server/src/files/absent-bytes-sweep.ts';
const absentBytesRows = [
  ...[
    ['docs/integration-guide.md', '(setup API)', (v) => new RegExp(`\\*\\*${v} day\\*\\* with a \`sha256\``)],
    ['docs/integration-guide.md', '(files API)', (v) => new RegExp(`\\*\\*${v} day\\*\\* from the day its bytes were first found missing`)],
    ['docs/integration-guide.md', '(upgrading)', (v) => new RegExp(`after \\*\\*${v} day\\*\\* \\(a record with a \`sha256\``)],
    ['docs/userguide.md', '(file page)', (v) => new RegExp(`The wait is \\*\\*${v} day\\*\\*`)],
    ['docs/userguide.md', '(storage page)', (v) => new RegExp(`\\*\\*${v} day\\*\\* for a record with a content hash`)],
    ['docs/decisions/21-a-file-whose-bytes-are-gone-is-removed-here-only-after-evidence-and-an-explicit-delete-keeps-its-tombstone.md', '(decision 21)',
      (v) => new RegExp(`\\(${v} day for a record with a \`sha256\``)],
  ].map(([doc, where, text]) => ({
    what: `how long a record whose bytes are gone waits when it has a sha256 ${where}`,
    source: ABSENT_BYTES_SWEEP,
    code: /export const ABSENT_BYTES_WINDOW_MS = ([0-9_]+);/,
    scale: 86_400_000,   // ms in code, days in prose
    doc,
    text,
  })),
  ...[
    ['docs/integration-guide.md', '(setup API, without a hash)', (v) => new RegExp(`\\*\\*${v} days\\*\\* without, and \\*\\*${v} days\\*\\* for every record`)],
    ['docs/integration-guide.md', '(setup API, the peers\' evidence ends)', (v) => new RegExp(`\\*\\*${v} days\\*\\* after the stamp that requirement ends`)],
    ['docs/integration-guide.md', '(setup API, a restored space)', (v) => new RegExp(`imported within the last ${v} days, \`filesRestoredAt\``)],
    ['docs/integration-guide.md', '(files API)', (v) => new RegExp(`\\*\\*${v} days\\*\\* for one\\s+without, and \\*\\*${v} days\\*\\* for every record`)],
    ['docs/integration-guide.md', '(upgrading)', (v) => new RegExp(`or \\*\\*${v} days\\*\\* \\(one without, and every record`)],
    ['docs/integration-guide.md', '(files API, the peers\' evidence ends)', (v) => new RegExp(`\\*\\*${v} days\\*\\* after that day this evidence requirement is dropped`)],
    ['docs/integration-guide.md', '(upgrading, the peers\' evidence ends)', (v) => new RegExp(`\\*\\*${v} days\\*\\* after the note the requirement for peers ends`)],
    ['docs/userguide.md', '(file page, the peers\' evidence ends)', (v) => new RegExp(`\\*\\*${v} days\\*\\* after the bytes were noticed, that wait for peers is dropped`)],
    ['docs/userguide.md', '(storage page, the peers\' evidence ends)', (v) => new RegExp(`\\*\\*${v} days\\*\\* after the note that requirement ends`)],
    ['docs/userguide.md', '(storage page, a restored space)', (v) => new RegExp(`imported within the last ${v} days \\(the restore`)],
    ['docs/integration-guide.md', '(restore, data management API)', (v) => new RegExp(`wait \\*\\*${v} days\\*\\* from the restore`)],
    ['docs/userguide.md', '(file page)', (v) => new RegExp(`\\*\\*${v} days\\*\\* for a record that never had a content hash`)],
    ['docs/userguide.md', '(storage page)', (v) => new RegExp(`\\*\\*${v} days\\*\\* for one without, and \\*\\*${v} days\\*\\* for every record`)],
    ['docs/userguide.md', '(restore)', (v) => new RegExp(`waits \\*\\*${v} days\\*\\* from the restore`)],
    ['docs/decisions/21-a-file-whose-bytes-are-gone-is-removed-here-only-after-evidence-and-an-explicit-delete-keeps-its-tombstone.md', '(decision 21)',
      (v) => new RegExp(`${v} days without one, and ${v} days for every record`)],
  ].map(([doc, where, text]) => ({
    what: `how long a record whose bytes are gone waits when it has no sha256, or its space was restored ${where}`,
    source: 'server/src/files/bytes-wait.ts',
    code: /export const WAIT_DAYS_FOR_BYTES = ([0-9_]+);/,
    doc,
    text,
  })),
  ...[
    ['docs/integration-guide.md', '(setup API)', (v) => new RegExp(`removes at most \\*\\*${v}\\*\\* records per cycle`)],
    ['docs/integration-guide.md', '(files API)', (v) => new RegExp(`At most ${v} records are removed per cycle across spaces`)],
    ['docs/userguide.md', '(storage page)', (v) => new RegExp(`At most \\*\\*${v}\\*\\*\\s+records are removed per cycle`)],
  ].map(([doc, where, text]) => ({
    what: `the most records the absent-bytes sweep removes in one cycle ${where}`,
    source: ABSENT_BYTES_SWEEP,
    code: /export const ABSENT_BYTES_REMOVALS_PER_TICK = ([0-9_]+);/,
    doc,
    text,
  })),
  ...[
    ['docs/integration-guide.md', '(audit log API)', (v) => new RegExp(`\`retiredPaths\` \\(the paths, at most ${v}\\)`)],
    ['docs/userguide.md', '(storage page)', (v) => new RegExp(`naming at most \\*\\*${v}\\*\\* paths`)],
  ].map(([doc, where, text]) => ({
    what: `the most paths one absent-bytes audit entry names ${where}`,
    source: ABSENT_BYTES_SWEEP,
    code: /export const ABSENT_BYTES_AUDIT_PATHS = ([0-9_]+);/,
    doc,
    text,
  })),
];

/**
 * The bounds of the type statistics (Q-1050) the guide states by value, each read from the module that owns it. The tool's own text builds
 * the first two from the same constants (`mcp/tools/entity-type-stats.ts`), so the guide is the only copy that can drift.
 */
const typeStatsRows = [
  ['the entities a type statistics count is exact to', 'server/src/brain/er-model.ts', /export const ER_ENTITY_SCAN_LIMIT = ([0-9_]+);/,
    (v) => new RegExp(`exact up to ${String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} entities`)],
  ['the most fields a type statistics answer counts', 'server/src/spaces/entity-type-stats.ts', /export const FIELD_CAP = ([0-9_]+);/,
    (v) => new RegExp(`at most ${v}\\s+\\(\`truncated\\.fields\``)],
  ['the entities whose keys a type statistics answer reads', 'server/src/spaces/entity-type-stats.ts', /export const KEY_SAMPLE = ([0-9_]+);/,
    (v) => new RegExp(`at most ${v}, fewer for a smaller type`)],
].map(([what, source, code, text]) => ({ what, source, code, doc: 'docs/integration-guide/04d-brain-ops-api.md', text }));

/**
 * A count as the guides write it: a space between the thousands (`1 000`), matched as a space, a no-break space or a narrow one.
 * The value still comes from the source, so a moved constant stops matching.
 */
const grouped = (v) => String(v).replace(/\B(?=(\d{3})+(?!\d))/g, '[ \\u00a0\\u202f]');

/**
 * The bounds of the OWL import and of SPARQL's reading of a schema (Q-776, Q-1099, R9 of fix round 1): the SPARQL API guide states the
 * most patterns one pattern is read into (`ENTAILED_PATTERNS_MAX`), and the Exports guide the most labels the import probes for stored
 * edges and how (`INVERSE_PROBE_LABELS_MAX`, its chunk and its two bounds), the most classes of one `owl:AllDisjointClasses` node and the
 * most pairs of one file; the OWL Round Trip page states the script's walk bounds. Each is read from the module that owns it, so a doc and
 * its constant cannot drift.
 */
function owlRows() {
  const SPARQL_DOC = 'docs/integration-guide/04j-sparql-api.md';
  const EXPORTS_DOC = 'docs/integration-guide/06f-exports.md';
  const PROBE = 'server/src/spaces/schema-rdf-import-act.ts';
  const OWL_READER = 'server/src/rdf/schema-from-rdf-owl.ts';
  const ENTRIES = 'server/src/spaces/schema-rdf-entries.ts';
  return [
    { what: 'the most types or spellings one SPARQL pattern is read into', source: 'server/src/rdf/entailing-quad-source.ts', code: /export const ENTAILED_PATTERNS_MAX = ([0-9_]+);/,
      doc: SPARQL_DOC, text: (v) => new RegExp(`reads more than ${v} types or spellings once`) },
    { what: 'the most labels the OWL import probes for stored edges', source: PROBE, code: /export const INVERSE_PROBE_LABELS_MAX = ([0-9_]+);/,
      doc: EXPORTS_DOC, text: (v) => new RegExp(`at most ${grouped(v)} labels \\(\`INVERSE_PROBE_LABELS_MAX\``) },
    { what: 'the labels one probe read of the OWL import asks for', source: PROBE, code: /export const INVERSE_PROBE_CHUNK = ([0-9_]+);/,
      doc: EXPORTS_DOC, text: (v) => new RegExp(`in chunks of ${v} under`) },
    { what: 'the longest one probe read of the OWL import may take', source: PROBE, code: /export const INVERSE_PROBE_MAX_MS = ([0-9_]+);/, scale: 1000,
      doc: EXPORTS_DOC, text: (v) => new RegExp(`under ${v} seconds each`) },
    { what: 'the longest the whole probe of the OWL import may take', source: PROBE, code: /export const INVERSE_PROBE_TOTAL_MS = ([0-9_]+);/, scale: 1000,
      doc: EXPORTS_DOC, text: (v) => new RegExp(`${v} seconds in all`) },
    { what: 'the most classes one owl:AllDisjointClasses node is read with', source: OWL_READER, code: /export const ALL_DISJOINT_MEMBERS_MAX = ([0-9_]+);/,
      doc: EXPORTS_DOC, text: (v) => new RegExp(`more than ${v} classes \\(\`ALL_DISJOINT_MEMBERS_MAX\``) },
    { what: 'the most pairs the owl:AllDisjointClasses nodes of one file make', source: OWL_READER, code: /export const ALL_DISJOINT_PAIRS_MAX = ([0-9_]+);/,
      doc: EXPORTS_DOC, text: (v) => new RegExp(`past ${grouped(v)} pairs \\(\`ALL_DISJOINT_PAIRS_MAX\``) },
    { what: 'the most classes the OWL schema import reads a type as inheriting from', source: 'server/src/rdf/schema-from-rdf-class-lines.ts', code: /export const INHERITED_FROM_MAX = ([0-9_]+);/,
      doc: EXPORTS_DOC, text: (v) => new RegExp(`at most ${v} of them \\(\`INHERITED_FROM_MAX\``) },
    { what: 'the most units the reading of one schema file counts', source: 'server/src/rdf/schema-from-rdf-texts.ts', code: /export const SCHEMA_RDF_MAX_READS = ([0-9_]+);/,
      doc: EXPORTS_DOC, text: (v) => new RegExp(`counts at most ${grouped(v)} units, the most for one schema file \\(\`schemaRdfMaxReads\``) },
    { what: 'the most statements one schema file holds', source: 'server/src/rdf/schema-from-rdf-texts.ts', code: /export const SCHEMA_RDF_MAX_QUADS = ([0-9_]+);/,
      doc: EXPORTS_DOC, text: (v) => new RegExp(`a file holds at most ${grouped(v)} statements`) },
    { what: 'the longest value an entry of the schema import answer repeats', source: ENTRIES, code: /export const ENTRY_VALUE_MAX = ([0-9_]+);/,
      doc: EXPORTS_DOC, text: (v) => new RegExp(`An entry repeats a value of at most ${grouped(v)} characters of JSON`) },
    { what: 'the longest address an entry of the schema import answer shows', source: ENTRIES, code: /export const ENTRY_TEXT_MAX = ([0-9_]+);/,
      doc: EXPORTS_DOC, text: (v) => new RegExp(`An address of more than ${grouped(v)} characters is cut`) },
    { what: 'the most entities the round-trip script walks from', source: 'scripts/owl-round-trip.mjs', code: /export const WALK_STARTS_MAX = ([0-9_]+);/,
      doc: 'docs/integration-guide/06k-owl.md', text: (v) => new RegExp(`at most the first ${v} entities by name`) },
    { what: 'the most labels the round-trip script walks over from each entity', source: 'scripts/owl-round-trip.mjs', code: /export const WALK_LABELS_MAX = ([0-9_]+);/,
      doc: 'docs/integration-guide/06k-owl.md', text: (v) => new RegExp(`entities by name and ${v} labels`) },
  ];
}

const CITED = [
  ...absentBytesRows,
  ...typeStatsRows,
  {
    what: 'the most types one type relation list names',
    source: 'schema/src/space-meta.ts',
    code: /export const TYPE_RELATION_TARGETS_MAX = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`at most ${v} \\(\`TYPE_RELATION_TARGETS_MAX\``),
  },
  {
    what: 'how much the types of one kind may inherit from each other',
    source: 'schema/src/hierarchy.ts',
    code: /export const HIERARCHY_SIZE_MAX = ([0-9_]+);/,
    doc: 'docs/integration-guide/06i-type-relations.md',
    text: (v) => new RegExp(`inherit from each other may count at most ${Number(v).toLocaleString('en-US')}, for each kind`),
  },
  {
    what: 'the causes one schema refusal names',
    source: 'schema/src/refusal-rows.ts',
    code: /export const REFUSAL_ROWS_MAX = ([0-9_]+);/,
    doc: 'docs/integration-guide/06i-type-relations.md',
    text: (v) => new RegExp(`hold at most ${Number(v).toLocaleString('en-US')}\\s+rows together`),
  },
  {
    what: 'the ignored relations and edge label fields one meta answer names',
    source: 'server/src/spaces/type-reading.ts',
    code: /const IGNORED_NAMED_MAX = ([0-9_]+);/,
    doc: 'docs/integration-guide/06i-type-relations.md',
    text: (v) => new RegExp(`\`ignored\` holds the first ${Number(v).toLocaleString('en-US')} of them`),
  },
  ...owlRows(),
  {
    what: 'sync peer request timeout',
    source: 'server/src/sync/peer-timeouts.ts',
    code: /const FETCH_TIMEOUT_MS = ([0-9_]+);/,
    scale: 1000,   // ms in code, seconds in prose
    doc: 'docs/network-types.md',
    text: (v) => new RegExp(`${v}\\s*s\\b[^.]*small requests`, 'i'),
  },
  {
    what: 'sync batch transfer timeout',
    source: 'server/src/sync/peer-timeouts.ts',
    code: /const BATCH_FETCH_TIMEOUT_MS = ([0-9_]+);/,
    scale: 1000,
    doc: 'docs/network-types.md',
    text: (v) => new RegExp(`${v}\\s*s\\b[^.]*batch transfers`, 'i'),
  },
  {
    what: 'schema-library catalog proxy timeout',
    source: 'server/src/api/schema-library.ts',
    code: /const CATALOG_PROXY_TIMEOUT_MS = ([0-9_]+);/,
    scale: 1000,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`request times out\\*\\*\\s*\\(${v}\\s*s\\)`, 'i'),
  },
  {
    what: 'audit entry retention',
    source: 'server/src/audit/audit.ts',
    code: /const DEFAULT_RETENTION_DAYS = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`retentionDays\`? \\(default ${v}\\)`),
  },
  {
    what: 'record-change retention',
    source: 'server/src/audit/change-retention.ts',
    code: /export const DEFAULT_RECORD_CHANGE_RETENTION_DAYS = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`recordChangeRetentionDays\`[^|]*\\|[^|]*\\|\\s*\`${v}\``),
  },
  {
    what: 'offsite backup retention — the claim that was WRONG and started this slice',
    source: 'server/src/db/backup-scheduler.ts',
    code: /const DEFAULT_KEEP_OFFSITE = ([0-9_]+);/,
    doc: 'docs/userguide.md',
    text: (v) => new RegExp(`Default: ${v}\\*\\*`),
  },
  {
    what: 'SSRF redirect hop limit',
    source: 'server/src/util/ssrf.ts',
    code: /const maxRedirects = opts\.maxRedirects \?\? ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`defaults to ${v} and is configurable via \`webhookMaxRedirects\``),
  },
  {
    what: 'minimum detectable face size, as a fraction of the shorter image side',
    source: 'server/src/config/loader.ts',
    code: /minFaceSizeFraction: (0\.[0-9]+),/,
    scale: 0.01,   // fraction in code, percent in prose
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`default: ${v}% of the shorter image side`),
  },
  {
    // Set from measurement (`testing/bench/merge-hub-in-one-transaction.mjs`), so it is a number that MOVES — and a
    // caller sizes its own hub-splitting around the one the guide states.
    what: 'the most records one merge relinks (integration guide)',
    source: 'server/src/brain/merge.ts',
    code: /export const MERGE_MAX_RELINKS = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`One merge relinks at most \\*\\*${v}\\*\\* records`),
  },
  {
    what: 'the most records one merge relinks (user guide)',
    source: 'server/src/brain/merge.ts',
    code: /export const MERGE_MAX_RELINKS = ([0-9_]+);/,
    doc: 'docs/userguide.md',
    text: (v) => new RegExp(`more than \\*\\*${v}\\*\\* links, relationships`),
  },
  {
    what: 'the most characters of one value a log line carries (integration guide)',
    source: 'schema/src/text.ts',
    code: /export const LOG_VALUE_MAX = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`cut at \\*\\*${v}\\*\\* characters per value`),
  },
  {
    what: 'how many references a write\'s reference refusal names (integration guide)',
    source: 'server/src/spaces/schema-violation-codes.ts',
    code: /const REFS_NAMED = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`names its first \\*\\*${v}\\*\\* references`),
  },
  {
    what: 'how much of one reference a reference refusal quotes (integration guide)',
    source: 'server/src/spaces/schema-violation-codes.ts',
    code: /const REF_QUOTED = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`references, each cut at \\*\\*${v}\\*\\* characters`),
  },
  {
    what: 'how many unknown keys a REST body refusal names (integration guide, bundle-30 I6 C18)',
    source: 'server/src/brain/query.ts',
    code: /const UNKNOWN_NAMED = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`its first \\*\\*${v}\\*\\* unknown keys`),
  },
  {
    what: 'how much of one unknown key either door quotes (integration guide, bundle-30 I6 C18)',
    source: 'schema/src/text.ts',
    code: /export const NAME_QUOTED = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`each unknown key\\s+cut at \\*\\*${v}\\*\\* characters`),
  },
  {
    what: 'contradiction-scanner similarity threshold',
    source: 'server/src/config/types-scanners.ts',
    code: /Default: (0\.[0-9]+)\./,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`default is therefore left at ${v}`),
  },
  {
    // A constant, not a setting, so the guide states the figure and not the name (`env-var-docs-coverage` reads every
    // upper-case name in the guide as an environment variable). It is added to how long a hold can last (`Q-380`).
    what: 'how long the write bound\'s backstop spends ending the server operation before it answers',
    source: 'server/src/db/write-bound.ts',
    code: /export const KILL_WAIT_MS = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`within at most ${v} ms\\. Only then is the hold released`),
  },
  // ── bundle-53: the figures an operator plans around when the database slows or stops answering ─────────────────────────
  // Every one is read from the module that owns it; the guide states them in the sentence the pattern names, so a figure
  // that moves makes the sentence stop matching and this row names both sides.
  {
    what: 'the client\'s connect timeout when MONGO_URI names none (MONGO_URI row, hosting)',
    source: 'server/src/db/client-options.ts',
    code: /export const CONNECT_TIMEOUT_MS = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`\`connectTimeoutMS=${v}\``),
  },
  {
    what: 'the client\'s heartbeat frequency when MONGO_URI names none (MONGO_URI row, hosting)',
    source: 'server/src/db/client-options.ts',
    code: /export const HEARTBEAT_FREQUENCY_MS = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`\`heartbeatFrequencyMS=${v}\``),
  },
  {
    what: 'the client\'s server-selection timeout when MONGO_URI names none (MONGO_URI row, hosting)',
    source: 'server/src/db/client-options.ts',
    code: /export const SERVER_SELECTION_TIMEOUT_MS = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`\`serverSelectionTimeoutMS=${v}\``),
  },
  {
    what: 'the per-operation bound of a background housekeeping job (hosting, environment table)',
    source: 'server/src/db/write-bound.ts',
    code: /const DEFAULT_HOUSEKEEPING_OP_MS = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`\\| \`YTHRIL_HOUSEKEEPING_OP_TIMEOUT_MS\` \\| \`${v}\` \\|`),
  },
  {
    what: 'the bound of a queue claim or a stall reset (background jobs note, setup API)',
    source: 'server/src/db/write-bound.ts',
    code: /export const CLAIM_OP_MS = ([0-9_]+);/,
    scale: 1000,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`claim or a stall reset[^.]*\\*\\*${v} s\\*\\*`, 'i'),
  },
  {
    what: 'how many spaces in a row may time out before a housekeeping pass stops (background jobs note, setup API)',
    source: 'server/src/util/housekeeping-walk.ts',
    code: /export const STALLED_AFTER_TIMEOUTS = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`\\*\\*${v}\\*\\* spaces in a row`),
  },
  {
    what: 'the first quarantine of a space that timed out (background jobs note, setup API)',
    source: 'server/src/util/housekeeping-walk.ts',
    code: /export const QUARANTINE_BASE_MS = ([0-9_]+);/,
    scale: 1000,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`quarantine starts at \\*\\*${v} s\\*\\*`),
  },
  {
    what: 'the longest a quarantine grows to (background jobs note, setup API)',
    source: 'server/src/util/housekeeping-walk.ts',
    code: /export const QUARANTINE_MAX_MS = ([0-9_]+);/,
    scale: 1000,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`doubles up to \\*\\*${v} s\\*\\*`),
  },
  {
    what: 'how often one failure is said in the log, per step and space (background jobs note, setup API)',
    source: 'server/src/util/warn-once.ts',
    code: /export const SAY_ONCE_WINDOW_MS = ([0-9_]+) \* 60_000;/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`once per \\*\\*${v} minutes\\*\\*`),
  },
  {
    what: 'how often the retention sweep runs (write semantics)',
    source: 'server/src/brain/ttl-sweep.ts',
    code: /export const SWEEP_INTERVAL_MS = ([0-9_]+) \* 60_000;/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`every \\*\\*${v} minutes\\*\\*`),
  },
  {
    what: 'the most records the retention sweep deletes per collection per cycle (write semantics)',
    source: 'server/src/brain/ttl-sweep.ts',
    code: /export const SWEEP_BATCH = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`up to \\*\\*${v}\\*\\* records? per collection`),
  },
  {
    what: 'the most distinct records the retention sweep looks at per collection per cycle (write semantics)',
    source: 'server/src/brain/ttl-sweep.ts',
    code: /export const ATTEMPT_CAP = ([0-9_]+);/,
    doc: 'docs/integration-guide.md',
    text: (v) => new RegExp(`no more than \\*\\*${v}\\*\\* distinct records`),
  },

  // ── the user guide's copies of the same figures (bundle-53 G28), in the operator's words ───────────────────────────────
  // Prose spells a small number ("ten minutes", "a minute"), so these patterns take the numeral or the word
  // (`counted`), and a sentence that wraps across a line is matched with `\s+`.
  {
    what: 'the connect timeout when MONGO_URI names none (user guide, MongoDB connection)',
    source: 'server/src/db/client-options.ts',
    code: /export const CONNECT_TIMEOUT_MS = ([0-9_]+);/,
    scale: 1000,
    doc: 'docs/userguide/05-storage-data-and-audit.md',
    text: (v) => new RegExp(`connectTimeoutMS\` \\(how long a new connection may take, \\*\\*${v} seconds\\*\\*`),
  },
  {
    what: 'the heartbeat frequency when MONGO_URI names none (user guide, MongoDB connection)',
    source: 'server/src/db/client-options.ts',
    code: /export const HEARTBEAT_FREQUENCY_MS = ([0-9_]+);/,
    scale: 1000,
    doc: 'docs/userguide/05-storage-data-and-audit.md',
    text: (v) => new RegExp(`heartbeatFrequencyMS\` \\(how often the server is asked whether it is alive, \\*\\*${v} seconds\\*\\*`),
  },
  {
    what: 'the server-selection timeout when MONGO_URI names none (user guide, MongoDB connection)',
    source: 'server/src/db/client-options.ts',
    code: /export const SERVER_SELECTION_TIMEOUT_MS = ([0-9_]+);/,
    scale: 1000,
    doc: 'docs/userguide/05-storage-data-and-audit.md',
    text: (v) => new RegExp(`serverSelectionTimeoutMS\` \\(how long an operation waits to find a server, \\*\\*${v} seconds\\*\\*`),
  },
  {
    what: 'how long Test Connection waits by default (user guide, MongoDB connection)',
    source: 'server/src/db/conn-test.ts',
    code: /const TEST_TIMEOUT_MS = ([0-9_]+);/,
    scale: 1000,
    doc: 'docs/userguide/05-storage-data-and-audit.md',
    text: (v) => new RegExp(`it waits \\*\\*${v} seconds\\*\\* by default`),
  },
  {
    what: 'the housekeeping bound, in minutes (user guide, Server Log)',
    source: 'server/src/db/write-bound.ts',
    code: /const DEFAULT_HOUSEKEEPING_OP_MS = ([0-9_]+);/,
    scale: 60_000,
    doc: 'docs/userguide/05-storage-data-and-audit.md',
    text: (v) => new RegExp(`\\*\\*${v} minutes\\*\\* by default \\(\`YTHRIL_HOUSEKEEPING_OP_TIMEOUT_MS\``),
  },
  {
    what: 'the housekeeping bound, in ms, in the line the log says (user guide, Server Log)',
    source: 'server/src/db/write-bound.ts',
    code: /const DEFAULT_HOUSEKEEPING_OP_MS = ([0-9_]+);/,
    doc: 'docs/userguide/05-storage-data-and-audit.md',
    text: (v) => new RegExp(`past its time bound of\\s+${v} ms \\(YTHRIL_HOUSEKEEPING_OP_TIMEOUT_MS\\)`),
  },
  {
    what: 'the first quarantine, in the line the log says (user guide, Server Log)',
    source: 'server/src/util/housekeeping-walk.ts',
    code: /export const QUARANTINE_BASE_MS = ([0-9_]+);/,
    scale: 1000,
    doc: 'docs/userguide/05-storage-data-and-audit.md',
    text: (v) => new RegExp(`retried after quarantine \\(${v}s\\)`),
  },
  {
    what: 'the first quarantine, in words (user guide, Server Log)',
    source: 'server/src/util/housekeeping-walk.ts',
    code: /export const QUARANTINE_BASE_MS = ([0-9_]+);/,
    scale: 60_000,
    doc: 'docs/userguide/05-storage-data-and-audit.md',
    text: (v) => new RegExp(`left alone by every background job for ${counted(v, 'minute')}, then for longer`),
  },
  {
    what: 'the longest quarantine, in words (user guide, Server Log)',
    source: 'server/src/util/housekeeping-walk.ts',
    code: /export const QUARANTINE_MAX_MS = ([0-9_]+);/,
    scale: 60_000,
    doc: 'docs/userguide/05-storage-data-and-audit.md',
    text: (v) => new RegExp(`up to ${counted(v, 'minute')}\\*\\*, so the other spaces`),
  },
  {
    what: 'how often one failure is said, in words (user guide, Server Log)',
    source: 'server/src/util/warn-once.ts',
    code: /export const SAY_ONCE_WINDOW_MS = ([0-9_]+) \* 60_000;/,
    doc: 'docs/userguide/05-storage-data-and-audit.md',
    text: (v) => new RegExp(`its line is said at most once every\\s+${counted(v, 'minute')}\\*\\*`),
  },
  {
    what: 'how often a skipped tick is said, in words (user guide, Server Log)',
    source: 'server/src/util/warn-once.ts',
    code: /export const SAY_ONCE_WINDOW_MS = ([0-9_]+) \* 60_000;/,
    doc: 'docs/userguide/05-storage-data-and-audit.md',
    text: (v) => new RegExp(`has been running for <n>s\`, at most once every ${counted(v, 'minute')}`),
  },
  {
    what: 'how many records the retention sweep deletes per collection per cycle (user guide, Server Log)',
    source: 'server/src/brain/ttl-sweep.ts',
    code: /export const SWEEP_BATCH = ([0-9_]+);/,
    doc: 'docs/userguide/05-storage-data-and-audit.md',
    text: (v) => new RegExp(`up to\\s+\\*\\*${v}\\*\\* expired records per collection every`),
  },
  {
    what: 'how often the retention sweep runs (user guide, Server Log)',
    source: 'server/src/brain/ttl-sweep.ts',
    code: /export const SWEEP_INTERVAL_MS = ([0-9_]+) \* 60_000;/,
    doc: 'docs/userguide/05-storage-data-and-audit.md',
    text: (v) => new RegExp(`per collection every \\*\\*${v} minutes\\*\\*`),
  },
  {
    what: 'how often the retention sweep runs (user guide, Settings)',
    source: 'server/src/brain/ttl-sweep.ts',
    code: /export const SWEEP_INTERVAL_MS = ([0-9_]+) \* 60_000;/,
    doc: 'docs/userguide/04-settings.md',
    text: (v) => new RegExp(`a sweep that runs every ${v} minutes`),
  },
  {
    what: 'how many records the retention sweep deletes per collection per cycle (user guide, Settings)',
    source: 'server/src/brain/ttl-sweep.ts',
    code: /export const SWEEP_BATCH = ([0-9_]+);/,
    doc: 'docs/userguide/04-settings.md',
    text: (v) => new RegExp(`deletes up to\\s+\\*\\*${v}\\*\\* expired records per collection`),
  },
  {
    what: 'how often the unsatisfiable write concern is said in the log (user guide, MongoDB connection)',
    source: 'server/src/brain/store-failure.ts',
    code: /const WRITE_CONCERN_WARNING_WINDOW_MS = ([0-9_]+);/,
    scale: 60_000,
    doc: 'docs/userguide/05-storage-data-and-audit.md',
    text: (v) => new RegExp(`at most once\\s+${counted(v, 'minute')}; change the write concern`),
  },
  {
    what: 'how often the embedding worker\'s stall check runs (user guide, Brain)',
    source: 'server/src/brain/embed-worker.ts',
    code: /const STALL_SWEEP_MS = ([0-9_]+);/,
    scale: 60_000,
    doc: 'docs/userguide/02c-review.md',
    text: (v) => new RegExp(`stall check, which runs \\*\\*once ${v === 1 ? 'a minute' : `every ${counted(v, 'minute')}`}\\*\\*`),
  },
  {
    what: 'how often the reindex watcher looks (user guide, Brain)',
    source: 'server/src/brain/reindex.ts',
    code: /const WATCH_MS = ([0-9_]+);/,
    scale: 1000,
    doc: 'docs/userguide/02c-review.md',
    text: (v) => new RegExp(`a watcher that looks every \\*\\*${v} seconds\\*\\*`),
  },
  {
    what: 'how often the reindex watcher looks (integration guide, reindex)',
    source: 'server/src/brain/reindex.ts',
    code: /const WATCH_MS = ([0-9_]+);/,
    scale: 1000,
    doc: 'docs/integration-guide/04d-brain-ops-api.md',
    text: (v) => new RegExp(`a watcher that looks every \\*\\*${v} seconds\\*\\*`),
  },
  {
    what: 'how long before a reindex run whose sweeper died is taken over (integration guide, reindex)',
    source: 'server/src/brain/reindex.ts',
    code: /const SWEEP_LEASE_STALE_MS = ([0-9_]+);/,
    scale: 60_000,
    doc: 'docs/integration-guide/04d-brain-ops-api.md',
    text: (v) => new RegExp(`taken over after \\*\\*${v === 1 ? 'a minute' : counted(v, 'minute')}\\*\\*`),
  },
  {
    what: 'how long before a reindex run whose sweeper died is taken over (user guide, Brain)',
    source: 'server/src/brain/reindex.ts',
    code: /const SWEEP_LEASE_STALE_MS = ([0-9_]+);/,
    scale: 60_000,
    doc: 'docs/userguide/02c-review.md',
    text: (v) => new RegExp(`taken over after \\*\\*${v === 1 ? 'a minute' : counted(v, 'minute')}\\*\\*`),
  },
  // The age at which a scan hold is WARNED (Q-697): a time and not a count of runs, quoted by the pages an integrator and an operator read.
  // An operator plans around "20 hours" (a daily scan that holds twice in a row warns), so a changed constant is a changed answer.
  ...[
    ['docs/integration-guide/14-duplicates-and-webhooks.md', (v) => `held for \\*\\*${v} hours\\*\\* or more`],
    ['docs/userguide/05-storage-data-and-audit.md', (v) => `held for \\*\\*${v} hours\\*\\* or more`],
    ['docs/userguide/02c-review.md', (v) => `lasted ${v} hours`],
  ].map(([doc, sentence]) => ({
    what: `how old a scan hold is before it is warned (${doc})`,
    source: 'server/src/brain/scan-cursor.ts',
    code: /export const HOLD_WARN_AFTER_MS = ([0-9_]+);/,
    scale: 3_600_000,   // ms in code, hours in prose
    doc,
    text: (v) => new RegExp(sentence(v)),
  })),
  // The file-stamp report's reach, said in the two pages an integrator and an operator read: a file whose row lies beyond it is
  // "not checked" on every call, so a changed figure is a changed answer.
  ...['docs/integration-guide/06-spaces-api.md', 'docs/userguide/05-storage-data-and-audit.md'].flatMap(doc => [
    {
      what: `file-stamp report: pages walked per peer (${doc})`,
      source: 'server/src/files/file-stamp-report.ts',
      code: /export const MAX_FEED_PAGES_PER_PEER = ([0-9_]+);/,
      doc,
      text: (v) => new RegExp(`at most ${v}\\s+pages\\s+of\\s+[0-9]+\\s+rows`),
    },
    {
      what: `file-stamp report: rows per feed page (${doc})`,
      source: 'server/src/files/file-stamp-report.ts',
      code: /const FEED_PAGE = ([0-9_]+);/,
      doc,
      text: (v) => new RegExp(`at most\\s+[0-9]+\\s+pages\\s+of\\s+${v}\\s+rows`),
    },
  ]),
  // The CEL rule limits the schema guide quotes in one paragraph ("Limits", 06a). Each is refused at save naming the rule, so a
  // number here that drifts from the engine is a caller told the wrong ceiling.
  ...[
    ['rule length', /export const MAX_RULE_LENGTH = ([0-9_]+);/, (v) => `a rule is at most ${v} characters`],
    ['rule message length', /export const MAX_MESSAGE_LENGTH = ([0-9_]+);/, (v) => `its message at most ${v};`],
    ['rules per type', /export const MAX_RULES_PER_TYPE = ([0-9_]+);/, (v) => `at most ${v} rules on a type`],
    ['rules per space', /export const MAX_RULES_PER_SPACE = ([0-9_]+);/, (v) => `rules on a type, ${v} on the space`],
    ['rules applying to one record', /export const MAX_APPLICABLE_RULES = ([0-9_]+);/, (v) => `on the space, and ${v}\\s+that \\*\\*apply to one record`],
    ['rule expression parts', /const AST_NODE_LIMIT = ([0-9_]+);/, (v) => `an expression has at most ${v} parts`],
    ['rules of all types', /const SCHEMA_RULES = ([0-9_]+);/, (v) => `the types of one schema hold at most ${Number(v).toLocaleString('en-US')} rules together`],
    ['parts of the patterns of a rule', /const RULE_PATTERN_PARTS = ([0-9_]+);/, (v) => `have at most ${Number(v).toLocaleString('en-US')} parts together, every count written out`],
    ['parts of the patterns of all types', /const SCHEMA_PATTERN_PARTS = ([0-9_]+);/, (v) => `those of all types at most ${Number(v).toLocaleString('en-US')}\\.`],
    ['list a rule reads', /const LIST_CAP = ([0-9_]+);/, (v) => `lists of up to ${v}`],
    ['map a rule reads', /const MAP_CAP = ([0-9_]+);/, (v) => `maps\\s+of up to ${v} entries`],
    ['string a rule reads', /export const LONGEST_CHECKED_STRING = ([0-9_]+);/, (v) => `strings up to ${Number(v).toLocaleString('en-US')} characters`],
  ].map(([what, code, sentence]) => ({
    what: `CEL ${what}`,
    source: 'schema/src/rules.ts',
    code,
    doc: 'docs/integration-guide/06a-schema-api.md',
    text: (v) => new RegExp(sentence(v)),
  })),
  // How much of a validated import body one page lands (Q-267): a page closes at a count OR a byte size, whichever comes first. The guide
  // said "a page of 500 documents" after the byte bound landed (b9e0cd1e9), which tells an operator 500 records of 10 MB are one 5 GB page.
  {
    what: 'the documents one import page lands at most (admin guide)',
    source: 'server/src/sync/space-import.ts',
    code: /export const IMPORT_PAGE_SIZE = ([0-9_]+);/,
    doc: 'docs/integration-guide/12-admin-api.md',
    text: (v) => new RegExp(`a page closing at \\*\\*${v}\\*\\* documents or about \\*\\*[0-9]+ MiB\\*\\* of them,\\s+whichever\\s+comes\\s+first`),
  },
  {
    what: 'the bytes one import page lands at most, in MiB (admin guide)',
    source: 'server/src/sync/export-stream.ts',
    code: /export const PAGE_MAX_BYTES = ([0-9]+) \* 1024 \* 1024;/,
    doc: 'docs/integration-guide/12-admin-api.md',
    text: (v) => new RegExp(`documents or about \\*\\*${v} MiB\\*\\* of them,\\s+whichever\\s+comes\\s+first`),
  },
  // The shipped budget of each model slot (`MODEL_SLOT_DEFAULT_MS`), which `05b-media-embedding.md` states in the `modelSlots.<slot>.timeoutMs` row:
  // "vision 120 s, stt 300 s, ... and 60 s for the four document slots and for `decision`". An operator sizes a gateway timeout from it.
  ...['vision', 'stt', 'embedding', 'rerank', 'nli', 'faceExternal'].map(slot => ({
    what: `the ${slot} model slot's default budget`,
    source: 'server/src/config/model-slots.ts',
    code: new RegExp(`^\\s*${slot}: ([0-9_]+),`, 'm'),
    scale: 1000,
    doc: 'docs/integration-guide/05b-media-embedding.md',
    text: (v) => new RegExp(`\\b${slot} ${v} s\\b`),
  })),
  ...['assist', 'docVlm', 'docRepair', 'docVerify', 'decision'].map(slot => ({
    what: `the ${slot} model slot's default budget (the document slots and decision)`,
    source: 'server/src/config/model-slots.ts',
    code: new RegExp(`^\\s*${slot}: ([0-9_]+),`, 'm'),
    scale: 1000,
    doc: 'docs/integration-guide/05b-media-embedding.md',
    text: (v) => new RegExp(`and ${v} s for the four document slots and for \`decision\``),
  })),
  {
    what: 'the most paths a file manifest names as unreadable',
    source: 'server/src/files/unreadable-paths.ts',
    code: /export const MAX_UNREADABLE_PATHS = ([0-9_]+);/,
    doc: 'docs/integration-guide/09-sync-api.md',
    text: (v) => new RegExp(`at most ${v} paths, sorted`),
  },
  // The schema snapshot retention (bundle-266): how long a version nothing uses waits before the sweep removes it, and how many rounds of
  // `unknown_fingerprint` from every member give an owed version up. The protocol page and the changelog each state both in prose.
  ...['docs/sync-protocol.md', 'CHANGELOG.md'].map(doc => ({
    what: `how long an unused schema version waits before the sweep removes it (${doc})`,
    source: 'server/src/spaces/schema-snapshot.ts',
    code: /export const SNAPSHOT_REMOVAL_GRACE_MS = ([0-9_]+) \* 60 \* 60_000;/,
    scale: 24,   // hours in code, days in prose
    doc,
    text: (v) => new RegExp(`removes it no sooner than ${v === 1 ? 'a day' : counted(v, 'day')} after it first found it unused`),
  })),
  ...[
    ['docs/sync-protocol.md', (v) => new RegExp(`After (?:${v}|${NUMBER_WORDS[v]}) such rounds in a row it is given up`)],
    ['CHANGELOG.md', (v) => new RegExp(`answered \`unknown_fingerprint\` for ${counted(v, 'round')} in a row is no longer asked for`)],
  ].map(([doc, text]) => ({
    what: `how many rounds of unknown_fingerprint from every member give an owed schema version up (${doc})`,
    source: 'server/src/sync/schema-snapshot-owed.ts',
    code: /export const OWED_GIVE_UP_ROUNDS = ([0-9_]+);/,
    doc,
    text,
  })),
  // The count limits on an ingest `extraction` (Q-167): the Ingest API page states each beside the list it limits.
  ...[
    ['MAX_INGEST_SESSIONS', 'sessions', 'sessions'],
    ['MAX_EXTRACTION_ENTITIES', 'entities', 'entities'],
    ['MAX_EXTRACTION_EXISTING_ENTITIES', 'existingEntities', 'existing entities'],
    ['MAX_EXTRACTION_CHRONO', 'chrono', 'dated events'],
    ['MAX_EXTRACTION_CLAIMS', 'claims', 'claims'],
    ['MAX_EXTRACTION_EDGES', 'edges', 'edges'],
  ].map(([constant, list, what]) => ({
    what: `the most ${what} an ingest extraction holds`,
    source: 'server/src/util/request-bounds.ts',
    code: new RegExp(`export const ${constant} = ([0-9_]+);`),
    doc: 'docs/integration-guide/04i-ingest-api.md',
    text: (v) => new RegExp(`${v} \`${list}\``),
  })),
  {
    what: 'the most distinct query words a large-space lexical search counts and sends (Q-105 review, finding 2)',
    source: 'server/src/brain/lexical-search.ts',
    code: /export const LEXICAL_MAX_TOKENS = ([0-9_]+);/,
    doc: 'docs/integration-guide/04a-recall-api.md',
    text: (v) => new RegExp(`only the first ${v} distinct words of a query are searched`),
  },
  {
    what: 'the most turns an ingest extraction holds between its sessions',
    source: 'server/src/util/request-bounds.ts',
    code: /export const MAX_INGEST_TURNS = ([0-9_]+);/,
    doc: 'docs/integration-guide/04i-ingest-api.md',
    text: (v) => new RegExp(`${v} turns between them`),
  },
  // bundle-441 (vet g2 D3): the Graph tab's side lists and its search field state their caps in the guide
  {
    what: 'the most records a Graph side list and the screen-reader list name',
    source: 'client/src/app/core/graph-cloud/in-view.ts',
    code: /export const IN_VIEW_CAP = ([0-9_]+);/,
    doc: 'docs/userguide/02b-graph.md',
    text: (v) => new RegExp(`${v} most connected`),
  },
  {
    what: 'the most records the Neighbourhood list and the Tab order of the side lists name (review-c 5)',
    source: 'client/src/app/core/graph-cloud/in-view.ts',
    code: /export const IN_VIEW_CAP = ([0-9_]+);/,
    doc: 'docs/userguide/02b-graph.md',
    text: (v) => new RegExp(`lists up to ${v} of the records the pick lights`),
  },
  {
    what: 'the most records the side lists offer to Tab (review-d 5)',
    source: 'client/src/app/core/graph-cloud/in-view.ts',
    code: /export const IN_VIEW_CAP = ([0-9_]+);/,
    doc: 'docs/userguide/02b-graph.md',
    text: (v) => new RegExp(`are buttons, up to ${v} of\\s+them`),
  },
  {
    what: 'the most characters the Graph search field takes',
    source: 'client/src/app/shared/view-bar/view-bar-search.component.ts',
    code: /export const SEARCH_MAX_CHARS = ([0-9_]+);/,
    doc: 'docs/userguide/02b-graph.md',
    text: (v) => new RegExp(`${v} characters`),
  },
  // bundle-443: the graph cloud's kinds=all section of the integration guide states its trim, its ceilings and the forced read's bounds.
  ...[
    ['the code points a kinds=all record name is cut to', 'GRAPH_CLOUD_NAME_CHARS', (v) => `cut to its first ${v} characters`],
    ['the records a kinds=all cloud shows before it cuts', 'GRAPH_CLOUD_MAX_RECORDS', (v) => `Over ${v} records or`],
    ['the lines a kinds=all cloud shows before it cuts', 'GRAPH_CLOUD_MAX_EDGES', (v) => `records or ${v} lines the answer is`],
    ['the records an all=1 cloud shows', 'GRAPH_CLOUD_ALL_MAX_RECORDS', (v) => `raise the ceilings to ${v} records`],
    ['the lines an all=1 cloud shows', 'GRAPH_CLOUD_ALL_MAX_EDGES', (v) => `records and ${v} lines`],
    ['the code points of names an all=1 cloud holds together', 'GRAPH_CLOUD_ALL_MAX_NAME_CHARS', (v) => `at most ${v} characters of names`],
  ].map(([what, name, words]) => ({
    what,
    source: 'server/src/brain/graph-cloud.ts',
    code: new RegExp(`export const ${name} = ([0-9_]+);`),
    doc: 'docs/integration-guide/04-brain-api.md',
    // The guide groups thousands with a space, as the section above it does.
    text: (v) => new RegExp(words(String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ' '))),
  })),
  {
    what: 'the deadline of an all=1 cloud read',
    source: 'server/src/brain/graph-cloud.ts',
    code: /export const GRAPH_CLOUD_ALL_READ_MS = ([0-9_]+);/,
    scale: 1000,
    doc: 'docs/integration-guide/04-brain-api.md',
    text: (v) => new RegExp(`a deadline of ${v} seconds`),
  },
  // What the data model of a space (`actualSchema`) leaves out: a reader adds the rows up, so both limits are part of the answer's meaning.
  {
    what: 'data model: the characters a name may have to get a row of its own',
    source: 'server/src/brain/er-model.ts',
    code: /export const ER_NAME_MAX = ([0-9_]+);/,
    doc: 'docs/integration-guide/04b-graph-api.md',
    text: (v) => new RegExp(`more than ${v} characters[^.]*\`\\(name over ${v} characters\\)\``),
  },
  {
    what: 'data model: the types and relationships that are listed at most',
    source: 'server/src/brain/er-model.ts',
    code: /export const ER_ROWS_MAX = ([0-9_]+);/,
    doc: 'docs/integration-guide/04b-graph-api.md',
    text: (v) => new RegExp(`the ${v.toLocaleString('en-US')} with the most records[^.]*the ${v.toLocaleString('en-US')} with the most edges`),
  },
];

/**
 * Defaults a NEW SPACE is seeded with, which the docs state separately from the absent-value default.
 *
 * These are the second and third real findings of the audit, and they are the same shape as the first:
 * a documented default that contradicts what the code actually does. `strictLinkage` was documented as
 * `false` when an absent value resolves to `true` AND new spaces are seeded `true` — inverting a
 * safety property, so a reader believes reference validation is off when it is on. `validationMode`
 * was documented as defaulting to `off` without mentioning that every space you create is `strict`.
 *
 * Seeded defaults drift more easily than constants because they live in a route rather than in a
 * named constant, so nothing looks like "the default" when you read the code.
 */
const SEEDED_SPACE_DEFAULTS = [
  {
    what: 'a new space is seeded strictLinkage: true',
    code: /strictLinkage: true/,
    doc: /\*\*Default: `true`\*\* — and an absent value also resolves to `true`/,
  },
  {
    what: 'a new space is seeded validationMode: strict',
    code: /validationMode: 'strict'/,
    doc: /A space you create is `strict`, not `off`/,
  },
];

describe('numbers quoted in the docs match the constants they quote', () => {
  it('every cited constant still exists in its source', () => {
    // Guards the check itself: a renamed constant would otherwise make the pair silently untestable.
    for (const row of CITED) {
      const m = read(row.source).match(row.code);
      assert.ok(m, `${row.what}: no longer found in ${row.source} — rename, or update this pairing`);
    }
  });

  for (const row of CITED) {
    it(`${row.what}`, () => {
      const m = read(row.source).match(row.code);
      assert.ok(m, `constant not found in ${row.source}`);
      const raw = Number(m[1].replace(/_/g, ''));
      const value = row.scale ? raw / row.scale : raw;

      assert.match(read(row.doc), row.text(value),
        `${row.source} says ${raw}${row.scale ? ` (${value}s)` : ''}, but ${row.doc} does not state ` +
        'that value. A quoted number that no longer matches is read as authoritative and planned ' +
        'around — update the doc, or the constant.');
    });
  }
});

/**
 * The caps the render sidecars read from their own environment (Q-611), and the number the docs give for each.
 *
 * The defaults live in two places — `sidecars/doc-render/app.py` and `sidecars/doc-office/app.py` are built from
 * separate directories — and in the table of `05a-conversion-pipeline.md`. Three copies of a number that bounds how
 * much memory an untrusted document may take is the shape this file exists for: the table says what an operator
 * plans the container's memory limit around, so a default that moved in one twin and not the table is a limit the
 * operator did not know they had. The twins must agree with each other first; then the table must state that value,
 * as the raw number or in the unit it is read in (MiB for bytes, MP for pixels).
 *
 * The default is read as written in the source: a plain number, or a product of numbers (`100 * 1024 * 1024`),
 * through `os.environ.get(NAME, ...)` or a helper called as `helper("NAME", ...)`.
 */
const RENDER_SIDECARS = ['sidecars/doc-render/app.py', 'sidecars/doc-office/app.py'];
const RENDER_CAP_ROWS = [
  { name: 'RENDER_MAX_BYTES', units: [['MiB', 1024 * 1024]] },
  { name: 'RENDER_MAX_PAGES', units: [] },
  { name: 'RENDER_MAX_PIXELS', units: [['MP', 1e6], ['megapixels', 1e6], ['MiP', 1024 * 1024]] },
  { name: 'RENDER_MAX_RESPONSE_BYTES', units: [['MiB', 1024 * 1024]] },
];
const RENDER_DOC = 'docs/integration-guide/05a-conversion-pipeline.md';

/** The default a sidecar reads for `name`, as a number; null when the source does not read it or writes it in a form this cannot evaluate. */
export function sidecarDefault(src, name) {
  const code = src.split(/\r?\n/).map(l => l.replace(/\s+#[^'"]*$/, '')).join('\n');
  const at = code.search(new RegExp(`["']${name}["']\\s*,`));
  if (at < 0) return null;
  let i = code.indexOf(',', at) + 1;
  let depth = 0; let expr = '';
  for (; i < code.length; i++) {
    const c = code[i];
    if (c === '(') depth++;
    if (c === ')') { if (depth === 0) break; depth--; }
    expr += c;
  }
  const arithmetic = expr.replace(/\bstr\s*\(/g, '(').replace(/["']/g, '').trim();
  if (!/^[0-9_*+\s()]+$/.test(arithmetic)) return null;
  const v = Function(`"use strict"; return (${arithmetic.replace(/_/g, '')});`)();
  return Number.isFinite(v) ? v : null;
}

/** The table row of `name` in the doc, or ''. */
const docRow = (doc, name) => doc.split(/\r?\n/).find(l => l.startsWith('|') && l.includes(`\`${name}\``)) ?? '';

/** Does the row state `value`: as digits (grouping marks allowed) or in one of its units? */
export function rowStates(row, value, units) {
  const plain = row.replace(/[,_\s\u{202F}]/gu, '');
  if (new RegExp(`(?<![0-9])${value}(?![0-9])`).test(plain)) return true;
  return units.some(([unit, size]) => {
    const n = value / size;
    return Number.isInteger(n) && new RegExp(`(?<![0-9.])${n}\\s*${unit}\\b`).test(row);
  });
}

describe('the render sidecars read their caps once, and the docs state what they read (Q-611)', () => {
  for (const { name, units } of RENDER_CAP_ROWS) {
    it(`${name}: both sidecars read the same default, and 05a states it`, () => {
      const [a, b] = RENDER_SIDECARS.map(f => sidecarDefault(read(f), name));
      assert.ok(a !== null, `${RENDER_SIDECARS[0]} does not read ${name} with a default this can evaluate`);
      assert.ok(b !== null, `${RENDER_SIDECARS[1]} does not read ${name} with a default this can evaluate`);
      assert.equal(a, b, `the twins disagree on ${name}: doc-render ${a}, doc-office ${b}`);
      const row = docRow(read(RENDER_DOC), name);
      assert.ok(row, `${RENDER_DOC} has no table row for \`${name}\``);
      assert.ok(rowStates(row, a, units),
        `${name} defaults to ${a} in both sidecars, but its row in ${RENDER_DOC} does not state that value:\n  ${row}`);
    });
  }

  it('the office section says it honours the new caps too, not only the first two', () => {
    const doc = read(RENDER_DOC);
    const at = doc.indexOf('It honours `RENDER_MAX_BYTES`');
    assert.ok(at > 0, 'the office-sidecar sentence naming the caps it honours is gone');
    // The paragraph the sentence is in: its lines up to the first empty one, found by line so CRLF cannot move the end.
    const lines = doc.slice(at).split(/\r?\n/);
    const empty = lines.findIndex(l => l.trim() === '');
    const sentence = lines.slice(0, empty < 0 ? lines.length : empty).join('\n');
    for (const name of ['RENDER_MAX_PIXELS', 'RENDER_MAX_RESPONSE_BYTES']) {
      assert.ok(sentence.includes(name), `the doc-office section honours ${name} exactly as doc-render does, and says so`);
    }
  });

  it('the cell reader holds: it evaluates a product, a string default and a helper call, and refuses what it cannot', () => {
    assert.equal(sidecarDefault('MAX_BYTES = int(os.environ.get("RENDER_MAX_BYTES", str(100 * 1024 * 1024)))  # 100 MiB', 'RENDER_MAX_BYTES'), 104857600);
    assert.equal(sidecarDefault('P = _positive_int_env("RENDER_MAX_PIXELS", "40_000_000")', 'RENDER_MAX_PIXELS'), 40000000);
    assert.equal(sidecarDefault('P = int(os.environ.get("RENDER_MAX_PIXELS", compute()))', 'RENDER_MAX_PIXELS'), null);
    assert.equal(sidecarDefault('x = 1', 'RENDER_MAX_PIXELS'), null);
    assert.equal(rowStates('| `RENDER_MAX_PIXELS` | `40000000` (40 MP) | cap |', 40000000, [['MP', 1e6]]), true);
    assert.equal(rowStates('| `RENDER_MAX_PIXELS` | 40 MP | cap |', 40000000, [['MP', 1e6]]), true);
    assert.equal(rowStates('| `RENDER_MAX_PIXELS` | `20000000` | cap |', 40000000, [['MP', 1e6]]), false);
    assert.equal(rowStates('| `RENDER_MAX_PIXELS` | 140 MP | cap |', 40000000, [['MP', 1e6]]), false);
  });
});

describe('the defaults a new space is seeded with are documented as such', () => {
  // The seeding moved to `spaces/space-create.ts` with the rest of the create chain, so both surfaces seed the same
  // posture rather than the route seeding it and a tool not. The pairing is unchanged; only where the code lives is.
  const spacesSrc = read('server/src/spaces/space-create.ts');
  const guide = read('docs/integration-guide.md');

  for (const row of SEEDED_SPACE_DEFAULTS) {
    it(row.what, () => {
      assert.match(spacesSrc, row.code,
        'the seeded default changed in api/spaces.ts — update the doc and this pairing together');
      assert.match(guide, row.doc,
        'the integration guide no longer states this seeded default. A space-creation default that ' +
        'contradicts the docs is how strictLinkage came to be documented as `false` while both an ' +
        'absent value and a new space resolved to `true`.');
    });
  }
});
