/**
 * Which MCP tool answers which REST route — the classification, held once.
 *
 * ## Why it is here and not in three places
 *
 * It was in three. `scripts/surface-matrix.mjs` kept a list to RENDER the published capability table,
 * `mcp-rest-parity.test.js` kept the inverse as a list of gaps, and a third would have gone into the
 * route-coverage gate. The renderer's copy is the one that shows what that costs: it mapped
 * `GET /api/files/:spaceId` to `read_file` and published that for a month — **the bytes route answered by
 * the tool that returns extracted TEXT**, which is the exact gap `B-7` found by hand. One rule, three
 * implementations, and the one nobody ran was the one being published.
 *
 * So: this module says what is answered, `parity.ts` says what is missing, and both consumers read them.
 *
 * ## What the SUBJECT set is, and why this list is not it
 *
 * The routes are derived — `mountedRoutes()` reads them out of the source, and
 * `every-rest-route-is-answered-or-declared.test.js` requires every one to appear here, in `parity.ts`, or
 * in `NOT_A_CAPABILITY`. So a new route cannot go unclassified.
 *
 * What cannot be derived is the JUDGEMENT. Whether `POST /api/spaces/:id/reembed` is the same capability
 * as `space_reindex` is a question about meaning, and a heuristic reading the path would be confidently
 * wrong in both directions — `filter` answers eight routes whose paths share nothing with its name.
 */

/**
 * Route → the tool that does the same thing, grouped the way the published table reads.
 *
 * `section` is presentation only. `tool` is asserted to exist, and `method`+`path` are asserted to be a
 * route this server actually mounts, so an entry cannot rot in either direction.
 */
export const CAPABILITIES = [
  ['Brain — facts', 'save_fact', 'POST /api/brain/spaces/:spaceId/facts'],
  ['Brain — facts', 'update_fact', 'PATCH /api/brain/spaces/:spaceId/facts/:id'],
  ['Brain — facts', 'delete_fact', 'DELETE /api/brain/spaces/:spaceId/facts/:id'],

  ['Brain — entities', 'save_entity', 'POST /api/brain/spaces/:spaceId/entities'],
  ['Brain — entities', 'update_entity', 'PATCH /api/brain/spaces/:spaceId/entities/:id'],
  ['Brain — entities', 'delete_entity', 'DELETE /api/brain/spaces/:spaceId/entities/:id'],
  ['Brain — entities', 'delete_entity_preview', 'GET /api/brain/spaces/:spaceId/entities/:id/cascade-preview'],
  ['Brain — entities', 'graph_merge', 'POST /api/brain/spaces/:spaceId/entities/:survivorId/merge/:absorbedId'],

  ['Brain — edges', 'save_edge', 'POST /api/brain/spaces/:spaceId/edges'],
  ['Brain — edges', 'update_edge', 'PATCH /api/brain/spaces/:spaceId/edges/:id'],
  ['Brain — edges', 'delete_edge', 'DELETE /api/brain/spaces/:spaceId/edges/:id'],

  ['Brain — chrono', 'save_chrono', 'POST /api/brain/spaces/:spaceId/chrono'],
  ['Brain — chrono', 'update_chrono', 'PATCH /api/brain/spaces/:spaceId/chrono/:id'],
  ['Brain — chrono', 'delete_chrono', 'DELETE /api/brain/spaces/:spaceId/chrono/:id'],

  ['Brain — links', 'save_link', 'POST /api/brain/spaces/:spaceId/links'],
  ['Brain — links', 'delete_link', 'DELETE /api/brain/spaces/:spaceId/links/:id'],

  ['Brain — search', 'recall', 'POST /api/brain/recall'],
  ['Brain — search', 'similar', 'POST /api/brain/similar'],
  ['Brain — search', 'read_spill', 'GET /api/brain/spills/:id'],
  ['Brain — search', 'graph_traverse', 'POST /api/brain/spaces/:spaceId/traverse'],

  ['Brain — bulk', 'save_bulk', 'POST /api/brain/spaces/:spaceId/bulk'],
  ['Brain — ingest', 'ingest', 'POST /api/brain/spaces/:spaceId/ingest'],
  ['Brain — ingest status', 'ingest_status', 'GET /api/brain/spaces/:spaceId/ingest/:runId'],
  ['Brain — export', 'export_rdf', 'GET /api/brain/spaces/:spaceId/export/rdf'],
  ['Brain — query', 'sparql_query', 'GET /api/brain/spaces/:spaceId/sparql'],
  ['Brain — update', 'sparql_update', 'POST /api/brain/spaces/:spaceId/sparql/update'],
  ['Brain — import', 'import_rdf', 'POST /api/brain/spaces/:spaceId/import/rdf'],
  ['Brain — import', 'import_rdf_status', 'GET /api/brain/spaces/:spaceId/import/rdf/:importId'],

  // ONE route, because it was five — each hard-coding a collection against a tool taking `types[]`.
  // `delete_space_data` had a row here and no longer needs one: it is reached through the generic tool
  // door below, like every other tool. A row per tool would be forty-five hand-written copies of a
  // mapping that is now the route's own definition.

  /*
   * `DELETE /api/brain/spaces/:spaceId/files?path=` deletes ONE file's metadata record, and `B-7` filed
   * it here under the wipe — which is how it nearly went with the five, taking a real capability with it.
   * It is `delete_file`'s metadata half and belongs beside the other file rows, not in a bulk wipe.
   */

  ['Brain — ops', 'space_stats', 'GET /api/brain/spaces/:spaceId/stats'],
  ['Brain — ops', 'space_reindex', 'POST /api/brain/spaces/:spaceId/reindex'],
  ['Brain — ops', 'space_rdf_rebuild', 'POST /api/brain/spaces/:spaceId/rdf-index/rebuild'],
  ['Brain — ops', 'list_embed_jobs', 'GET /api/brain/spaces/:spaceId/embedding-queue/records'],
  // The MEDIA queue is a different queue from the record one, and priced differently — `files: read`
  // against `list_embed_jobs`'s `knowledge: read`. Mapping them together claimed a coverage that would
  // also have been a rung claim, and `mcp-tool-rights` said so. Declared as a gap in `parity.ts`.
  ['Brain — ops', 'retry_embed_record', 'POST /api/brain/spaces/:spaceId/embedding-queue/records/retry'],
  // Review's forks (bundle-81): one capability each, both doors the same act (`brain/forks.ts`).
  ['Brain — ops', 'list_forks', 'GET /api/brain/spaces/:spaceId/forks'],
  ['Brain — ops', 'resolve_fork', 'POST /api/brain/spaces/:spaceId/forks/:forkId/resolve'],
  ['Brain — ops', 'retry_embed_media', 'POST /api/brain/spaces/:spaceId/embedding-queue/media/retry-failed'],

  // `read_file` answers the EXTRACTED-TEXT route and nothing else. The bytes route is a declared gap in
  // `parity.ts`; mapping it here is the error that published a false claim for a month.
  ['Files', 'write_file', 'POST /api/files/:spaceId'],
  ['Files', 'move_file', 'PATCH /api/files/:spaceId'],
  ['Files', 'delete_file', 'DELETE /api/files/:spaceId'],
  ['Files', 'create_dir', 'POST /api/files/:spaceId/mkdir'],
  ['Files', 'retry_embed_file', 'POST /api/files/:spaceId/retry_embedding'],
  ['Files', 'read_file', 'GET /api/brain/spaces/:spaceId/files/extract'],
  ['Files', 'update_file_meta', 'PATCH /api/brain/spaces/:spaceId/files'],
  // The client file change feed (bundle-255): one read, `files/file-changes.ts`, behind both doors.
  ['Files', 'file_changes', 'GET /api/files/:spaceId/changes'],

  ['Spaces', 'list_spaces', 'GET /api/spaces'],
  ['Spaces', 'save_space', 'POST /api/spaces'],
  ['Spaces', 'update_space', 'PATCH /api/spaces/:id'],
  ['Spaces', 'space_rename', 'PATCH /api/spaces/:id/rename'],
  ['Spaces', 'space_meta', 'GET /api/spaces/:id/meta'],
  // Q-1050/Q-1051: per-type field fill, newest and last changed; the route and the tool share spaces/entity-type-stats.ts.
  ['Spaces', 'entity_type_stats', 'GET /api/spaces/:id/entity-types/:type/stats'],
  ['Spaces', 'schema_update', 'PUT /api/spaces/:id/schema'],
  ['Spaces', 'space_schema_layers', 'GET /api/spaces/:id/schema-layers'],
  // Q-742: one route with the tool's parameters - no `fp` the list, `fp` the version, `fp` and `against` the comparison.
  ['Spaces', 'space_schema_versions', 'GET /api/spaces/:id/schema-versions'],
  ['Spaces', 'space_schema_rdf', 'GET /api/spaces/:id/schema-rdf'],
  // Q-754: the schema built from an RDF file, on the export's path.
  ['Spaces', 'import_schema_rdf', 'POST /api/spaces/:id/schema-rdf'],
  ['Spaces', 'space_set_network_precedence', 'PUT /api/spaces/:id/network-precedence'],
  // The PER-TYPE write is NOT `schema_update` and mapping it here overstated the coverage.
  // `schema_update` replaces the whole map at `schema: admin`; this route edits ONE type at
  // `schema: write`. An agent reaching it through the whole-map replace needs a higher rung and a
  // read-modify-write, which can lose a concurrent edit. Declared as a gap in `parity.ts`.
  /*
   * PAIRED WITH `space_reembed`, NOT `space_reindex`, and the correction is the point.
   *
   * This row said `space_reindex` and the docblock above flags exactly this as the judgement that cannot
   * be derived. It was the wrong one: reindex re-embeds EVERY record with the configured model and
   * returns immediately; this backfills records with NO vector and the counts it returns are the answer.
   * So the route was REST-only, and the parity gate read a covered capability because the map said so.
   */
  ['Spaces', 'space_reembed', 'POST /api/spaces/:id/reembed'],
  // Q-746 and Q-919 (bundle-284): a schema conversion started and read, and the records it could not convert listed and dismissed. One act each,
  // behind the route and the tool; the bulk dismissal is its own capability (it takes `expect` and a filter, never an item id).
  ['Spaces', 'space_schema_convert', 'POST /api/spaces/:id/schema-convert'],
  ['Spaces', 'space_schema_conversion', 'GET /api/spaces/:id/schema-convert'],
  ['Spaces', 'list_unconverted', 'GET /api/spaces/:id/schema-convert/items'],
  ['Spaces', 'dismiss_unconverted', 'POST /api/spaces/:id/schema-convert/items/:itemId/dismiss'],
  ['Spaces', 'dismiss_unconverted_shown', 'POST /api/spaces/:id/schema-convert/items/dismiss'],
  ['Spaces', 'file_stamp_report', 'POST /api/spaces/:id/file-stamp-report'],
  // F-46: the live check of a schema, both modes (one record, or the stored ones) — no longer a UI-only dry run.
  ['Spaces', 'schema_validate', 'POST /api/spaces/:id/validate-schema'],

  ['Tokens', 'list_tokens', 'GET /api/tokens'],
  ['Tokens', 'list_tokens', 'GET /api/brain/spaces/:spaceId/token-access'],
  // `help` publishes which spaces this connection reaches and where it administers — the substance of
  // `GET /api/tokens/me`, delivered on connect rather than on request.
  ['Tokens', 'help', 'GET /api/tokens/me'],

  // `network_peers` lists PEERS. The sync HISTORY is a different answer and is a declared gap —
  // mapping it here was the same mistake the file-bytes row documents, caught by the gate below.
  // `network_peers` is the READ of what this instance is connected to, flattened across networks —
  // the same question `GET /api/networks` answers, in the shape an agent wants. Everything else about
  // a network is a declared gap in `parity.ts`.
  ['Networks', 'network_peers', 'GET /api/networks'],
  // F-36 slice 1: each tool calls the same act its route calls (`networks/network-acts.ts`).
  ['Networks', 'network_get', 'GET /api/networks/:id'],
  ['Networks', 'network_create', 'POST /api/networks'],
  ['Networks', 'network_update', 'PATCH /api/networks/:id'],
  ['Networks', 'network_leave', 'DELETE /api/networks/:id'],
  ['Networks', 'network_add_space', 'POST /api/networks/:id/spaces'],
  ['Networks', 'network_pending_space', 'POST /api/networks/:id/pending-spaces'],
  ['Networks', 'network_votes', 'GET /api/networks/:id/votes'],
  ['Networks', 'network_vote', 'POST /api/networks/:id/votes/:roundId'],
  ['Networks', 'network_vote_outcomes', 'GET /api/networks/:id/vote-outcomes'],
  ['Networks', 'network_sync_history', 'GET /api/networks/:id/sync-history'],
  ['Networks', 'network_change_notes', 'GET /api/networks/:id/change-notes'],
  ['Networks', 'network_reread', 'POST /api/networks/:id/reread'],
  ['Networks', 'network_invite', 'POST /api/networks/:id/invite'],
  ['Networks', 'network_fork', 'POST /api/networks/:id/fork'],
  ['Networks', 'network_join_remote', 'POST /api/networks/join-remote'],
  ['Networks', 'network_join_by_key', 'POST /api/networks/join-by-key'],
  ['Networks', 'network_member_add', 'POST /api/networks/:id/members'],
  ['Networks', 'network_member_remove', 'DELETE /api/networks/:id/members/:instanceId'],
  ['Networks', 'network_introduction_accept', 'POST /api/networks/:id/introductions/:instanceId/accept'],
  ['Networks', 'network_member_admit', 'POST /api/networks/:id/join'],
  ['Networks', 'network_member_signing_key', 'PUT /api/networks/:id/members/:instanceId/signing-key'],
  ['Networks', 'network_reparent_self', 'POST /api/networks/:id/reparent-self'],
  ['Networks', 'network_member_adopt', 'POST /api/networks/:id/members/:instanceId/adopt'],
  ['Networks', 'network_member_revert_parent', 'POST /api/networks/:id/members/:instanceId/revert-parent'],
  ['Networks', 'network_sync', 'POST /api/networks/:id/sync'],
  ['Networks', 'network_sync', 'POST /api/networks/peers/:peerId/sync'],

  // A personal view is the caller's own lens (Q-531): each route is the same act as its tool, on the caller's own views.
  ['Personal views', 'view_list', 'GET /api/views'],
  ['Personal views', 'view_get', 'GET /api/views/:id'],
  ['Personal views', 'view_create', 'POST /api/views'],
  ['Personal views', 'view_update', 'PATCH /api/views/:id'],
  ['Personal views', 'view_delete', 'DELETE /api/views/:id'],
  ['Personal views', 'view_copy', 'POST /api/views/:id/copy'],

  // Review's three queues (bundle-20: Q-86, Q-1041, Q-1042): each route and its tool run one act (`review/*-acts.ts`). The duplicates
  // scan is a declared gap in `parity.ts` (D-95); the conflict seed is a test fixture (`NOT_A_CAPABILITY`).
  ['Review — conflicts', 'list_conflicts', 'GET /api/conflicts'],
  ['Review — conflicts', 'get_conflict', 'GET /api/conflicts/:id'],
  ['Review — conflicts', 'resolve_conflict', 'POST /api/conflicts/:id/resolve'],
  ['Review — conflicts', 'bulk_resolve_conflicts', 'POST /api/conflicts/bulk-resolve'],
  ['Review — conflicts', 'list_link_violations', 'GET /api/conflicts/link-violations'],
  ['Review — conflicts', 'delete_link_violation', 'DELETE /api/conflicts/link-violations/:id'],
  ['Review — conflicts', 'clear_link_violations', 'DELETE /api/conflicts/link-violations'],
  ['Review — duplicates', 'list_duplicates', 'GET /api/duplicates'],
  ['Review — duplicates', 'merge_duplicate', 'POST /api/duplicates/:id/merge'],
  ['Review — duplicates', 'dismiss_duplicate', 'POST /api/duplicates/:id/dismiss'],
  ['Review — duplicates', 'reopen_duplicate', 'POST /api/duplicates/:id/reopen'],
  ['Review — contradictions', 'list_contradictions', 'GET /api/contradictions'],
  ['Review — contradictions', 'scan_contradictions', 'POST /api/contradictions/scan'],
  ['Review — contradictions', 'resolve_contradiction', 'POST /api/contradictions/:id/resolve'],
  ['Review — contradictions', 'dismiss_contradiction', 'POST /api/contradictions/:id/dismiss'],
  ['Review — contradictions', 'reopen_contradiction', 'POST /api/contradictions/:id/reopen'],
];

/**
 * What an integrator needs to know about a tool's token requirement that the two rung columns cannot say —
 * keyed by tool name, rendered after the computed cell in the published capability map.
 *
 * ## Why they are here
 *
 * They were typed into a hand-written table in `16-mcp.md`, which is also where the table's rows rotted. The
 * rows are generated now, so a note typed on the page would be overwritten by the next regeneration, and a note
 * dropped to keep the table generated would be a fact an integrator relied on, gone. Held here, it is rendered
 * by `_guide-tables.mjs` and travels with the row. Each says what a coarse rung cannot: the SPACES a rung must
 * hold on, an extra grant beside it, or a behaviour of the token that is not a rung at all.
 *
 * A note is attached to the FIRST row of its tool, so a tool paired with two routes states it once. A key that
 * names no tool is refused by the renderer: a note for a tool that was renamed would otherwise sit here unread.
 */
export const TOOL_NOTES = new Map(Object.entries({
  read_spill: 'read `knowledge` on every space in the spill, by the token that ran the search',
  delete_file: 'a directory too, with `confirm: true`, as on REST',
  save_space: '`createSpaces` (or instance admin)',
  update_space: 'space-admin of the named space, and write `schema`',
  space_rename: 'space-admin of the named space',
  delete_space_data: 'space-admin of the named space',
  network_peers: 'on every space of each network',
  network_get: 'on every space it carries',
  network_create: 'on every space, or administering each',
  network_update: 'on every space it carries',
  network_leave: 'your own membership; admin for anyone\'s',
  network_add_space: 'admin `networks` on every space it carries · write on the added one',
  network_pending_space: 'accept: `networks: write` on an existing space, `createSpaces` for a new one · dismiss: `networks: admin` on every space the network carries',
  network_invite: 'instance admin · administers every space',
  network_join_remote: '`networks: write` on every space it maps to · `createSpaces` for a space it creates',
  network_join_by_key: '`networks: write` on every space it maps to · `createSpaces` for a space it creates',
  view_list: 'owner-scoped: any token with a rights matrix',
  view_get: 'owner-scoped: any token with a rights matrix',
  view_create: 'owner-scoped: any token with a rights matrix',
  view_update: 'owner-scoped: any token with a rights matrix',
  view_delete: 'owner-scoped: any token with a rights matrix',
  view_copy: 'owner-scoped, and may manage the receiving token (MFA step-up on REST)',
  view_orphans: 'REST: `/api/admin/views/orphans`',
  view_claim: 'REST: `/api/admin/views/claim`',
  view_purge_retired: 'REST: `/api/admin/views/retired/:id/purge`',
  view_migration: 'REST: `/api/admin/views/migration`',
  // Q-364: the review acts that change another area ask its write rung in the record's space (`alsoNeeds` on the route's row).
  resolve_conflict: 'and `files: write` in the conflict\'s space (and in a save\'s target)',
  bulk_resolve_conflicts: 'and `files: write` in each conflict\'s space (and in a save\'s target)',
  merge_duplicate: 'and `knowledge: write` in the pair\'s space',
  resolve_contradiction: 'and `knowledge: write` in the pair\'s space',
  dismiss_contradiction: 'and `knowledge: write` to undo an unfinished resolve\'s edge and mark',
  reopen_contradiction: 'and `knowledge: write` to undo an unfinished resolve\'s edge and mark',
}));

/**
 * Routes that are not a capability an MCP caller would reach for, each with the reason.
 *
 * Keyed by PREFIX where a family shares one reason — a reason repeated twenty-eight times is a reason
 * nobody reads. A prefix claims its whole subtree, so the risk is a real capability hiding under one:
 * each entry therefore says what the family IS, not merely that it is exempt.
 */
export const NOT_A_CAPABILITY = new Map(Object.entries({
  '/api/sync': 'the peer-to-peer wire protocol. Spoken by instances, never by an agent — a tool here would '
    + "let a caller forge another instance's replication traffic.",
  '/api/admin': 'instance administration: backups, restores, offsite targets, audit retention, the model '
    + 'registry, webhook subscriptions. An operator surface behind instanceAdmin, deliberately not reachable by an agent holding '
    + 'space rights.',
  '/api/schema-library': 'the instance-wide schema library. Owner ruling: read is instance-wide and helps '
    + "nobody without write on a space's schema; write, manage and govern are instance-admin. A "
    + 'space-scoped agent has nothing to do here.',
  '/api/setup': 'first-run setup, before any token exists.',
  '/api/auth': 'browser session login.',
  '/api/mfa': 'browser second factor.',
  '/api/invite': 'operator invitation flow, consumed in a browser.',
  '/api/theme': "the UI's own colour theme.",
  '/api/notify': 'outbound notification plumbing configured by an operator.',
  '/api/about': 'build and version metadata. `help` already carries what an agent needs.',
  '/metrics': 'the Prometheus scrape endpoint.',
  /*
   * The four the app declares on ITSELF rather than on a router, and they arrived here together because
   * `mountedRoutes` could not see `app.get(…)` until 2026-09-19. None is a capability, and each is the
   * kind of thing a tool would be absurd for: two liveness probes an orchestrator polls, the redirect a
   * browser lands on, and the SPA catch-all that serves index.html for every client-side path.
   */
  'GET /health': 'the liveness probe. An orchestrator polls it; an agent has `help` and `space_stats`.',
  'GET /ready': 'the readiness probe, same reader and same reason.',
  'GET /': 'the browser entry point, which redirects to setup or to the app.',
  'GET /{*path}': 'the single-page-app catch-all: every client-side route is served the same index.html.',
  '/mcp': 'the MCP transport itself.',
  // Served at the ROOT, not under `/api/files`. It read `/api/files/mcp-oauth/consent` because the mount
  // graph resolved its router by bare name and `router` meant the upload registrar's parameter; the
  // surface audit, comparing against the live express objects, is what caught it.
  '/mcp-oauth/consent': 'the browser consent screen for an MCP OAuth client.',
  '/api/files/:spaceId/upload-status': 'progress of an upload in flight, polled by the uploader that '
    + 'started it. An MCP `write_file` is one call that returns when it is done.',
  '/api/brain/spaces/:spaceId/events': 'the server-sent event stream the UI subscribes to for live '
    + 'updates, and its short-lived ticket. A long-lived stream is not a tool call.',
  '/api/brain/spaces/:spaceId/activity': 'the per-space usage dashboard — an operator question about '
    + 'demand, not a knowledge capability.',
  '/api/brain/spaces/:spaceId/reindex-status': 'the poll target while a reindex runs. `space_meta` '
    + 'carries `needsReindex`, which is what an agent branches on — and this route is priced '
    + '`knowledge: read` while `space_meta` is `schema: read`, so they are not one call.',
  '/api/spaces/:id/activity/reset': 'clears that usage dashboard.',
  '/api/spaces/reorder': 'the order spaces appear in the UI sidebar.',
  '/api/spaces/:id/rebuild-indexes': 'rebuilds the Atlas search indexes — a repair for a broken index, '
    + 'which is an operator diagnosis rather than something an agent can know it needs.',
  '/api/spaces/:id/completeness': 'the schema-completeness meter the UI draws.',
  '/api/spaces/:id': 'DELETE removes a space and everything in it. Instance-admin — `delete_space_data` is '
    + 'the agent-reachable half, which empties a space without destroying it.',
  '/api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName': 'GET and DELETE of one type schema. '
    + '`space_meta` returns them all and `schema_update` writes them; deleting one is schema-admin.',
  // A test fixture, admin-only: it writes a conflict record so the review UI and its tests have one to resolve. No agent needs to forge one.
  'POST /api/conflicts/seed': 'a testing utility that writes a made-up conflict record (instance admin); the queue it seeds is read and '
    + 'resolved through list_conflicts and resolve_conflict.',
  // The credential surface. `list_tokens` gives an agent visibility; MINTING is the line.
  '/api/tokens/:id': 'editing, deleting and regenerating a token. An agent that can mint or re-issue '
    + 'credentials can outlive and out-scope the session it was given, so the write half of the token '
    + 'surface is deliberately operator-only. `list_tokens` provides the visibility.',
}));

/*
 * `POST /api/tokens` MINTS one, and it shares a path with `GET /api/tokens`, which `list_tokens` answers.
 *
 * So this entry is keyed `METHOD /path` rather than by path alone: a key containing a space matches that
 * one route exactly, a key without one claims a whole subtree. A bare `/api/tokens` prefix here would have
 * swallowed the two token routes that ARE answered, and a future token capability with them — an
 * exemption that quietly widens is the thing this file's reasons exist to prevent.
 */
NOT_A_CAPABILITY.set('POST /api/tokens', NOT_A_CAPABILITY.get('/api/tokens/:id'));

/*
 * Q-757: the SPARQL 1.1 Protocol spells one query operation as a GET and as a POST (the query in the URL, or in the body when it is too
 * long for one). The capability is the GET's row above; the POST is its second spelling, the same act on the same parameters, so it is no
 * capability of its own and one tool answers both.
 */
NOT_A_CAPABILITY.set('POST /api/brain/spaces/:spaceId/sparql',
  'the SPARQL 1.1 Protocol\'s POST spelling of the query the GET row answers (sparql_query): the same act and parameters, the text in the body');

/*
 * Q-758: the Linked Data addresses. Each is the HTTP name of a resource an RDF client dereferences, and what it answers an MCP caller already
 * reaches: a record's statements by `sparql_query` (`DESCRIBE <address>`), a space's records by `export_rdf`, a schema by `space_schema_rdf`.
 * A tool per address would be a second door to those, keyed by a URL an agent never holds before it has the export.
 */
NOT_A_CAPABILITY.set('/ld', 'Linked Data addresses: the HTTP names an RDF client dereferences; an MCP caller reads the same statements through '
  + 'sparql_query (DESCRIBE <address>), export_rdf and space_schema_rdf');

/**
 * The generic tool door — the one route that answers EVERY tool.
 *
 * `POST /api/<tool-name>` is served by a single `/:tool` route that hands the body to `callTool`, the same
 * function the MCP dispatcher calls. So it is neither one capability (it is all of them) nor an exemption
 * (nothing about it is un-tooled), and classifying it as either would say something false in a file whose
 * whole job is the classification.
 *
 * It gets its own bucket, and the sweep treats it as covering every tool at once. What keeps that honest is
 * that the coverage is STRUCTURAL: there is no per-tool code behind this path to be missing.
 */
export const THE_TOOL_DOOR = 'POST /api/:tool';
