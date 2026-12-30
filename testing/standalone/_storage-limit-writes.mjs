/**
 * The requests that make a space bigger, one row for each door that takes one: how it is sent over REST and MCP, and what it would store (Q-982).
 *
 * ## Why a module
 *
 * Two tests read this table. `every-write-that-makes-a-space-bigger-asks-for-room.test.js` needs no database and asks whether every record route has a
 * row or a reason; `a-write-past-a-storage-limit-answers-507-on-every-door-db.test.js` sends each row to a full space and to one with room. So a
 * route mounted next month is found by the local preflight and then asked by the database run, from one list.
 *
 * ## What it prevents
 *
 * - **A refusal that is no refusal.** Each row is also sent to a space with room, where it has to succeed: a body the door never takes would
 *   otherwise look refused for the limit.
 * - **"Nothing stored" read from an answer.** Each row names the record it would leave, by a text of its own (`mark`), and the test looks for it.
 * - **Two doors that share a record.** An update aims at a record of its own for each door, so the second is no repeat of the first.
 *
 * Imports nothing that opens a database: a module that did would make its pure caller a database file (`splitStandalone`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { subjects } from './_act-held-409-requests.mjs';

export const DOORS = ['rest', 'mcp'];

/** The records the updates aim at, one for each door. The test seeds them, and stores `held-<door>.txt` through the upload door. */
const id = (n) => `aaaaaaaa-0000-4000-8000-0000000000${n}`;
export const HELD = {
  fact: { rest: id('f1'), mcp: id('f2') },
  entity: { rest: id('e1'), mcp: id('e2') },
  edge: { rest: id('a1'), mcp: id('a2') },
  chrono: { rest: id('c1'), mcp: id('c2') },
  file: { rest: 'held-rest.txt', mcp: 'held-mcp.txt' },
};

const SCHEMA_DIR = path.join('server', 'src', 'extractor', 'conversation', 'schemas');

/** The types a conversation is written with, as the server ships them: an ingest is refused into a space without them. */
export function conversationTypes() {
  const typeSchemas = {};
  const files = fs.readdirSync(SCHEMA_DIR).filter(n => n.endsWith('.json')).sort();
  if (files.length < 10) throw new Error(`only ${files.length} conversation types in ${SCHEMA_DIR}: re-anchor`);
  for (const f of files) {
    const e = JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8'));
    (typeSchemas[e.knowledgeType] ??= {})[e.typeName] = e.schema;
  }
  return typeSchemas;
}

/** An extraction already made, so its ingest asks no model: one claim that says `mark`. */
const extractionOf = (mark) => ({
  conversationId: mark,
  sessions: [{ date: '2026-05-10', turns: ['s1:1'] }],
  entities: [{ key: 'ada', type: 'person', name: `Ada of ${mark}`, description: 'Ada adopted a cat.', sourceTurns: ['s1:1'] }],
  edges: [], chrono: [],
  claims: [{ key: 'c1', text: mark, speaker: 'Ada', statedOn: '2026-05-10', entities: ['ada'], sourceTurns: ['s1:1'] }],
  producedBy: { extractor: 'ythril-conversation', unattended: true, backends: ['jev'] },
});

const RDFS_LABEL = '<http://www.w3.org/2000/01/rdf-schema#label>';
const personInTurtle = (mark, { vocab }) => `<http://people.example/${mark}> a <${vocab}entity/person> ; ${RDFS_LABEL} "${mark}" .\n`;
/** A property of its own for each request: a second value for one that holds a single value is refused for that, and not for want of room. */
const noteOf = (mark) => `note_${mark.replaceAll('-', '_')}`;
const noteUpdate = (mark, { base, vocab }, door) => `INSERT DATA { <${base}entity/${HELD.entity[door]}> <${vocab}entity/person#${noteOf(mark)}> "${mark}" }`;

const BRAIN = '/api/brain/spaces/:spaceId';
const record = (collection, match) => ({ collection, match });

/**
 * @typedef {object} LimitWrite
 * @property {string} name  what it is, in the words of the case's title
 * @property {string} route  `<METHOD> <path>` as mounted
 * @property {(mark: string, at: object) => { params?: object, query?: object, body?: object, raw?: string, contentType?: string, headers?: object }} rest
 *   `at` is `{ base, vocab, meta }`: the space's RDF addresses and its stored meta
 * @property {string} [tool]  the MCP tool that does the same; absent where there is none
 * @property {(mark: string, at: object) => object} [args]  its arguments but `space`
 * @property {(mark: string, door: string) => ({ collection: string, match: object } | { type: string } | { space: string })} stores  what is there after
 *   it was accepted and must not be there after it was refused: a record, an entity type of the space, or a space
 * @property {true} [makesTheSpace]  the space comes into being with it: only the instance's limit can refuse it, and no argument names the space
 */

/** @type {LimitWrite[]} */
export const WRITES = [
  { name: 'a new fact', route: `POST ${BRAIN}/facts`, tool: 'save_fact',
    rest: (mark) => ({ body: { fact: mark, tags: [], checkDuplicates: false } }),
    args: (mark) => ({ fact: mark, checkDuplicates: false }),
    stores: (mark) => record('facts', { fact: mark }) },
  { name: 'a longer text of a fact', route: `PATCH ${BRAIN}/facts/:id`, tool: 'update_fact',
    rest: (mark) => ({ params: { id: HELD.fact.rest }, body: { fact: `${mark} ${'longer '.repeat(20)}` } }),
    args: (mark) => ({ id: HELD.fact.mcp, fact: `${mark} ${'longer '.repeat(20)}` }),
    stores: (mark) => record('facts', { fact: { $regex: `^${mark} ` } }) },
  { name: 'a new entity', route: `POST ${BRAIN}/entities`, tool: 'save_entity',
    rest: (mark) => ({ body: { name: mark, type: 'person' } }),
    args: (mark) => ({ name: mark, type: 'person' }),
    stores: (mark) => record('entities', { name: mark }) },
  { name: 'a description for an entity', route: `PATCH ${BRAIN}/entities/:id`, tool: 'update_entity',
    rest: (mark) => ({ params: { id: HELD.entity.rest }, body: { description: mark } }),
    args: (mark) => ({ id: HELD.entity.mcp, description: mark }),
    stores: (mark) => record('entities', { description: mark }) },
  { name: 'a new edge', route: `POST ${BRAIN}/edges`, tool: 'save_edge',
    rest: (mark) => ({ body: { from: HELD.entity.rest, to: HELD.entity.mcp, label: mark } }),
    args: (mark) => ({ from: HELD.entity.rest, to: HELD.entity.mcp, label: mark }),
    stores: (mark) => record('edges', { label: mark }) },
  { name: 'a description for an edge', route: `PATCH ${BRAIN}/edges/:id`, tool: 'update_edge',
    rest: (mark) => ({ params: { id: HELD.edge.rest }, body: { description: mark } }),
    args: (mark) => ({ id: HELD.edge.mcp, description: mark }),
    stores: (mark) => record('edges', { description: mark }) },
  { name: 'a new chrono entry', route: `POST ${BRAIN}/chrono`, tool: 'save_chrono',
    rest: (mark) => ({ body: { title: mark, type: 'event', startsAt: '2026-10-21T00:00:00.000Z' } }),
    args: (mark) => ({ title: mark, type: 'event', startsAt: '2026-10-21T00:00:00.000Z', checkDuplicates: false }),
    stores: (mark) => record('chrono', { title: mark }) },
  { name: 'a description for a chrono entry', route: `PATCH ${BRAIN}/chrono/:id`, tool: 'update_chrono',
    rest: (mark) => ({ params: { id: HELD.chrono.rest }, body: { description: mark } }),
    args: (mark) => ({ id: HELD.chrono.mcp, description: mark }),
    stores: (mark) => record('chrono', { description: mark }) },
  { name: 'a new link', route: `POST ${BRAIN}/links`, tool: 'save_link',
    rest: () => ({ body: { from: HELD.fact.rest, fromKind: 'fact', to: HELD.entity.rest, toKind: 'entity' } }),
    args: () => ({ from: HELD.fact.mcp, fromKind: 'fact', to: HELD.entity.mcp, toKind: 'entity' }),
    stores: (_, door) => record('links', { from: HELD.fact[door], to: HELD.entity[door] }) },
  { name: 'a description for a file', route: `PATCH ${BRAIN}/files`, tool: 'update_file_meta',
    rest: (mark) => ({ query: { path: HELD.file.rest }, body: { description: mark } }),
    args: (mark) => ({ path: HELD.file.mcp, description: mark }),
    stores: (mark) => record('files', { description: mark }) },
  { name: 'a batch', route: `POST ${BRAIN}/bulk`, tool: 'save_bulk',
    rest: (mark) => ({ body: { facts: [{ fact: mark }] } }),
    args: (mark) => ({ facts: [{ fact: mark }] }),
    stores: (mark) => record('facts', { fact: mark }) },
  { name: 'an RDF import', route: `POST ${BRAIN}/import/rdf`, tool: 'import_rdf',
    rest: (mark, at) => ({ raw: personInTurtle(mark, at), contentType: 'text/turtle' }),
    args: (mark, at) => ({ document: personInTurtle(mark, at), format: 'turtle' }),
    stores: (mark) => record('entities', { name: mark }) },
  { name: 'a SPARQL Update', route: `POST ${BRAIN}/sparql/update`, tool: 'sparql_update',
    rest: (mark, at) => ({ raw: noteUpdate(mark, at, 'rest'), contentType: 'application/sparql-update' }),
    args: (mark, at) => ({ update: noteUpdate(mark, at, 'mcp') }),
    stores: (mark) => record('entities', { [`properties.${noteOf(mark)}`]: mark }) },
  { name: 'a conversation', route: `POST ${BRAIN}/ingest`, tool: 'ingest',
    rest: (mark) => ({ body: { kind: 'conversation', extraction: extractionOf(mark) } }),
    args: (mark) => ({ kind: 'conversation', extraction: extractionOf(mark) }),
    stores: (mark) => record('facts', { fact: mark }) },
  { name: 'an uploaded file', route: 'POST /api/files/:spaceId', tool: 'write_file',
    rest: (mark) => ({ query: { path: `${mark}.txt` }, raw: `what ${mark} says`, contentType: 'text/plain' }),
    args: (mark) => ({ path: `${mark}.txt`, content: `what ${mark} says` }),
    stores: (mark) => record('files', { _id: `${mark}.txt` }) },
  { name: 'a file uploaded in parts', route: 'POST /api/files/:spaceId',
    rest: (mark) => {
      const raw = `the parts of ${mark}`;
      return { query: { path: `${mark}.bin` }, raw, contentType: 'application/octet-stream', headers: { 'Content-Range': `bytes 0-${raw.length - 1}/${raw.length}` } };
    },
    stores: (mark) => record('files', { _id: `${mark}.bin` }) },
  { name: 'a new type in the settings', route: 'PATCH /api/spaces/:id', tool: 'schema_update',
    rest: (mark) => ({ body: { meta: { typeSchemas: { entity: { [mark]: {} } } } } }),
    args: (mark) => ({ typeSchemas: { entity: { [mark]: {} } } }),
    stores: (mark) => ({ type: mark }) },
  { name: 'a type saved by itself', route: 'PUT /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName',
    rest: (mark) => ({ params: { knowledgeType: 'entity', typeName: mark }, body: {} }),
    stores: (mark) => ({ type: mark }) },
  { name: 'a whole schema with one type more', route: 'PUT /api/spaces/:id/schema',
    rest: (mark, { meta }) => ({ body: { typeSchemas: { ...meta.typeSchemas, entity: { ...meta.typeSchemas.entity, [mark]: {} } } } }),
    stores: (mark) => ({ type: mark }) },
  { name: 'a new space with a schema', route: 'POST /api/spaces', tool: 'save_space', makesTheSpace: true,
    rest: (mark) => ({ body: { id: mark, label: mark, meta: { typeSchemas: { entity: { thing: {} } } } } }),
    args: (mark) => ({ id: mark, label: mark, meta: { typeSchemas: { entity: { thing: {} } } } }),
    stores: (mark) => ({ space: mark }) },
];

/** The record routes that ask for no room, each with why. Every other one of `subjects` has a row in {@link WRITES}. */
export const ASKS_FOR_NO_ROOM = new Map([
  ...['facts', 'entities', 'edges', 'chrono', 'links'].map(kind => [`DELETE ${BRAIN}/${kind}/:id`, 'a deletion is how somebody makes room']),
  [`POST ${BRAIN}/entities/:survivorId/merge/:absorbedId`, 'two records become one: the space holds less after it'],
  [`POST ${BRAIN}/forks/:forkId/resolve`, 'two versions that are both stored become one: the space holds less after it'],
  [`POST ${BRAIN}/rdf-index/rebuild`, 'the index is built beside the old one and takes its place: refused, a full space could not mend a broken index'],
]);

/** The record routes neither table names, and the rows of either that name no such route. */
export function unplacedRoutes() {
  const inTable = new Set(WRITES.map(w => w.route));
  return {
    missing: subjects.filter(route => !inTable.has(route) && !ASKS_FOR_NO_ROOM.has(route)),
    both: [...ASKS_FOR_NO_ROOM.keys()].filter(route => inTable.has(route)),
    stale: [...ASKS_FOR_NO_ROOM.keys()].filter(route => !subjects.includes(route)),
  };
}
