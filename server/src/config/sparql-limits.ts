/**
 * The bounds of a SPARQL query (bundle-271, Q-756, r2 R3.3, R3.4): `sparql.timeoutMs`, `sparql.maxRecordsRead` and `sparql.maxResults`, each a
 * whole number inside its bounds, validated when the config is loaded or reloaded and read live by the quad source and the endpoint.
 *
 * ## What it prevents
 *
 * A bound read as `NaN`, a string or a fraction compares false against every count, so the query it bounds is unbounded; zero refuses every
 * query; a timeout past five minutes holds a slot longer than any reader waits. A value outside its bounds refuses the load, naming the key.
 *
 * ## The default of `maxRecordsRead`: measured, not chosen (r2 R6)
 *
 * The rule: two concurrent queries at the cap stay under 512 MB of heap beyond the server's own. Measured in the runner container (node 24,
 * an own MongoDB, bundle-271 S1, 2026-11-25): two concurrent `SELECT ?s ?n WHERE { ?s rdfs:label ?n } ORDER BY ?n`, each reading 200 000
 * entities (the cap) and sorting every row before its first 10 001 rows were taken, in 23-29 s.
 *
 * - Unbounded heap: base 166 MB, sampled peak 726 MB (561 MB extra). That peak is garbage V8 had not yet collected: at 150 000 records the
 *   peak was the same (556 MB extra), so it measures the collector's slack, not what the queries hold.
 * - Heap held to base + 512 MB (`--max-old-space-size=678`): both queries finished, peak 517 MB (352 MB extra), rss 298 MB extra.
 *
 * The rule holds at 200 000, so the design's figure stands.
 *
 * A leaf module: the loader imports it.
 */

/** The SPARQL bounds of the config. */
export interface SparqlLimitsConfig {
  /** The SPARQL bounds; each absent key reads as its default. */
  sparql?: {
    /** The longest a query may run, in milliseconds; past it the query answers 503 `sparql_timeout`. Default 30 000. */
    timeoutMs?: number;
    /** The most records one query may read, every match together; the next read ends it with 413 `sparql_too_much_read`. */
    maxRecordsRead?: number;
    /** The most rows (or graph statements) one answer may hold; more is 413 `sparql_too_many_results`, never a cut-off answer. Default 10 000. */
    maxResults?: number;
    /** The most bytes of values (every term of every row or statement) one answer may hold; more is 413 `sparql_answer_too_large`. Default 64 MiB. */
    maxResultBytes?: number;
    /** The most records one SPARQL Update may change (insert, converge or delete); more is 413 `sparql_too_many_changes`. Default 1 000. */
    maxRecordsChanged?: number;
    /**
     * The most statement rows one query may read from the triple indexes of its members, every match together; the next row ends it with
     * 413 `sparql_too_much_read`. Default {@link INDEX_ROWS_PER_RECORD} times the `maxRecordsRead` in effect (a record states about that many).
     */
    maxIndexRowsRead?: number;
    /** The most bytes of memory one space's in-memory copy of its triple index may hold (Q-961). Default 768 MiB. */
    memoryPerSpaceBytes?: number;
    /** The most bytes of memory the in-memory copies of every space may hold together (Q-961). Default 1 GiB. */
    memoryTotalBytes?: number;
    /**
     * The most bytes of memory the star path may spend on held source-address holders, over all spaces together (Q-961 S9a,
     * `rdf/star/verdict-mirror.ts`): the records that hold each address a query named, kept while the store takes no write to the space. Past
     * it the least recently used are dropped and the next ask reads the store again, so only speed is lost. A change takes effect on reload.
     * Default 256 MiB (a quarter of the default total snapshot memory: held holders are small next to a snapshot).
     */
    heldHoldersBytes?: number;
    /** Which engine answers a query the in-memory copy can answer (Q-961 S2): {@link SPARQL_STAR_PATHS}. Default `off`. */
    starPath?: SparqlStarPath;
  };
}

/**
 * The modes of `sparql.starPath` (Q-961 S2, `rdf/star/engine.ts`): `off` never asks the in-memory copy; `shadow` answers from the existing
 * engine and asks the copy too, counting a difference; `on` answers from the copy when it can, else from the existing engine.
 */
export const SPARQL_STAR_PATHS = Object.freeze(['off', 'shadow', 'on'] as const);
export type SparqlStarPath = (typeof SPARQL_STAR_PATHS)[number];
export const SPARQL_STAR_PATH_DEFAULT: SparqlStarPath = 'off';
/** The block's one key that is no bound. */
const STAR_PATH_KEY = 'starPath';

/** `sparql.starPath` in effect, read live: the config's, else {@link SPARQL_STAR_PATH_DEFAULT}. */
export function sparqlStarPath(cfg: SparqlLimitsConfig): SparqlStarPath {
  return cfg.sparql?.starPath ?? SPARQL_STAR_PATH_DEFAULT;
}

/** How many index rows a query may read per record it may read: the default of `maxIndexRowsRead` (bundle-273, Q-764 S3). */
export const INDEX_ROWS_PER_RECORD = 20;

/** The limits in effect, every key set. */
export interface SparqlLimits {
  timeoutMs: number; maxRecordsRead: number; maxResults: number; maxResultBytes: number; maxRecordsChanged: number; maxIndexRowsRead: number;
  memoryPerSpaceBytes: number; memoryTotalBytes: number; heldHoldersBytes: number;
}

/** The defaults; `maxRecordsRead` is the measured one (the module's docblock gives the measurement). */
const RECORDS_READ_DEFAULT = 200_000;
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
/**
 * The default memory of one space's in-memory index copy: three quarters of the default total. A quarter refused the BSBM 4 641 copy
 * (Q-961 S6: its estimate with the dictionary was 556 MB), and the refusal held until the index next changed.
 */
const MEMORY_PER_SPACE_DEFAULT = (GIB / 4) * 3;
/**
 * The default memory of the held source-address holders: a quarter of the default total snapshot memory. An entry weighs a few hundred
 * bytes to a few kilobytes (`verdict-mirror.ts`), so 256 MiB holds hundreds of thousands of addresses, while the snapshots it sits beside
 * weigh hundreds of megabytes each.
 */
const HELD_HOLDERS_DEFAULT = GIB / 4;
export const SPARQL_LIMIT_DEFAULTS: Readonly<SparqlLimits> = Object.freeze({ timeoutMs: 30_000, maxRecordsRead: RECORDS_READ_DEFAULT, maxResults: 10_000, maxResultBytes: 64 * MIB, maxRecordsChanged: 1_000, maxIndexRowsRead: INDEX_ROWS_PER_RECORD * RECORDS_READ_DEFAULT,
  memoryPerSpaceBytes: MEMORY_PER_SPACE_DEFAULT, memoryTotalBytes: GIB, heldHoldersBytes: HELD_HOLDERS_DEFAULT });

/** The bounds each key is held to, inclusive. */
const TIMEOUT_MS_MIN = 1_000;
const TIMEOUT_MS_MAX = 300_000;
const RECORDS_READ_MIN = 1_000;
const RECORDS_READ_MAX = 10_000_000;
const RESULTS_MAX = 1_000_000;
const RESULT_BYTES_MIN = MIB;
const RESULT_BYTES_MAX = GIB;
/** The memory bounds: at least 1 MiB, at most 64 GiB (a whole number of bytes either way). */
const MEMORY_BYTES_MIN = MIB;
const MEMORY_BYTES_MAX = 64 * GIB;
/**
 * The most records one SPARQL Update may be allowed to change: a write group's own ceiling (`GROUP_MAX_RECORDS`, `brain/write-plan/write-group.ts`),
 * written out so this module stays a leaf; `a-sparql-update-lands-whole-or-is-refused-by-its-code-db` holds the two equal.
 */
const RECORDS_CHANGED_MAX = 5_000;
export const SPARQL_LIMIT_BOUNDS: Readonly<Record<keyof SparqlLimits, { min: number; max: number }>> = Object.freeze({
  timeoutMs: { min: TIMEOUT_MS_MIN, max: TIMEOUT_MS_MAX },
  maxRecordsRead: { min: RECORDS_READ_MIN, max: RECORDS_READ_MAX },
  maxResults: { min: 1, max: RESULTS_MAX },
  maxResultBytes: { min: RESULT_BYTES_MIN, max: RESULT_BYTES_MAX },
  maxRecordsChanged: { min: 1, max: RECORDS_CHANGED_MAX },
  maxIndexRowsRead: { min: RECORDS_READ_MIN, max: INDEX_ROWS_PER_RECORD * RECORDS_READ_MAX },
  memoryPerSpaceBytes: { min: MEMORY_BYTES_MIN, max: MEMORY_BYTES_MAX },
  memoryTotalBytes: { min: MEMORY_BYTES_MIN, max: MEMORY_BYTES_MAX },
  heldHoldersBytes: { min: MEMORY_BYTES_MIN, max: MEMORY_BYTES_MAX },
});

const KEYS = Object.keys(SPARQL_LIMIT_BOUNDS) as (keyof SparqlLimits)[];

/** Refuse a config whose `sparql` block is not an object, or holds a key that is not a whole number inside its bounds, naming the key. */
export function validateSparqlLimits(cfg: SparqlLimitsConfig): void {
  const block: unknown = cfg.sparql;
  if (block === undefined) return;
  if (block === null || typeof block !== 'object' || Array.isArray(block)) {
    throw new Error(`config.json: sparql must be an object of SPARQL bounds (got ${JSON.stringify(block)})`);
  }
  const values = block as Record<string, unknown>;
  // A key the block does not know (a typo, a bound of another version) would read as no limit set: it is refused, named.
  for (const key of Object.keys(values)) {
    if (!(KEYS as string[]).includes(key) && key !== STAR_PATH_KEY) {
      throw new Error(`config.json: sparql has an unknown key ${JSON.stringify(key.slice(0, 64))}; its keys are ${[...KEYS, STAR_PATH_KEY].join(', ')}`);
    }
  }
  if (Object.hasOwn(values, STAR_PATH_KEY) && !(SPARQL_STAR_PATHS as readonly unknown[]).includes(values[STAR_PATH_KEY])) {
    throw new Error(`config.json: sparql.${STAR_PATH_KEY} must be one of ${SPARQL_STAR_PATHS.join(', ')} (got ${JSON.stringify(values[STAR_PATH_KEY])?.slice(0, 64)})`);
  }
  for (const key of KEYS) {
    if (!Object.hasOwn(values, key)) continue;
    const v = values[key];
    const { min, max } = SPARQL_LIMIT_BOUNDS[key];
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) {
      throw new Error(`config.json: sparql.${key} must be a whole number from ${min} to ${max} (got ${JSON.stringify(v)})`);
    }
  }
}

/** The SPARQL limits in effect, read live: each key the config sets, else its default. */
export function sparqlLimits(cfg: SparqlLimitsConfig): SparqlLimits {
  const s = cfg.sparql ?? {};
  const maxRecordsRead = s.maxRecordsRead ?? SPARQL_LIMIT_DEFAULTS.maxRecordsRead;
  return {
    timeoutMs: s.timeoutMs ?? SPARQL_LIMIT_DEFAULTS.timeoutMs,
    maxRecordsRead,
    maxIndexRowsRead: s.maxIndexRowsRead ?? INDEX_ROWS_PER_RECORD * maxRecordsRead,
    maxResults: s.maxResults ?? SPARQL_LIMIT_DEFAULTS.maxResults,
    maxResultBytes: s.maxResultBytes ?? SPARQL_LIMIT_DEFAULTS.maxResultBytes,
    maxRecordsChanged: s.maxRecordsChanged ?? SPARQL_LIMIT_DEFAULTS.maxRecordsChanged,
    memoryPerSpaceBytes: s.memoryPerSpaceBytes ?? SPARQL_LIMIT_DEFAULTS.memoryPerSpaceBytes,
    memoryTotalBytes: s.memoryTotalBytes ?? SPARQL_LIMIT_DEFAULTS.memoryTotalBytes,
    heldHoldersBytes: s.heldHoldersBytes ?? SPARQL_LIMIT_DEFAULTS.heldHoldersBytes,
  };
}
