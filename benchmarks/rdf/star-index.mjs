/**
 * An N-Triples file written into a space's triple index for the in-process measurement (Q-961), and what the SPARQL door reads of it.
 *
 * ## The question it answers
 *
 * "Write this file into this space as its index, so that the SPARQL door answers every query over it as the engine's own Comunica over an
 * in-memory store of the same statements does." The measurement (`star-measure.mjs`) takes that Comunica as its reference and judges the
 * door against it.
 *
 * ## What it writes
 *
 * The dictionary (`<space>_rdf_terms`), the statements (`<space>_rdf_quads`, every one in the knowledge layer) and the state row of an index a
 * rebuild left: built (`buildId`), `ready`, of the space's form, at the commit time it was written (`appliedTs`). The records stay empty, so the door reads this index or nothing. It also
 * names every class and property of the file in the space's schema (`nameVocabulary`), by the address the file uses.
 *
 * ## What it prevents
 *
 * - **An index the door reads and cannot plan.** The door plans a join from `countQuads` of the quad source (`quad-source.ts`), which asks the
 *   member's form which stored statements a pattern can have (`quad-candidates.ts`): a predicate or a class the space's schema does not name
 *   has no statements, so its pattern counts 0 and the engine skips it, which empties every join over it while each pattern alone still
 *   answers (LUBM at one university, 2026-11-27: every two-pattern join with no rows). A rebuilt index holds only statements the member's own
 *   records state, so its form always names them (the completeness test `a-quad-pattern-answers-the-export-db` holds the planner to the
 *   export); a file's statements state them without a record, so the loader writes the names the records would have carried. No server
 *   write path can leave an index without them: the index is derived from the records by the same form.
 * - **A vocabulary no space may hold.** The names are checked by the server's own clash rule (`termClashes`) before the state row is written.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';

const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
/** The rows of each collection flushed to the store at once. */
const FLUSH_ROWS = 20_000;
/** The properties one carrier type of `nameVocabulary` holds. */
const PROPERTIES_PER_TYPE = 25;

const keyOf = (t) => {
  if (t.termType === 'NamedNode') return `I${t.value}`;
  if (t.termType === 'Literal') {
    const dt = t.datatype.value === XSD_STRING || t.datatype.value === LANG_STRING ? '' : t.datatype.value;
    return `L${JSON.stringify([t.value, dt, t.language ?? ''])}`;
  }
  return null;
};

/** A module of the built server, imported when asked: the harness has set the configuration path by then, never before. */
const server = (path) => import(new URL(`../../server/dist/${path}`, import.meta.url).href);

/**
 * Name `classes` (each the address of an `rdf:type` object) and `predicates` in `space`'s schema, as entity types and properties with that
 * explicit address, in the live configuration the door reads. A predicate the record mapper writes on its own account (`rdfs:label`, ...) is
 * named by the mapper already and left out. Throws when the server's clash rule refuses the names.
 */
async function nameVocabulary(space, classes, predicates) {
  const { getConfig } = await server('config/loader.js');
  const { getSpaceMeta } = await server('spaces/schema-validation.js');
  const { termClashes } = await server('rdf/term-iri.js');
  const { RDF_RESERVED_PREDICATES } = await server('rdf/ythril-vocabulary.js');
  const { RDF_MAPPER_CLASS_KINDS } = await server('rdf/record-triples.js');
  const entry = getConfig().spaces.find(s => s.id === space);
  if (entry === undefined) throw new Error(`the space '${space}' is not open: its schema cannot name the file's vocabulary`);
  const reserved = new Set(RDF_RESERVED_PREDICATES);
  const own = [...predicates].filter(p => !reserved.has(p));
  const entities = {};
  [...classes].filter(c => !Object.hasOwn(RDF_MAPPER_CLASS_KINDS, c)).forEach((iri, i) => { entities[`class${i}`] = { iri }; });
  for (let at = 0; at < own.length; at += PROPERTIES_PER_TYPE) {
    const propertySchemas = Object.fromEntries(own.slice(at, at + PROPERTIES_PER_TYPE).map((iri, i) => [`property${at + i}`, { iri }]));
    entities[`properties${at / PROPERTIES_PER_TYPE}`] = { propertySchemas };
  }
  entry.meta = { ...entry.meta, typeSchemas: { ...entry.meta.typeSchemas, entity: { ...entry.meta.typeSchemas?.entity, ...entities } } };
  const clashes = termClashes(getSpaceMeta(space));
  if (clashes.length > 0) throw new Error(`the vocabulary of the file clashes in space '${space}': ${clashes.map(c => c.message).join('; ')}`);
}

/**
 * `file` written into `space`'s triple index through `d`'s collections (the doors of `_sparql-doors.mjs`, the space already open); the
 * statements themselves are kept when `keep` (the corpus reads them). Answers `{ load: { quads, terms, skipped, writeMs }, statements, store }`,
 * `store` the n3 store of the same statements (the reference reads it).
 */
export async function loadStarIndex(d, space, file, keep = false) {
  const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
  const { StreamParser, Store } = requireServer('n3');
  const { Binary } = requireServer('mongodb');
  const { storedKeyOf } = await server('rdf/triple-index/terms.js');
  const { packStatement, formKeyOf } = await server('rdf/triple-index/store.js');
  const { formMetaOf } = await server('rdf/triple-index/follow.js');
  const ids = new Map();
  let termRows = [];
  let quadRows = [];
  let skipped = 0;
  let quads = 0;
  const kept = [];
  const classes = new Set();
  const predicates = new Set();
  const store = new Store();
  const terms = d.col(`${space}_rdf_terms`);
  const rdfQuads = d.col(`${space}_rdf_quads`);
  const flush = async (force) => {
    if (termRows.length >= FLUSH_ROWS || (force && termRows.length > 0)) { await terms.insertMany(termRows, { ordered: false }); termRows = []; }
    if (quadRows.length >= FLUSH_ROWS || (force && quadRows.length > 0)) {
      try { await rdfQuads.insertMany(quadRows, { ordered: false }); } catch (err) { if (!/E11000/.test(String(err))) throw err; }
      quadRows = [];
    }
  };
  const idOf = (t) => {
    const key = keyOf(t);
    if (key === null) return null;
    let id = ids.get(key);
    if (id === undefined) {
      id = ids.size;
      ids.set(key, id);
      const stored = storedKeyOf(key);
      termRows.push(stored === key ? { _id: id, k: key } : { _id: id, k: stored, v: key });
    }
    return id;
  };
  const t0 = Date.now();
  const parser = new StreamParser({ format: 'N-Triples' });
  fs.createReadStream(file).pipe(parser);
  for await (const q of parser) {
    const s = idOf(q.subject); const p = idOf(q.predicate); const o = idOf(q.object);
    if (s === null || p === null || o === null) { skipped++; continue; }
    if (keep) kept.push(q);
    predicates.add(q.predicate.value);
    if (q.predicate.value === RDF_TYPE && q.object.termType === 'NamedNode') classes.add(q.object.value);
    store.addQuad(q);
    quadRows.push({ _id: new Binary(packStatement(s, p, o)), s, p, o, nK: 1, nF: 0 });
    quads++;
    if (quadRows.length >= FLUSH_ROWS) { parser.pause(); await flush(false); parser.resume(); }
  }
  await flush(true);
  await terms.insertOne({ _id: -1, top: ids.size - 1 });
  await nameVocabulary(space, classes, predicates);
  // The state a rebuild leaves: built (`buildId`), ready, and of the space's form now (the schema named above is part of it), so the SPARQL
  // door reads this index (the S4 measurement read only the snapshot and left the form key empty, which the door reads as another form and
  // answers from the records). The form is the member's meta as the door, the follower and a rebuild read it (`formMetaOf`), never the
  // effective meta (`getSpaceMeta`), which holds an RDF space's fixed definitions too (Q-769) and so keys another form.
  const form = formMetaOf(space);
  if (form === null) throw new Error(`the space '${space}' has no RDF form: its index cannot be written as one the door reads`);
  // The applied time a rebuild writes (S15): the barrier passes an index only when its state names the commit time it holds the records of
  // (`read.ts` `verdictNow`), and the follower marks an index with none stale (`follow.ts`). The records of this space stay empty, so the
  // index holds them all as of now; a record written later is a commit after this time, which the follower applies.
  const { clusterTimeNow } = await server('rdf/triple-index/commit-stream.js');
  const { timestampOf } = await server('rdf/triple-index/cluster-time.js');
  const appliedTs = timestampOf(await clusterTimeNow());
  await d.col(`${space}_rdf_state`).updateOne({ _id: 'state' },
    { $set: { status: 'ready', buildId: `q961-lubm-${space}`, appliedPos: 0, appliedTs, formKey: formKeyOf(form), seq: 1 } }, { upsert: true });
  return { load: { quads, terms: ids.size, skipped, writeMs: Date.now() - t0 }, statements: kept, store };
}
