/**
 * Which space-scoped area each route belongs to, and HOW that route learns its space.
 *
 * ## Why an inventory and not a decorator
 *
 * The per-space rights matrix (owner-approved 2026-08-09) says a token holds a rung — none / read / write /
 * area-admin — per area per space. That is only true if every route that touches a space is assigned to
 * exactly one area. A route nobody classified is a route the grid does not govern, and it does not announce
 * itself: it simply keeps working at whatever access the old model gave it while the UI shows a column that
 * says otherwise.
 *
 * So the mapping is data, in one file, and a gate enumerates the real route surface and fails on anything
 * missing from it. That ordering matters — the list is derived from the surface, not the other way round.
 *
 * ## The part that was nearly missed, and is the reason `scope` exists
 *
 * There are TWO enforcement shapes, and the design assumed one:
 *
 *  - **`path`** — the space is in the URL (`:spaceId`, or `:id` on the spaces router). Gate by reading it.
 *  - **`iterates`** — the route takes NO space and walks every space the token can reach. All of Data
 *    quality is this shape: `duplicates`, `contradictions` and `conflicts` resolve the space from the
 *    RECORD, looping over the token's accessible spaces.
 *
 * A guard written only for `path` would leave the Data quality column decorative — those routes would keep
 * scanning every reachable space at any level while the grid claimed to restrict them. For `iterates`, the
 * enforcement point is the ITERATION SET, not the route: the loop must be narrowed to spaces where the token
 * holds the required rung, and `/scan` and `/bulk-resolve` narrowed identically or one call reaches spaces
 * the grid excludes.
 *
 * Three columns have now turned out not to mean what their name suggested — Governance was keyed by network,
 * Sync/peer by peer, and Data quality by nothing at all. Each was caught by enumerating rather than by
 * reasoning from the name.
 */

/**
 * The space-scoped areas. Instance-level capabilities are NOT here — they have no space to scope to.
 *
 * RE-EXPORTED, not declared. This was a hand-written union spelling the same four names that
 * `config/rights-shape.ts` derives from `SPACE_AREAS`, which is two sources of truth for one vocabulary and
 * the reason a fifth area would have compiled fine here while failing everywhere that reads the list.
 * Found by `Q-6`, 2026-09-07, alongside two modules keeping their own array of the names.
 */
import type { SpaceArea, Rung } from '../config/rights-shape.js';
export type { SpaceArea };

/** Rungs, lowest first. Each CONTAINS the one below, so "write but not read" is unrepresentable. The one list is the rights shape's. */
export { RUNGS } from '../config/rights-shape.js';
export type { Rung };

/** How a route learns which space it is acting on. See the note above — this is not cosmetic. */
export type ScopeShape = 'path' | 'iterates' | 'body' | 'resolved';

/*
 * `resolved` arrived with the Linked Data addresses (bundle-271, Q-758, r2 R1.3). The space is the one whose RDF base holds the address
 * asked for, which a renamed space's old segment, or another space's explicit `<public url>/ld/<other>/` base, makes different from the URL
 * segment. `enforceAreaRung` REFUSES such a row (no path guard may meet one: it has no space to ask); the door resolves the address and asks
 * the row's area and rung of that space (`api/linked-data.ts`, `requireResolvedRung`), `every-space-route-outside-the-api-has-auth-and-an-area-rung`
 * holds every route under `/ld` to carrying that guard, and `every-resolved-rights-row-is-a-linked-data-route` holds every such row to `/ld/`.
 */

/*
 * `body` arrived at 5.0, when the search family dropped its `/spaces/:spaceId` segment so a caller could
 * omit the space and search everything it may read. Those routes are NOT enforced by `enforceAreaRung`:
 * its loop refuses unless the rung is held in EVERY target, which is right for a named space and would
 * kill a cross-space search because some space the caller never asked about exists on the instance.
 * `requireBodyScopedSpace` owns them instead, and the row here is what makes the area and the rung
 * visible to the inventory, the docs and the audit rather than living only in a middleware argument.
 *
 * **`space` may also be a LIST** on those three routes, and the rung rule for a list is the NAMED rule,
 * not the cross-space one: one space in the list without the rung refuses the whole call. So `body` scope
 * covers two behaviours — refuse what was named, filter what was not — and which one applies is decided by
 * whether the caller named anything, never by how many they named.
 */

export interface RouteRight {
  /** Express path as registered, including the router's mount prefix. */
  route: string;
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  area: SpaceArea;
  /** The LOWEST rung that may call it. A token at or above this passes. */
  needs: Exclude<Rung, 'none'>;
  scope: ScopeShape;
  /**
   * The rungs of OTHER areas the route's act asks besides this row's (Q-364), each in the space named by `of`: `record` the space the
   * looked-up record lives in (asked inside the two-rung lookup, `findWhereTokenMayActOn`), `target` a space the caller names (a
   * save-to-space), `claim` the space of a contradiction claim whose writes a release undoes (asked in the update's filter). A refusal is
   * the door's not-found answer, except a target's (`403`). Read by `a-review-door-that-changes-another-area-asks-its-rung`, which derives
   * from the call graph which areas a door writes and fails a row that does not name them.
   */
  alsoNeeds?: readonly { area: SpaceArea; needs: Exclude<Rung, 'none'>; of: 'record' | 'target' | 'claim' }[];
}

/**
 * Ordered by area, then by route, so a diff reads as "what changed about this area" rather than as churn.
 *
 * `needs` is the lowest sufficient rung, never the intended audience: `recall` needs `read` even though
 * most callers holding it also write, because the question at the gate is "may this call happen", not "who
 * usually makes it".
 */
/**
 * ## Why seven destructive rows ask for `write` rather than `admin`
 *
 * Owner ruling, 2026-08-13, after the difference was MEASURED rather than argued. A token carrying
 * `rights.perSpace.general.knowledge = 'write'` was refused `DELETE /facts/:id` with
 * `403 Token needs 'admin' on knowledge in space 'general'` — and deleted the same record through MCP
 * `delete_fact` seconds later, because `mcp/router.ts` gates on the token's `readOnly`/`admin` FLAGS and never
 * consults the rung. One rule, two implementations, and the weaker one silently in charge.
 *
 * The ruling was to level DOWN, not up: **`write` is the right rung for deleting a single record you could have
 * created.** The rows are `/facts/:id`, `/entities/:id`, `/edges/:id`, `/chrono/:id`, the entity merge, `/bulk`,
 * and `DELETE /api/files/:spaceId`.
 *
 * **What deliberately did NOT move:**
 * - The **collection wipes** stayed `admin` for as long as they were served: `DELETE /facts` (removed),
 *   `/entities` (removed), `/edges` (removed) and `/chrono` (removed), each replaced by one tool. What answers
 *   them today is `delete_space_data` on the generic tool door `POST /api/delete_space_data`, governed by its
 *   `spaceAdmin` flag (D-41), not by this table: emptying a whole space is the space admin's act, and emptying a
 *   collection is not the same act as deleting a row.
 * - `DELETE /api/brain/spaces/:spaceId/files` (removed) was the file-META record's delete and stayed `admin`
 *   while it was served. No tool mirrored it, so lowering it would have weakened a door for parity with nothing.
 *   A file's record goes with the file, through `DELETE /api/files/:spaceId`.
 * - `schema_update` used to be listed here as the one known difference in the OTHER direction — REST
 *   asking `schema: write` while the tool demanded instance admin. Both halves have since moved and the two
 *   doors now agree: the route is `schema: admin` (the whole-map replace is the area's irreversible act) and
 *   the tool is governed by the same rung instead of by a flag. `surface-matrix.mjs` no longer reports it.
 *
 * A directory delete goes through the same `DELETE /api/files/:spaceId` row and therefore also becomes `write` —
 * it keeps its own `{confirm: true}` body requirement, which is the guard that made this acceptable.
 */
export const ROUTE_RIGHTS: readonly RouteRight[] = [
  // ── Knowledge ────────────────────────────────────────────────────────────────────────────────────────
  /*
   * NO ROW FOR THE TOOL DOOR, and it is not an omission — see `POST /api/:tool` in `NOT_AREA_SCOPED`.
   *
   * The wipe briefly had one here, as `/api/delete_space_data`. It went when the door became generic:
   * pricing one tool's path in this table and the other forty-four in `TOOL_RIGHTS` is the two-tables
   * version of the defect the generic door exists to remove.
   */
  { route: '/api/brain/recall', method: 'POST', area: 'knowledge', needs: 'read', scope: 'body' },
  { route: '/api/brain/spaces/:spaceId/traverse', method: 'POST', area: 'knowledge', needs: 'read', scope: 'path' },
  { route: '/api/brain/similar', method: 'POST', area: 'knowledge', needs: 'read', scope: 'body' },
  { route: '/api/brain/spaces/:spaceId/stats', method: 'GET', area: 'knowledge', needs: 'read', scope: 'path' },
  // Q-1050: a type's fill, newest and last changed. A knowledge read, as stats is: the body names records by id and name.
  { route: '/api/spaces/:id/entity-types/:type/stats', method: 'GET', area: 'knowledge', needs: 'read', scope: 'path' },
  // Q-750: the records as RDF, a data read that takes a view; file statements ask `files: read` per space inside the act.
  { route: '/api/brain/spaces/:spaceId/export/rdf', method: 'GET', area: 'knowledge', needs: 'read', scope: 'path' },
  // Q-757: a SPARQL query over a space or a view, by the protocol's GET and POST (a read: the POST only carries the text); file statements
  // ask `files: read` per member inside the act.
  { route: '/api/brain/spaces/:spaceId/sparql', method: 'GET', area: 'knowledge', needs: 'read', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/sparql', method: 'POST', area: 'knowledge', needs: 'read', scope: 'path' },
  // Q-761: a SPARQL Update on one space (a write; the schema rung is never asked, so never implied); a view id is no space a write row takes.
  { route: '/api/brain/spaces/:spaceId/sparql/update', method: 'POST', area: 'knowledge', needs: 'write', scope: 'path' },
  // The twin of `space_rdf_rebuild` (Q-764): it rewrites what every query of the space reads, so the rung of the other rebuilds.
  { route: '/api/brain/spaces/:spaceId/rdf-index/rebuild', method: 'POST', area: 'knowledge', needs: 'admin', scope: 'path' },
  // Q-758: a Linked Data address, the twin of the export it is a name in: knowledge read on the space whose BASE holds the address
  // (`resolved`, never the URL segment, DEC-2); a file's address asks `files: read` as well inside the door, as the export does.
  { route: '/ld/:spaceId/:kind/:id', method: 'GET', area: 'knowledge', needs: 'read', scope: 'resolved' },
  { route: '/ld/:spaceId/file/*path', method: 'GET', area: 'knowledge', needs: 'read', scope: 'resolved' },
  { route: '/ld/:spaceId/agent/:id', method: 'GET', area: 'knowledge', needs: 'read', scope: 'resolved' },
  // S3b: the base root, the graph the records export describes, read like the export.
  { route: '/ld/:spaceId', method: 'GET', area: 'knowledge', needs: 'read', scope: 'resolved' },
  // Q-753: an RDF document into the space as ordinary writes, `save_bulk`'s rung; a dry run and the status answer which ids are stored and
  // which values break the schema, so they ask the same rung (amendment A10).
  { route: '/api/brain/spaces/:spaceId/import/rdf', method: 'POST', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/import/rdf/:importId', method: 'GET', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/events', method: 'GET', area: 'knowledge', needs: 'read', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/events/ticket', method: 'POST', area: 'knowledge', needs: 'read', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/facts', method: 'POST', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/facts/:id', method: 'PATCH', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/facts/:id', method: 'DELETE', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/entities', method: 'POST', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/entities/:id', method: 'PATCH', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/entities/:id', method: 'DELETE', area: 'knowledge', needs: 'write', scope: 'path' },
  // `F-17`: what a cascade delete WOULD remove. `read`, not `write` — it answers the same question the 409
  // already answers for anyone who tried the delete, and a preview needing write rights would be visible
  // only to somebody who could already delete.
  { route: '/api/brain/spaces/:spaceId/entities/:id/cascade-preview', method: 'GET', area: 'knowledge', needs: 'read', scope: 'path' },
  // A merge DESTROYS one of the two records, so it is admin even though each half looks like an edit.
  { route: '/api/brain/spaces/:spaceId/entities/:survivorId/merge/:absorbedId', method: 'POST', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/edges', method: 'POST', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/edges/:id', method: 'PATCH', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/edges/:id', method: 'DELETE', area: 'knowledge', needs: 'write', scope: 'path' },
  // Links, and `knowledge` is not a filing choice: a link between a FILE and an entity is still knowledge,
  // so a token with file rights alone must not create one. Owner's ruling `P-28`, 2026-09-02.
  { route: '/api/brain/spaces/:spaceId/links', method: 'POST', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/links/:id', method: 'DELETE', area: 'knowledge', needs: 'write', scope: 'path' },
  // A VIEW of one space's data — who wrote its legacy link arrays — so it is area-scoped like the two above
  // and takes the lowest rung. Read before converting; `F-25`.
  { route: '/api/brain/spaces/:spaceId/chrono', method: 'POST', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/chrono/:id', method: 'PATCH', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/chrono/:id', method: 'DELETE', area: 'knowledge', needs: 'write', scope: 'path' },
  // `bulk` can create OR delete, so it takes the higher rung of what it can do rather than of what it is
  // usually used for. A bulk endpoint gated at `write` is a delete endpoint with a friendly name.
  { route: '/api/brain/spaces/:spaceId/bulk', method: 'POST', area: 'knowledge', needs: 'write', scope: 'path' },
  // `ingest` creates records and deletes nothing, so `write`. Its transcripts are FILES: they are written only for
  // a token that also holds `files: write` (checked in `beginIngest`), never through this row alone.
  { route: '/api/brain/spaces/:spaceId/ingest', method: 'POST', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/ingest/:runId', method: 'GET', area: 'knowledge', needs: 'read', scope: 'path' },
  // COLLECTION-level deletes. Every one of these empties a whole record type in the space, and not one was
  // in the first draft of this list — the gate found them. They are the single most destructive thing in the
  // area and would have been the least governed.

  // ── Files ────────────────────────────────────────────────────────────────────────────────────────────
  { route: '/api/files/:spaceId', method: 'GET', area: 'files', needs: 'read', scope: 'path' },
  { route: '/api/files/:spaceId', method: 'POST', area: 'files', needs: 'write', scope: 'path' },
  { route: '/api/files/:spaceId/upload-status', method: 'GET', area: 'files', needs: 'read', scope: 'path' },
  // The client file change feed (bundle-255): read rights on files, as the listing has. A view id passes the rights (a files read takes a view) and is
  // answered as an unknown space by the handler (`fileChangesSpaceRefusal`): one cursor is one space's stream.
  { route: '/api/files/:spaceId/changes', method: 'GET', area: 'files', needs: 'read', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/files/extract', method: 'GET', area: 'files', needs: 'read', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/embedding-queue/media', method: 'GET', area: 'files', needs: 'read', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/embedding-queue/media/retry-failed', method: 'POST', area: 'files', needs: 'write', scope: 'path' },
  // The RECORD half of the queue is `knowledge`, not `files`: it reports on facts, entities, edges and chrono.
  // A files-only token can read the media queue and must not read a listing of knowledge record ids.
  { route: '/api/brain/spaces/:spaceId/embedding-queue/records', method: 'GET', area: 'knowledge', needs: 'read', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/embedding-queue/records/retry', method: 'POST', area: 'knowledge', needs: 'write', scope: 'path' },
  // Review's forks (bundle-81): the list is a view of the space's records of the four kinds that fork, so a reader may see it; the resolve rewrites one record and deletes another, so it is a write.
  { route: '/api/brain/spaces/:spaceId/forks', method: 'GET', area: 'knowledge', needs: 'read', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/forks/:forkId/resolve', method: 'POST', area: 'knowledge', needs: 'write', scope: 'path' },
  // The whole cloud (Q-1070): every entity and every edge between two of them, the filter door's answer in a compact spelling, so it is read as that door reads them.
  { route: '/api/brain/spaces/:spaceId/graph-cloud', method: 'GET', area: 'knowledge', needs: 'read', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/files', method: 'PATCH', area: 'files', needs: 'write', scope: 'path' },
  { route: '/api/files/:spaceId/mkdir', method: 'POST', area: 'files', needs: 'write', scope: 'path' },
  // These three were UNGOVERNED, and invisible to `every-space-route-has-an-area` because the gate strips block
  // comments before scanning and a region of `api/files.ts` was being swallowed with them — so the routes were
  // never discovered and never demanded a row. Editing that file elsewhere shifted the swallowed region and all
  // three appeared at once.
  //
  // `DELETE` is `write`, for a file and for a directory alike (the row below): a directory delete takes the tree with it,
  // and `confirm: true` is the guard that made that rung acceptable — on this route and on the `delete_file` tool, which takes the
  // same `confirm`, so the two doors price the same act the same. `PATCH` (move/rename) and `retry_embed_file` (re-queues a
  // file's embedding) are `write`.
  { route: '/api/files/:spaceId', method: 'DELETE', area: 'files', needs: 'write', scope: 'path' },
  { route: '/api/files/:spaceId', method: 'PATCH', area: 'files', needs: 'write', scope: 'path' },
  { route: '/api/files/:spaceId/retry_embedding', method: 'POST', area: 'files', needs: 'write', scope: 'path' },

  // ── Schema ───────────────────────────────────────────────────────────────────────────────────────────
  /*
   * THE WHOLE-MAP REPLACE, and it is the `schema` area's `admin` rung.
   *
   * Owner, 2026-09-08, agreeing the mapping: one call rewrites every type definition in the space, and
   * `typeSchemasMode: "replace"` is how a deletion is expressed — so this is the area's irreversible
   * operation, which is what the rung's help text describes. Editing ONE type stays `write` on the
   * granular routes below. An operator can hold that distinction without reading anything.
   *
   * Before this it read `write`, and nothing in the area needed `admin` at all — the rights panel rendered
   * a fourth rung that granted nothing anywhere.
   */
  { route: '/api/spaces/:id/schema', method: 'PUT', area: 'schema', needs: 'admin', scope: 'path' },
  { route: '/api/spaces/:id/meta', method: 'GET', area: 'schema', needs: 'read', scope: 'path' },
  { route: '/api/spaces/:id/schema-layers', method: 'GET', area: 'schema', needs: 'read', scope: 'path' },
  // Q-742: the space's schema versions, read like its meta.
  { route: '/api/spaces/:id/schema-versions', method: 'GET', area: 'schema', needs: 'read', scope: 'path' },
  // Q-751: the schema as OWL and SHACL, read like its meta (a view has no schema of its own).
  { route: '/api/spaces/:id/schema-rdf', method: 'GET', area: 'schema', needs: 'read', scope: 'path' },
  // Q-758: a schema version's and a vocabulary term's Linked Data address, the twins of the schema export, on the space whose base holds it.
  { route: '/ld/:spaceId/schema/:fp', method: 'GET', area: 'schema', needs: 'read', scope: 'resolved' },
  { route: '/ld/:spaceId/vocab/*path', method: 'GET', area: 'schema', needs: 'read', scope: 'resolved' },
  // Q-758 (S3b): the ontology and a SHACL shape the schema export writes, read like the schema export.
  { route: '/ld/:spaceId/schema', method: 'GET', area: 'schema', needs: 'read', scope: 'resolved' },
  { route: '/ld/:spaceId/schema/shape/*path', method: 'GET', area: 'schema', needs: 'read', scope: 'resolved' },
  // Q-754: the schema built from an RDF file, a dry run too (as amendment A10 prices the data import's dry run); the settings write's field
  // rungs raise a file with rules to `admin`.
  { route: '/api/spaces/:id/schema-rdf', method: 'POST', area: 'schema', needs: 'write', scope: 'path' },
  { route: '/api/spaces/:id/network-precedence', method: 'PUT', area: 'schema', needs: 'admin', scope: 'path' },
  // `PATCH /api/spaces/:id` and `DELETE /api/spaces/:id` used to sit here as `schema` rows. They are not
  // views of one area's data, so they moved to `NOT_AREA_SCOPED` below with their reasons.
  // All three verbs on the type-schema path, not just the one somebody needed at the time. Read is `read`;
  // both mutations are `write`, matching each other rather than differing by which was written first.
  { route: '/api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName', method: 'GET', area: 'schema', needs: 'read', scope: 'path' },
  { route: '/api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName', method: 'PUT', area: 'schema', needs: 'write', scope: 'path' },
  { route: '/api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName', method: 'DELETE', area: 'schema', needs: 'write', scope: 'path' },
  { route: '/api/spaces/:id/validate-schema', method: 'POST', area: 'schema', needs: 'read', scope: 'path' },
  { route: '/api/spaces/:id/completeness', method: 'GET', area: 'schema', needs: 'read', scope: 'path' },
  /*
   * REBUILDING AND RE-EMBEDDING ARE `knowledge`, NOT `schema`, and the four rows below moved together.
   *
   * None of them reads or writes a type definition. They rewrite the indexes and the vectors that recall
   * searches, and while a rebuild runs, recall returns nothing — so the area whose data changes is
   * `knowledge`, and the operator who should be able to run one is the operator who owns that data.
   *
   * They sat under `schema` because they are registered on the spaces router, which is a fact about the URL
   * and not about what they touch.
   */
  { route: '/api/spaces/:id/rebuild-indexes', method: 'POST', area: 'knowledge', needs: 'admin', scope: 'path' },
  // Registered onto `spacesRouter` from `spaces-reembed.ts` rather than declared in `spaces.ts`, which is
  // exactly why it went unclassified: a sweep of the router FILE cannot see a route another file attaches to
  // the same router. A backfill queues a job for every vectorless record in the space — an unbounded amount of
  // model work from one call — so it sits with `rebuild-indexes` at `admin` rather than with the `write` mutations.
  { route: '/api/spaces/:id/reembed', method: 'POST', area: 'knowledge', needs: 'admin', scope: 'path' },
  /*
   * A SCHEMA CONVERSION AND THE RECORDS IT COULD NOT CONVERT are `knowledge`, not `schema` (Q-746, Q-919): they change no type definition, they
   * read and rewrite the space's records, and a start reaches every peer through the new versions. Registered from `spaces-schema-convert.ts` and
   * `spaces-unconverted.ts` onto `/api/spaces`, so a sweep of `spaces.ts` cannot see them.
   *
   * The start is `admin` beside reembed and rebuild-indexes (an unbounded rewrite from one call); the act also asks the space's admin right, which
   * no rung can say. The reads are `read`, and the two dismissals `write`: they change a record of this instance's own review list, never a record.
   */
  { route: '/api/spaces/:id/schema-convert', method: 'POST', area: 'knowledge', needs: 'admin', scope: 'path' },
  { route: '/api/spaces/:id/schema-convert', method: 'GET', area: 'knowledge', needs: 'read', scope: 'path' },
  { route: '/api/spaces/:id/schema-convert/items', method: 'GET', area: 'knowledge', needs: 'read', scope: 'path' },
  { route: '/api/spaces/:id/schema-convert/items/:itemId/dismiss', method: 'POST', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/spaces/:id/schema-convert/items/dismiss', method: 'POST', area: 'knowledge', needs: 'write', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/reindex', method: 'POST', area: 'knowledge', needs: 'admin', scope: 'path' },
  { route: '/api/brain/spaces/:spaceId/reindex-status', method: 'GET', area: 'knowledge', needs: 'read', scope: 'path' },

  // ── Data quality — every one of these is `iterates` ───────────────────────────────────────────────────
  // These take no space. They walk the token's accessible spaces and resolve the space from the record, so
  // the gate is the ITERATION SET: narrow the loop to spaces holding `needs`, do not gate the call.
  // ── Networks (F-34) ─────────────────────────────────────────────────────────────────────────────────
  // A network carries several spaces, so the handler checks the rung on EVERY one (`auth/network-rights.ts`).
  // Leaving is `write` for a token's own membership and `admin` for anyone's — the row names the lowest.
  // Every verb on these two paths is governed, because an exemption is a claim about a whole PATH: the list and
  // one network are read at `read`, creating and leaving at `write`, the shared settings at `admin`.
  { route: '/api/networks', method: 'GET', area: 'networks', needs: 'read', scope: 'iterates' },
  { route: '/api/networks', method: 'POST', area: 'networks', needs: 'write', scope: 'iterates' },
  { route: '/api/networks/:id', method: 'GET', area: 'networks', needs: 'read', scope: 'iterates' },
  { route: '/api/networks/:id', method: 'PATCH', area: 'networks', needs: 'admin', scope: 'iterates' },
  { route: '/api/networks/:id', method: 'DELETE', area: 'networks', needs: 'write', scope: 'iterates' },
  { route: '/api/networks/:id/spaces', method: 'POST', area: 'networks', needs: 'write', scope: 'iterates' },
  { route: '/api/networks/:id/pending-spaces', method: 'POST', area: 'networks', needs: 'write', scope: 'iterates' },
  // Joining a REMOTE network (F-34.1): `write` on every existing space it maps to; creating one needs `createSpaces`
  // and a floor of `write` too. Checked between the handshake's apply and finalize, in `networkJoinRefusal`.
  { route: '/api/networks/join-remote', method: 'POST', area: 'networks', needs: 'write', scope: 'iterates' },
  { route: '/api/networks/join-by-key', method: 'POST', area: 'networks', needs: 'write', scope: 'iterates' },
  { route: '/api/duplicates', method: 'GET', area: 'dataQuality', needs: 'read', scope: 'iterates' },
  { route: '/api/duplicates/scan', method: 'POST', area: 'dataQuality', needs: 'write', scope: 'iterates' },
  // The review doors that change ANOTHER area carry it in `alsoNeeds` (Q-364): the row's own area is the queue's, the
  // second rung is asked by the act (`server/src/review/*-acts.ts`), and a refusal is the door's not-found answer. A merge
  // deletes a knowledge record (the rung the entity merge and `graph_merge` need, `Q-304`); a contradiction resolve draws
  // an edge and marks a record, and a dismiss or reopen undoes a claim's edge and mark; a conflict resolve deletes, moves
  // and places files, and a save-to-space writes a file in its TARGET too (`403` there, the space the caller named).
  { route: '/api/duplicates/:id/merge', method: 'POST', area: 'dataQuality', needs: 'write', scope: 'iterates',
    alsoNeeds: [{ area: 'knowledge', needs: 'write', of: 'record' }] },
  { route: '/api/duplicates/:id/dismiss', method: 'POST', area: 'dataQuality', needs: 'write', scope: 'iterates' },
  { route: '/api/duplicates/:id/reopen', method: 'POST', area: 'dataQuality', needs: 'write', scope: 'iterates' },
  { route: '/api/contradictions', method: 'GET', area: 'dataQuality', needs: 'read', scope: 'iterates' },
  { route: '/api/contradictions/scan', method: 'POST', area: 'dataQuality', needs: 'write', scope: 'iterates' },
  { route: '/api/contradictions/:id/resolve', method: 'POST', area: 'dataQuality', needs: 'write', scope: 'iterates',
    alsoNeeds: [{ area: 'knowledge', needs: 'write', of: 'record' }] },
  { route: '/api/contradictions/:id/dismiss', method: 'POST', area: 'dataQuality', needs: 'write', scope: 'iterates',
    alsoNeeds: [{ area: 'knowledge', needs: 'write', of: 'claim' }] },
  { route: '/api/contradictions/:id/reopen', method: 'POST', area: 'dataQuality', needs: 'write', scope: 'iterates',
    alsoNeeds: [{ area: 'knowledge', needs: 'write', of: 'claim' }] },
  { route: '/api/conflicts', method: 'GET', area: 'dataQuality', needs: 'read', scope: 'iterates' },
  { route: '/api/conflicts/:id', method: 'GET', area: 'dataQuality', needs: 'read', scope: 'iterates' },
  { route: '/api/conflicts/:id/resolve', method: 'POST', area: 'dataQuality', needs: 'write', scope: 'iterates',
    alsoNeeds: [{ area: 'files', needs: 'write', of: 'record' }, { area: 'files', needs: 'write', of: 'target' }] },
  { route: '/api/conflicts/bulk-resolve', method: 'POST', area: 'dataQuality', needs: 'write', scope: 'iterates',
    alsoNeeds: [{ area: 'files', needs: 'write', of: 'record' }, { area: 'files', needs: 'write', of: 'target' }] },
  { route: '/api/conflicts/link-violations', method: 'GET', area: 'dataQuality', needs: 'read', scope: 'iterates' },
  { route: '/api/conflicts/link-violations', method: 'DELETE', area: 'dataQuality', needs: 'write', scope: 'iterates' },
  { route: '/api/conflicts/link-violations/:id', method: 'DELETE', area: 'dataQuality', needs: 'write', scope: 'iterates' },
  // `POST /api/conflicts/seed` used to sit here as `dataQuality` / `admin`. It moved to `NOT_AREA_SCOPED`
  // below rather than down to a reachable rung -- see the row there for why.
];

/**
 * Routes that carry a space but are governed by something OTHER than the four areas, listed so the gate can
 * tell "deliberately elsewhere" from "nobody looked at it".
 *
 * An empty exemption list would be the honest default; this one is not empty, so each entry says why.
 */

/**
 * What an MCP tool needs, in the same vocabulary the routes use.
 *
 * ## Why this table exists at all
 *
 * MCP gated on two BOOLEANS — `readOnly` and `admin` — while REST enforced a per-space, per-area rung. Same
 * store, same policy, two enforcement models, and the weaker one was reachable: a token whose matrix said
 * `knowledge: write` was refused `DELETE /facts/:id` over REST with a 403 and allowed the identical
 * delete through `delete_fact`. That was measured against a running instance, not reasoned about.
 *
 * ## Why it is generated from ROUTE_RIGHTS rather than written
 *
 * A second hand-written copy of one rule is the defect this repo produces most. Every row below was DERIVED
 * from the `ROUTE_RIGHTS` entry of the route that tool mirrors, using the capability map in
 * `scripts/surface-matrix.mjs`, and `mcp-tool-rights.test.js` re-derives it and fails if the two disagree.
 * So a rung changed on a route moves its tool in the same commit, or the gate goes red.
 *
 * A tool ABSENT from this table is not governed by a per-space rung: a flag on the tool decides it — `admin`
 * against `instanceAdmin`, `createsSpaces` against the createSpaces right (`save_space`, Q-134), `spaceAdmin`
 * against administering the named space (`space_rename`, `delete_space_data`) — or it reaches nothing a rung
 * governs (`list_spaces`, `list_tokens`, `network_peers`, `network_sync`, `help`).
 */
export interface ToolRight {
  tool: string;
  area: SpaceArea;
  needs: Rung;
}

export const TOOL_RIGHTS: readonly ToolRight[] = [
  { tool: 'save_fact', area: 'knowledge', needs: 'write' },
  { tool: 'update_fact', area: 'knowledge', needs: 'write' },
  { tool: 'delete_fact', area: 'knowledge', needs: 'write' },
  { tool: 'save_entity', area: 'knowledge', needs: 'write' },
  { tool: 'update_entity', area: 'knowledge', needs: 'write' },
  { tool: 'delete_entity', area: 'knowledge', needs: 'write' },
  { tool: 'delete_entity_preview', area: 'knowledge', needs: 'read' },
  { tool: 'graph_merge', area: 'knowledge', needs: 'write' },
  { tool: 'save_edge', area: 'knowledge', needs: 'write' },
  { tool: 'update_edge', area: 'knowledge', needs: 'write' },
  { tool: 'delete_edge', area: 'knowledge', needs: 'write' },
  { tool: 'save_link', area: 'knowledge', needs: 'write' },
  { tool: 'delete_link', area: 'knowledge', needs: 'write' },
  // Reads who wrote a space's legacy link arrays — a view of that space's data, so the same area as the two
  // above at the lowest rung, matching its REST twin's `ROUTE_RIGHTS` row.
  { tool: 'save_chrono', area: 'knowledge', needs: 'write' },
  { tool: 'update_chrono', area: 'knowledge', needs: 'write' },
  { tool: 'delete_chrono', area: 'knowledge', needs: 'write' },
  { tool: 'recall', area: 'knowledge', needs: 'read' },
  { tool: 'filter', area: 'knowledge', needs: 'read' },
  { tool: 'similar', area: 'knowledge', needs: 'read' },
  // The rung that produced the spill. Named here so the tool is priced; the act checks it against the spill's
  // stored member spaces, because a spill names no space for the dispatcher to check (Q-92).
  { tool: 'read_spill', area: 'knowledge', needs: 'read' },
  { tool: 'graph_traverse', area: 'knowledge', needs: 'read' },
  { tool: 'save_bulk', area: 'knowledge', needs: 'write' },
  { tool: 'ingest', area: 'knowledge', needs: 'write' },
  { tool: 'ingest_status', area: 'knowledge', needs: 'read' },
  { tool: 'space_stats', area: 'knowledge', needs: 'read' },
  // Q-1051: the twin of `GET /api/spaces/:id/entity-types/:type/stats`, the same rung.
  { tool: 'entity_type_stats', area: 'knowledge', needs: 'read' },
  { tool: 'space_reindex', area: 'knowledge', needs: 'admin' },
  // The SPARQL triple index's rebuild rewrites what every query of the space reads (Q-764), so the rung of the other rebuilds; its status
  // says only how a query is answered.
  { tool: 'space_rdf_rebuild', area: 'knowledge', needs: 'admin' },
  { tool: 'space_rdf_index', area: 'knowledge', needs: 'read' },
  // The BACKFILL, priced with its route rather than with the other `write` mutations: it rewrites what
  // recall can find, and the route has sat at `knowledge: admin` beside `rebuild-indexes` since 4.4.
  { tool: 'space_reembed', area: 'knowledge', needs: 'admin' },
  // The conversion and the records it could not convert, priced with their routes (Q-746, Q-919): the start `admin` (and the act asks the
  // space's admin right), the two reads `read`, the two dismissals `write`.
  { tool: 'space_schema_convert', area: 'knowledge', needs: 'admin' },
  { tool: 'space_schema_conversion', area: 'knowledge', needs: 'read' },
  { tool: 'list_unconverted', area: 'knowledge', needs: 'read' },
  { tool: 'dismiss_unconverted', area: 'knowledge', needs: 'write' },
  { tool: 'dismiss_unconverted_shown', area: 'knowledge', needs: 'write' },
  { tool: 'list_embed_jobs', area: 'knowledge', needs: 'read' },
  { tool: 'retry_embed_record', area: 'knowledge', needs: 'write' },
  { tool: 'list_forks', area: 'knowledge', needs: 'read' },
  { tool: 'resolve_fork', area: 'knowledge', needs: 'write' },
  { tool: 'retry_embed_media', area: 'files', needs: 'write' },
  { tool: 'read_file', area: 'files', needs: 'read' },
  { tool: 'write_file', area: 'files', needs: 'write' },
  { tool: 'delete_file', area: 'files', needs: 'write' },
  { tool: 'move_file', area: 'files', needs: 'write' },
  { tool: 'list_dir', area: 'files', needs: 'read' },
  { tool: 'file_changes', area: 'files', needs: 'read' },
  { tool: 'create_dir', area: 'files', needs: 'write' },
  { tool: 'retry_embed_file', area: 'files', needs: 'write' },
  { tool: 'update_file_meta', area: 'files', needs: 'write' },
  { tool: 'space_meta', area: 'schema', needs: 'read' },
  { tool: 'schema_update', area: 'schema', needs: 'admin' },
  // F-46: the live check, the `read` rung of its REST twin (`POST .../validate-schema`). A stored value in its answer needs
  // `knowledge: read` besides, and is withheld otherwise (`spaces/schema-validate-door.ts`), on both doors.
  { tool: 'schema_validate', area: 'schema', needs: 'read' },
  { tool: 'space_schema_layers', area: 'schema', needs: 'read' },
  { tool: 'space_schema_versions', area: 'schema', needs: 'read' },
  { tool: 'space_schema_rdf', area: 'schema', needs: 'read' },
  // Q-754: its REST twin's row, a dry run too.
  { tool: 'import_schema_rdf', area: 'schema', needs: 'write' },
  // Q-750: its REST twin's row; file statements ask `files: read` per space inside the act.
  { tool: 'export_rdf', area: 'knowledge', needs: 'read' },
  // Q-757: its REST twin's rows.
  { tool: 'sparql_query', area: 'knowledge', needs: 'read' },
  // Q-761: its REST twin's row.
  { tool: 'sparql_update', area: 'knowledge', needs: 'write' },
  // Q-753: their REST twins' rows.
  { tool: 'import_rdf', area: 'knowledge', needs: 'write' },
  { tool: 'import_rdf_status', area: 'knowledge', needs: 'write' },
  { tool: 'space_set_network_precedence', area: 'schema', needs: 'admin' },
  // Governed by a rung from the moment it stopped being an instance-admin tool. `admin: true` exempts a tool
  // from this inventory because an instance-level capability has no space to scope to; `spaceAdmin: true` is
  // the opposite claim — the space IS the subject — so the area check applies like any other space-scoped
  // tool, on top of the four-area administrator check the dispatcher makes.
  //
  // `schema: write` to match `schema_update` beside it and the meta half of `PATCH /api/spaces/:id`:
  // label and purpose are space meta, and meta is the schema area throughout this inventory.
  { tool: 'update_space', area: 'schema', needs: 'write' },
];

/**
 * Routes deliberately outside the four DATA areas — and the runtime reads THIS list, not just the gate.
 *
 * ## Why that sentence is the whole point
 *
 * For five releases this list was read by exactly one thing: the build-time gate. `enforceAreaRung` knew only
 * `ROUTE_RIGHTS`, so a route on this list and a route nobody had classified were the SAME event at runtime —
 * both logged
 *
 *     Space rights: no inventory entry for 'GET /api/brain/spaces/:spaceId/activity'
 *       — reach enforced, area not. Add it to ROUTE_RIGHTS; misses become refusals once the log is clean.
 *
 * on every single request. The canary operator read that off their pod's stdout on 2026-08-20 and reported it,
 * correctly, as two routes in the rights subsystem that are reach-enforced but not area-enforced.
 *
 * Two things were wrong, and the second is worse than the first:
 *
 * 1. **The advice was wrong for these routes.** Following it — adding them to `ROUTE_RIGHTS` — would area-scope
 *    a route the design says is not area-scoped, which is the opposite of the decision recorded in each `why`.
 * 2. **"Once the log is clean" was UNREACHABLE.** The plan the message states is to flip a miss from allow to
 *    refuse when nothing warns any more. These four could never stop warning, so the log could never be clean,
 *    so the flip could never happen — and if somebody had made it happen anyway, four routes that worked
 *    yesterday would answer 403. A deferred safety improvement that its own log message makes unreachable is
 *    indistinguishable from one nobody got round to.
 *
 * This repo's signature defect, exactly: one rule, two implementations, and the weaker one wins silently. The
 * fix is that both readers now resolve through `rungFor` in `required-rung.ts`, so an exemption is a THIRD
 * answer rather than an absence dressed as one.
 *
 * ## The list carries no METHOD, and that is deliberate
 *
 * `ROUTE_RIGHTS` keys on method + path because `GET` and `DELETE` on one path need different rungs. An
 * exemption is a statement about the ROUTE — "this is not a view of the space's data" — which is true of every
 * verb on it. `every-space-route-has-an-area.test.js` has always matched exemptions path-only; the runtime now
 * matches the same way, and a gate below asserts the two agree rather than trusting that they do.
 */
export const NOT_AREA_SCOPED: readonly { route: string; why: string }[] = [

  /*
   * THE NETWORKS ROUTER, beyond the space-membership acts (`F-34`). A network is shared across spaces and
   * instances; these act on the network as a whole — its peers, its topology, its votes, its sync — so they stay
   * instance-admin and the Networks column does not reach them. The five that DO govern a space's membership are
   * in `ROUTE_RIGHTS` above.
   */
  { route: '/api/networks/:id/join', why: 'called by a JOINING PEER presenting an invite key, not by a local token acting on its spaces — the peer protocol, instance-admin' },
  { route: '/api/networks/:id/invite', why: 'mints the invite key another instance joins with: an act on the network as a whole, decided in the handler by `networkInviteRefusal` — instance admin, or a token that administers EVERY space the network carries (F-37); no single area rung expresses that' },
  { route: '/api/networks/:id/fork', why: 'creates a new network from an existing one\'s topology: a network-wide act — instance-admin' },
  { route: '/api/networks/:id/members', why: 'adds a peer INSTANCE to the network: who this instance trusts, not which spaces are shared — instance-admin' },
  { route: '/api/networks/:id/members/:instanceId', why: 'removes a peer INSTANCE: the instance\'s trust relationships — instance-admin' },
  { route: '/api/networks/:id/introductions/:instanceId/accept', why: 'accepts a peer INSTANCE a voted network\'s roster proposed (Q-154): who this instance trusts, not which spaces are shared — instance-admin' },
  { route: '/api/networks/:id/members/:instanceId/signing-key', why: 'a peer\'s vote-signing key: the network\'s trust, not a space\'s data — instance-admin' },
  { route: '/api/networks/:id/reparent-self', why: 'braintree topology: where this instance sits in the tree — instance-admin' },
  { route: '/api/networks/:id/members/:instanceId/adopt', why: 'braintree topology — instance-admin' },
  { route: '/api/networks/:id/members/:instanceId/revert-parent', why: 'braintree topology — instance-admin' },
  { route: '/api/networks/:id/votes', why: 'the network\'s governance rounds: an instance votes, not a space — instance-admin' },
  { route: '/api/networks/:id/votes/:roundId', why: 'casting this instance\'s vote in a round — instance-admin' },
  { route: '/api/networks/:id/vote-outcomes', why: 'how the network\'s governance rounds ended on this instance: the network\'s decisions, not a view of any space\'s data — instance-admin, like the open rounds' },
  { route: '/api/networks/:id/sync', why: 'starting a sync cycle is instance operations (it spends the instance\'s bandwidth and every peer\'s), not a view of a space — instance-admin, like MCP network_sync' },
  { route: '/api/networks/peers/:peerId/sync', why: 'syncing with one peer: instance operations — instance-admin' },
  { route: '/api/networks/:id/sync-history', why: 'the instance\'s sync telemetry for a network, not a view of any space\'s data — instance-admin' },
  { route: '/api/networks/:id/reread', why: 'the operator\'s full re-read of a network from its members: a debt of this instance\'s sync with the network, not a view of any space\'s data, and it can bring back records peers deleted (D-20) - instance-admin with the second factor, like MCP network_reread' },
  { route: '/api/networks/:id/change-notes', why: 'notes an operator sent down a network or received from above: the network\'s correspondence, not a view of any space\'s data — instance-admin, like MCP network_change_notes' },

  /*
   * THE TOOL DOOR, and this row is the one most worth reading before deciding it looks like a hole.
   *
   * `POST /api/:tool` serves every tool there is, so there is no single area or rung to price it at: each
   * tool's requirement is its own `TOOL_RIGHTS` row, and `callTool` enforces it per named space — including
   * the `spaceAdmin` grant, which this table cannot express at all.
   *
   * Giving it a row here would be strictly worse than none. One area and one rung for forty-five
   * capabilities is either too weak for the wipe or too strong for a read, and whichever way it went the
   * middleware would answer BEFORE the per-tool check and hide it. `TOOL_RIGHTS` is the table, and it is
   * now the only one, for both doors.
   */
  { route: '/api/:tool', why: 'the generic tool door. Every tool is priced in `TOOL_RIGHTS` and enforced '
    + 'per call by `callTool`, which is what both doors dispatch through. A single area/rung row here '
    + 'would govern forty-five different capabilities with one number, and would run first. '
    + 'Space admin may empty a networked space too (owner, 2026-10-15, D-41): the network\'s own rules decide whether the '
    + 'wipe acts at once, and a member that does not want to be emptied leaves the network — `delete_space_data` is '
    + 'governed by its `spaceAdmin` flag, the one rights decision for both tool doors.' },

  /*
   * THE SPACE'S SETTINGS AND ITS DESTRUCTION. Neither is a view of one area's data.
   *
   * `PATCH /api/spaces/:id` carried a `schema` / `write` row, on the reasoning that a space's meta is the
   * schema area. Most of its body never was: the storage quota, the four media-analysis levels, the
   * duplicate rules, the record lifetime, the face-descriptor width. It is the space's settings door, and
   * it demands Space-admin — a column in the approved design, and not one of the four DATA areas.
   *
   * Owner, 2026-09-08: *"PATCH sounds like it should be space admin"*. The guard does not change, so no
   * caller sees anything different; what was wrong was a row promising a rung that could never open it.
   *
   * A generalised rule was proposed for routes like this — the row names the highest rung any field in the
   * body can demand — and was rejected as *"complicated and prone to errors"*. It is not here. Governing
   * the individual FIELDS by area is separate work (`D-4`) and does not need this row to be a lie meanwhile.
   *
   * `DELETE` is on the same path and needs no argument: destroying a space destroys all four areas at once,
   * and it is instance-admin.
   */
  /*
   * THE FILE-STAMP REPORT. It reads a space's file rows, and it is still not a view of one area's data: it names peer
   * instances and spends this instance's credentials on every peer that holds the space, so the standing it needs is the
   * instance's, as the manual network sync's is. A `files` row would area-scope what the design says is not, and let a
   * token holding that rung on the space reach every peer the instance trusts.
   */
  {
    route: '/api/spaces/:id/file-stamp-report',
    why: 'Reports which files a peer\'s feed says another instance created first. It names peer instances and spends this '
       + 'instance\'s credentials on each peer holding the space (like the manual network sync): instance-admin, not an '
       + 'area rung. The MCP tool `file_stamp_report` is instance-admin by its `admin` flag, so it has no TOOL_RIGHTS row.',
  },
  {
    route: '/api/spaces/:id',
    why: 'The space SETTINGS route (PATCH) and its deletion. Settings are Space-admin, which is not one of '
       + 'the four data areas; deleting the space destroys all four at once and is instance-admin. Neither '
       + 'is a view of one area\'s data, so neither takes an area rung. Governing PATCH per FIELD by area '
       + 'is D-4 and is separate.',
  },
  /*
   * A TEST SEEDING ROUTE, and it stays instance-admin.
   *
   * It inserts a conflict record directly -- a document that no product path creates, because a real
   * conflict is written by the sync engine when two instances disagree about a file. There is no operator
   * task this route serves, so there is no rung that ought to reach it.
   *
   * It carried `dataQuality` / `admin` and `requireAdmin`, which is the mismatch this file's gate exists to
   * report: a row advertising a rung that the guard never consults. The two ways out were to drop the guard
   * to the rung or to say what the route is. Dropping the guard would have widened a route whose only
   * caller is a test, and the row's own comment already said as much -- *"a seed route exists for tests"* --
   * so the row was the part that was wrong, not the guard.
   *
   * The sibling sweeps went the other way in the same change: `duplicates/scan` and `contradictions/scan`
   * ARE operator tasks, they already narrow their loops to spaces holding `dataQuality: write`, and only
   * the admin demand in front of them made their rows unreachable.
   */
  {
    route: '/api/conflicts/seed',
    why: 'Inserts a conflict record directly, which no product path does — a real conflict is written by the '
       + 'sync engine. It exists for tests and is instance-admin: there is no operator task it serves, so '
       + 'there is no area rung that should reach it.',
  },
  {
    route: '/api/spaces/:id/rename',
    why: 'Renaming a space is Space-admin, which is a column in the approved design but not one of the four '
       + 'DATA areas this inventory covers. It moves with the Space-admin work, not with these.',
  },
  {
    route: '/api/brain/spaces/:spaceId/token-access',
    why: 'Lists which tokens reach this space — the same AUTH read as the spaces-router copy above, and '
       + 'governed by Space-admin rather than by any of the four data areas.',
  },
  {
    route: '/api/brain/spaces/:spaceId/activity',
    why: 'Per-space usage counters, served from the admin activity surface. Instance-level observability '
       + 'that happens to be keyed by space, not a view of the space\'s data.',
  },
  {
    route: '/api/spaces',
    why: 'The collection, not a space. GET lists which spaces a token reaches; POST creates one, governed by '
       + 'the instance-level `createSpaces` right (`requireCreateSpacesMfa`, Q-134). Neither is a view of any one '
       + 'space\'s data, and there is no `:id` to scope an area check to.',
  },
  {
    route: '/api/spaces/:id/activity/reset',
    why: 'The write half of the activity counters, and it follows the decision already recorded for '
       + '/api/brain/spaces/:spaceId/activity above: instance-level observability keyed by space, not a view '
       + 'of the space\'s data. Clearing a usage counter changes no knowledge, file, schema or quality record.',
  },
  {
    route: '/api/spaces/reorder',
    why: 'Display order of the space list in the UI. Instance-level presentation state that names no space '
       + 'in its path and reads none of their data.',
  },
  // Personal views (Q-531): owned by the calling token, not a view of any space's data.
  { route: '/api/views', why: 'owner-scoped, not a space: lists or creates the own personal views of the calling token. A view belongs to the token that made it, so there is no space area to rate; any token may hold views of what it reads, and the members it may list are judged against its own reach' },
  { route: '/api/views/:id', why: 'owner-scoped, not a space: reads, renames or deletes one own personal view of the calling token. A view of another token answers as an unknown id' },
  { route: '/api/views/:id/copy', why: 'owner-scoped, not a space: gives a token the caller may manage a COPY of one own view of the caller, guarded by the same check that lets the caller manage that token, with the MFA step-up token management has' },
  { route: '/api/admin/views/orphans', why: 'instance-admin: counts personal views whose owner holds no token, per owner kind, naming none' },
  { route: '/api/admin/views/claim', why: 'instance-admin: copies a migrated, ownerless view to the calling admin' },
  { route: '/api/admin/views/retired/:id/purge', why: 'instance-admin: drops what a retired proxy id still holds and releases the id; names a retired id, never a live space' },
  { route: '/api/admin/views/migration', why: 'instance-admin: reports what the 6.0 proxy-to-view upgrade did' },
  // Webhooks (Q-589, owner ruling 2026-10-27): a subscription names spaces and sends their events out, which is why only
  // an instance admin with MFA manages one. That is the instance's reach, not a view of one space's data.
  { route: '/api/admin/webhooks', why: 'instance-admin: lists subscriptions or creates one. A subscription may name spaces whose events leave the instance, so it is managed by the instance admin, not rated in any space\'s area' },
  { route: '/api/admin/webhooks/events', why: 'instance-admin: lists the webhook event catalogue (ids, groups, kinds and words); names no space and carries no space data' },
  { route: '/api/admin/webhooks/stats', why: 'instance-admin: counts every subscription\'s delivery attempts of the last day per event and names its latest one; carries no space data' },
  { route: '/api/admin/webhooks/:id', why: 'instance-admin: reads, changes or deletes one subscription, under the same instance-admin MFA guard as its creation' },
  { route: '/api/admin/webhooks/:id/test', why: 'instance-admin: sends a test ping to one subscription\'s endpoint; carries no space data' },
  { route: '/api/admin/webhooks/:id/deliveries', why: 'instance-admin: lists one subscription\'s delivery attempts and their outcomes' },
  // The instance-admin doors on a whole space (declared on the app, bundle-40): each names a space in its path and acts on all of it, behind the
  // instance admin's second factor (`requireAdminMfaScoped`). A space-admin token is not enough for any of them, so no area rung rates them, and a
  // ROUTE_RIGHTS row would sit above a rung nothing below instance-admin can reach.
  { route: '/api/admin/spaces/:spaceId/wipe', why: 'instance-admin with the second factor: empties every record family and the files of one space (`space.wipe`). It acts on the whole space, not on one area of it, so no area rung expresses it' },
  { route: '/api/admin/spaces/:spaceId/export', why: 'instance-admin with the second factor: hands out every record family of one space, and the schema versions its records use, as one body (`space.export`, audited whichever way logReads is set). It reads the whole space, not one area, so no area rung expresses it' },
  { route: '/api/admin/spaces/:spaceId/import', why: 'instance-admin with the second factor: restores a space from an export body (`space.import`, audited with its counts). It writes every record family, the files and the schema versions of one space, not one area, so no area rung expresses it' },
  {
    route: '/api/brain/spills/:id',
    why: 'A read spill (Q-92) is found by its id and names no space, so a path scope would resolve to none '
       + 'and pass every check. The act checks it instead: the token that issued the spill, holding knowledge '
       + 'read on EVERY one of the spill\'s stored member spaces (`brain/read-spill-act.ts`). MCP `read_spill` '
       + 'carries the knowledge-read row in TOOL_RIGHTS.',
  },
];

/**
 * The exemption list as a path lookup, so the runtime asks the same question the gate asks.
 *
 * Derived rather than written out beside it: a second literal list is the copy that drifts, and this whole file
 * exists because one list had two readers who disagreed.
 */
export const NOT_AREA_SCOPED_PATHS: ReadonlySet<string> = new Set(NOT_AREA_SCOPED.map(r => r.route));

/**
 * Whether a door takes a personal view in place of a space: it READS data, and its area is not the schema (Q-531).
 *
 * A view is a lens over data the caller reads, resolved to members PER AREA at call time, so a door that writes, that administers, or that
 * reads configuration (the schema area) has no members to give it and answers a view as an unknown space. DERIVED from the same rows the
 * guards enforce - never a list of doors - so a read door added tomorrow takes a view and a write door never does.
 */
export const takesAView = (right: { needs: Rung; area: SpaceArea }): boolean => right.needs === 'read' && right.area !== 'schema';

/** Whether an MCP tool takes a view: its `TOOL_RIGHTS` row is a data read (`read_spill` names no space, so it has none to give). */
export const toolTakesAView = (tool: string): boolean => tool !== 'read_spill' && TOOL_RIGHTS.some(r => r.tool === tool && takesAView(r));
