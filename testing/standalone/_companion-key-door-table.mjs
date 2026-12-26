/**
 * Which test covers the companion check on each door that stores a typed record's properties (Q-995, plan D-92): the claim
 * `every-properties-writer-validates-companions.test.js` holds both ways against the doors the route table and the tool registry derive.
 *
 * - `DOORS`: a door a companion-key test drives itself, by the name of its request builder (`_companion-key-doors.mjs` `BUILDERS`, or a
 *   case of `a-companion-key-is-stored-in-canonical-case-on-every-door-db.test.js` for the merges and of the refusal tests, `a-companion-key-is-refused-alike-on-every-door-{rest,mcp}-db.test.js`, for the push).
 * - `RIDES`: a door covered through another door's writer, with the door it rides and why that writer is the same.
 *
 * A derived door absent from both fails; a row matching no derived door fails as stale. Pure: imports no database harness, so the pure gate
 * and the database tests may both read it (precedent: `_undeclared-key-door-routes.mjs`).
 */
const B = '/api/brain/spaces/:spaceId';

export const DOORS = Object.freeze({
  [`POST ${B}/entities`]: 'rest-create-entity',
  [`PATCH ${B}/entities/:id`]: 'rest-update-entity',
  [`POST ${B}/facts`]: 'rest-create-fact',
  [`PATCH ${B}/facts/:id`]: 'rest-update-fact',
  [`POST ${B}/edges`]: 'rest-create-edge',
  [`PATCH ${B}/edges/:id`]: 'rest-update-edge',
  [`POST ${B}/chrono`]: 'rest-create-chrono',
  [`PATCH ${B}/chrono/:id`]: 'rest-update-chrono',
  [`POST ${B}/bulk`]: 'rest-bulk-entity',
  'MCP save_entity': 'mcp-save-entity',
  'MCP update_entity': 'mcp-update-entity',
  'MCP save_fact': 'mcp-save-fact',
  'MCP update_fact': 'mcp-update-fact',
  'MCP save_edge': 'mcp-save-edge',
  'MCP update_edge': 'mcp-update-edge',
  'MCP save_chrono': 'mcp-save-chrono',
  'MCP update_chrono': 'mcp-update-chrono',
  'MCP save_bulk': 'mcp-bulk-entity',
  [`POST ${B}/entities/:survivorId/merge/:absorbedId`]: 'merge-rest',
  'MCP graph_merge': 'merge-mcp',
  'POST /api/sync/entities': 'push-entities',
});

const ARRIVAL = 'an arrival (a push, a pulled page, an import or restore, a sync a network door runs): the page accept stores the sender\'s '
  + 'record and the arrival recorder (watchArrivals, recordedOf) records the companion rows, never refusing, as the push door does';
const EXTRACTION = 'the conversation extraction: its pre-check (validateExtraction) refuses every row that is not an undeclared key, in every '
  + 'mode, then it writes through bulkWrite, the batch writer save_bulk drives';
const UPDATE = 'it writes through the update paths (updateEntityById, updateFact, updateChrono, the edge update) and their classifiers';
const PLANNER = 'it writes through the planners (import-plan.ts) the create doors drive; a companion key reaches it only once RDF carries one (Q-1001)';
const SCHEMA = 'a schema or space-admin door: its record writes are the conversion run (schema-convert-record.ts: the update paths\' '
  + 'classifiers, a blocked item left unconverted) or a sync it runs first (the arrival recorder)';
const MERGE = 'it merges through mergeEntities and executeMerge, the writer graph_merge drives';

/** `{ rides, why }` per door covered through another door's writer. Filled from the derivation; every row is read against it. */
export const RIDES = Object.freeze({
  ...Object.fromEntries([
    'POST /api/sync/facts', 'POST /api/sync/edges', 'POST /api/sync/chrono', 'POST /api/sync/batch-upsert',
    'POST /api/sync/networks/:networkId/votes/:roundId', 'POST /api/admin/spaces/:spaceId/import', 'POST /api/admin/data/restore',
    'POST /api/admin/data/migrate', 'POST /api/invite/finalize', 'POST /api/networks/:id/sync', 'POST /api/networks/peers/:peerId/sync',
    'POST /api/networks', 'PATCH /api/networks/:id', 'POST /api/networks/:id/spaces', 'POST /api/networks/join-remote', 'POST /api/networks/join-by-key',
    'POST /api/networks/:id/join', 'POST /api/networks/:id/members', 'DELETE /api/networks/:id/members/:instanceId',
    'POST /api/networks/:id/votes/:roundId', 'POST /api/setup/json', 'MCP network_join_remote', 'MCP network_join_by_key',
    'MCP network_member_add', 'MCP network_member_remove', 'MCP network_member_admit', 'MCP network_create', 'MCP network_update', 'MCP network_add_space',
    'MCP network_vote', 'MCP network_sync',
  ].map(l => [l, { rides: 'POST /api/sync/entities', why: ARRIVAL }])),
  ...Object.fromEntries(['POST /api/brain/spaces/:spaceId/ingest', 'MCP ingest'].map(l => [l, { rides: 'MCP save_bulk', why: EXTRACTION }])),
  // Not the update paths: `writeKeptBody` copies a stored (arrived) version's whole body onto the parent, as the arrival stored it (its keys are
  // the sender's, never rewritten, as the arrival leaves them), and judges the body it leaves with the write classifiers (`classifyKeep`), which
  // refuse a companion row in every mode. A later write of the other spelling replaces it (the merge rule), so nothing stays that no door can fix.
  ...Object.fromEntries(['POST /api/brain/spaces/:spaceId/forks/:forkId/resolve', 'MCP resolve_fork'].map(l => [l, { rides: 'MCP update_entity', why: 'Review keep (fork-keep.ts): it keeps a stored version whole, judged by the update classifiers (classifyKeep), and rewrites no key' }])),
  ...Object.fromEntries(['POST /api/contradictions/:id/resolve', 'MCP resolve_contradiction'].map(l => [l, { rides: 'PATCH /api/brain/spaces/:spaceId/facts/:id', why: `a contradiction resolve: ${UPDATE}` }])),
  ...Object.fromEntries(['POST /api/duplicates/:id/merge', 'POST /api/duplicates/scan', 'MCP merge_duplicate'].map(l => [l, { rides: 'MCP graph_merge', why: MERGE }])),
  ...Object.fromEntries([
    'POST /api/brain/spaces/:spaceId/import/rdf', 'POST /api/brain/spaces/:spaceId/sparql/update', 'MCP import_rdf', 'MCP sparql_update',
  ].map(l => [l, { rides: 'POST /api/brain/spaces/:spaceId/entities', why: PLANNER }])),
  ...Object.fromEntries([
    'POST /api/schema-library/groups/:group/apply', 'POST /api/spaces/:id/schema-convert', 'POST /api/spaces/:id/schema-rdf',
    'PATCH /api/spaces/:id/rename', 'PATCH /api/spaces/:id', 'PUT /api/spaces/:id/schema', 'PUT /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName',
    'DELETE /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName', 'DELETE /api/spaces/:id', 'POST /api/admin/spaces/:spaceId/wipe',
    'MCP space_schema_convert', 'MCP import_schema_rdf', 'MCP space_rename', 'MCP update_space', 'MCP schema_update', 'MCP delete_space_data',
  ].map(l => [l, { rides: 'MCP update_entity', why: SCHEMA }])),
});
