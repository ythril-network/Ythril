/**
 * The file and the space the source-address tests share (Q-967): a BSBM-like graph of products, features and offers under foreign addresses,
 * imported into a space whose schema declares the classes and the edge labels the file uses (the predicates and classes are the space's own
 * vocabulary terms, as `_rdf-import-doors.mjs` `goodTurtle` writes them), and the reads every test asks of the result.
 *
 * ## The contract it encodes, written before the change (design `E:/TMP/Ythril/scratch/q967/design.md` §3)
 *
 * - An imported record keeps the address its subject had in the file in `sourceAddresses` (an array of absolute IRIs, at most 8).
 * - The record form states each one as `<record> owl:sameAs <address>`.
 * - A blank subject has no address and keeps none; a subject under one of this instance's space bases is never kept.
 */
import { rdfMeta, baseOf } from './_rdf-import-doors.mjs';

export const OWL_SAME_AS = 'http://www.w3.org/2002/07/owl#sameAs';
export const BSBM = 'http://bsbm.example.org/instances/';
export const P1 = `${BSBM}Product1`;
export const P2 = `${BSBM}Product2`;
export const F1 = `${BSBM}Feature1`;
export const O1 = `${BSBM}Offer1`;

const RDFS_LABEL = '<http://www.w3.org/2000/01/rdf-schema#label>';
const DECIMAL = '<http://www.w3.org/2001/XMLSchema#decimal>';

/** A warn space whose schema declares the file's classes (product, feature, offer) and edge labels (hasFeature, offers). */
export const shopMeta = (id, extra = {}) => rdfMeta(id, {
  validationMode: 'warn',
  typeSchemas: {
    entity: { product: { propertySchemas: { price: { type: 'number' } } }, feature: {}, offer: {} },
    edge: { hasFeature: {}, offers: {} },
  },
  ...extra,
});

/**
 * The products, the feature and the offer, under foreign addresses; `blank` adds a feature stated by a blank node; `own` adds a product under
 * the space's own base that names no stored record. `skip` leaves subjects out (an end then named only as an object).
 */
export function shopTurtle(space, { blank = false, own = false, skip = [] } = {}) {
  const v = `${baseOf(space)}vocab/`;
  const lines = [
    [P1, `<${P1}> a <${v}entity/product> ; ${RDFS_LABEL} "Alpha" ; <${v}entity/product#price> "10"^^${DECIMAL} .`],
    [P2, `<${P2}> a <${v}entity/product> ; ${RDFS_LABEL} "Beta" ; <${v}entity/product#price> "20"^^${DECIMAL} .`],
    [F1, `<${F1}> a <${v}entity/feature> ; ${RDFS_LABEL} "Shiny" .`],
    [O1, `<${O1}> a <${v}entity/offer> ; ${RDFS_LABEL} "Offer one" .`],
    [P1, `<${P1}> <${v}edge/hasFeature> <${F1}> .`],
    [P2, `<${P2}> <${v}edge/hasFeature> <${F1}> .`],
    [O1, `<${O1}> <${v}edge/offers> <${P1}> .`],
  ].filter(([s]) => !skip.includes(s)).map(([, l]) => l);
  if (blank) lines.push(`_:b1 a <${v}entity/feature> ; ${RDFS_LABEL} "Blank feature" .`);
  if (own) lines.push(`<${baseOf(space)}entity/not-stored-yet> a <${v}entity/product> ; ${RDFS_LABEL} "Own" .`);
  return `${lines.join('\n')}\n`;
}

/** The stored entity whose name is `name`, or undefined. */
export async function entityNamed(d, space, name) {
  return d.col(d.spaceCollection(space, 'entities')).findOne({ name });
}

/** The address of a record of `space` as the export writes it. */
export const recordAddress = (space, kind, id) => `${baseOf(space)}${kind}/${id}`;

/** A SPARQL SELECT over REST GET, answered as `{ status, body, text }`. */
export async function select(d, key, space, query) {
  const r = await fetch(`${d.server.url}/api/brain/spaces/${encodeURIComponent(space)}/sparql?query=${encodeURIComponent(query)}`, {
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/sparql-results+json' }, signal: AbortSignal.timeout(60_000),
  });
  const text = await r.text();
  let body = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, body, text };
}

/** The values of `variable` in a SELECT answer, sorted. */
export const valuesOf = (answer, variable) => (answer.body?.results?.bindings ?? []).map(b => b[variable]?.value).filter(v => v !== undefined).sort();

/** An Update over REST, answered as `{ status, body, text }`. */
export async function update(d, key, space, text) {
  const r = await fetch(`${d.server.url}/api/brain/spaces/${encodeURIComponent(space)}/sparql/update`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/sparql-update' }, body: text, signal: AbortSignal.timeout(60_000),
  });
  const raw = await r.text();
  let body = null; try { body = JSON.parse(raw); } catch { /* not JSON */ }
  return { status: r.status, body, text: raw };
}

/** Hold `space` to its records (its triple index stale), so a query reads the records path. */
export async function holdToRecords(d, space) {
  await d.col(d.spaceCollection(space, 'rdfState')).updateOne({ _id: 'state' }, { $set: { status: 'stale' }, $setOnInsert: { appliedPos: 0, formKey: '' } }, { upsert: true });
}

/** Build `space`'s triple index, so a query reads the index path. */
export async function buildIndex(space) {
  const { rebuildTripleIndex } = await import('../../server/dist/rdf/triple-index/rebuild.js');
  const built = await rebuildTripleIndex(space);
  if (built.outcome !== 'built') throw new Error(`the triple index of ${space} was not built: ${built.outcome}`);
}

export { rdfMeta, baseOf };
