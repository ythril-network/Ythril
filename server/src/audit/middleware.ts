/**
 * Express middleware that captures audit log entries for authenticated API
 * requests.  Installed globally in app.ts, it runs after the auth middleware
 * has resolved the token and after the response finishes.
 *
 * Write and admin operations are always logged.
 * Read operations are logged only when `audit.logReads` is enabled.
 */

import type { Request, Response, NextFunction } from 'express';
import { logAuditEntryInBackground, logInternalAudit } from './audit.js';
import { getMongo } from '../db/mongo.js';
import { onSpaceRowsDropped } from '../config/duplicate-space-rows.js';
import { auditChanges, explicitChanges, recordsChangesAtStatus, type AuditChange } from './audit-changes.js';
import { getConfig } from '../config/loader.js';
import { classifyOperation, recordSpaceCall } from '../metrics/space-activity.js';
import { currentRequestId } from '../util/log.js';
import { isOidc } from '../auth/oidc-caller.js';
import { requestAddress } from './request-address.js';
import { governedMethod } from '../http/governed-method.js';
import { caseBlind, routeSpelling, trimTrailingSlashes } from '../http/path-spelling.js';
// `req.recallOutcome` below is declared by `auth/request-augmentation.ts` (a global `Express.Request` augmentation). This file reads it, so it
// names the file that declares it: a program that reaches this module without reaching the guards (the metric registry reads
// `MCP_TOOL_OPERATIONS` through `audit-map`, which imports this) must still compile. Type-only, so nothing is imported at run time; and the
// leaf, not `auth/middleware.ts`, so this edge holds no module in the server's import cycle (Q-754).
import type {} from '../auth/request-augmentation.js';

// ── Operation mapping ──────────────────────────────────────────────────────

/**
 * The doors on the app that hand a whole space out, put one back, or change the key every peer verifies this instance with, and the door that
 * approves a client's access (bundle-40, Q-207, Q-306). Declared before the rule table, which names them; each has its row in the guide's table.
 */
export const SPACE_EXPORT_OPERATION = 'space.export';
export const SPACE_IMPORT_OPERATION = 'space.import';
export const SIGNING_ROTATE_OPERATION = 'signing.rotate';
export const MCP_OAUTH_CONSENT_OPERATION = 'mcp.oauth.consent';

export interface RouteRule {
  method: string;
  pattern: RegExp;
  operation: string;
  /** Extract spaceId from the path match groups */
  spaceGroup?: number;
  /** Extract entryId from the path match groups */
  entryGroup?: number;
  /** If true, this is a read operation (only logged when logReads is on) */
  read?: boolean;
  /**
   * If true, the entry is written when the client goes away before the response ends, as well as when it finishes: the act is the data
   * leaving the instance, and a copy cut off half way is the one an auditor most wants on record. Written once either way.
   */
  writtenWhenCutOff?: boolean;
}

/** The capture group that holds the item id in the dismissal's pattern (`/api/spaces/<space>/schema-convert/items/<item>/dismiss`): the space is group 1. */
const DISMISS_ITEM_GROUP = 2;

/*
 * THE SPACE SEGMENT OF A BRAIN RULE: `spaces\/([^/]+)`.
 *
 * The brain routes are `/api/brain/spaces/<space>/...` and nothing else (the short `/api/brain/<space>/...` is a 404 since 2.0, `04-brain-api.md`). The rules
 * once also read the short form, with the `spaces/` optional, and that optional part let the regex SKIP the literal `spaces` and take it for
 * the space: `GET /api/brain/spaces/files/export/rdf` (a space called `files`) was the file-list rule's prefix with the space `spaces`, and the
 * records export of that space left no row with `audit.logReads` off; `GET /api/brain/spills/facts` was the fact list of a space `spills`.
 * A rule is written for a path the server serves, so the table reads that one form. The coverage gate tries every parameter as every
 * word a rule names.
 */
export const ROUTE_RULES: RouteRule[] = [
  // ── Fact CRUD ──────────────────────────────────────────────────────────
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/facts$/,   operation: 'fact.create',  spaceGroup: 1 },
  { method: 'PATCH',  pattern: /^\/api\/brain\/spaces\/([^/]+)\/facts\/([^/]+)$/, operation: 'fact.update', spaceGroup: 1, entryGroup: 2 },
  { method: 'DELETE', pattern: /^\/api\/brain\/spaces\/([^/]+)\/facts\/([^/]+)$/, operation: 'fact.delete', spaceGroup: 1, entryGroup: 2 },
  { method: 'DELETE', pattern: /^\/api\/brain\/spaces\/([^/]+)\/facts$/,   operation: 'fact.delete',  spaceGroup: 1 },
  { method: 'GET',    pattern: /^\/api\/brain\/spaces\/([^/]+)\/facts(?:\/|$)/,    operation: 'fact.list',    spaceGroup: 1, read: true },

  // ── Entity CRUD ──────────────────────────────────────────────────────────
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/entities\/([^/]+)\/merge\/([^/]+)$/, operation: 'entity.merge', spaceGroup: 1, entryGroup: 2 },
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/entities$/,   operation: 'entity.create',  spaceGroup: 1 },
  { method: 'PATCH',  pattern: /^\/api\/brain\/spaces\/([^/]+)\/entities\/([^/]+)$/, operation: 'entity.update', spaceGroup: 1, entryGroup: 2 },
  { method: 'DELETE', pattern: /^\/api\/brain\/spaces\/([^/]+)\/entities\/([^/]+)$/, operation: 'entity.delete', spaceGroup: 1, entryGroup: 2 },
  { method: 'DELETE', pattern: /^\/api\/brain\/spaces\/([^/]+)\/entities$/,   operation: 'entity.delete',  spaceGroup: 1 },
  // `F-17`: the cascade PREVIEW, before the generic entities GET below it — order matters here, since that
  // one has no `$` and would swallow this path as a list.
  { method: 'GET',    pattern: /^\/api\/brain\/spaces\/([^/]+)\/entities\/([^/]+)\/cascade-preview$/, operation: 'entity.cascade_preview', spaceGroup: 1, entryGroup: 2, read: true },
  { method: 'GET',    pattern: /^\/api\/brain\/spaces\/([^/]+)\/entities(?:\/|$)/,    operation: 'entity.list',    spaceGroup: 1, read: true },

  // ── Edge CRUD ────────────────────────────────────────────────────────────
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/edges$/,      operation: 'edge.create',    spaceGroup: 1 },
  { method: 'PATCH',  pattern: /^\/api\/brain\/spaces\/([^/]+)\/edges\/([^/]+)$/, operation: 'edge.update', spaceGroup: 1, entryGroup: 2 },
  { method: 'DELETE', pattern: /^\/api\/brain\/spaces\/([^/]+)\/edges\/([^/]+)$/, operation: 'edge.delete', spaceGroup: 1, entryGroup: 2 },
  { method: 'DELETE', pattern: /^\/api\/brain\/spaces\/([^/]+)\/edges$/,      operation: 'edge.delete',    spaceGroup: 1 },
  { method: 'GET',    pattern: /^\/api\/brain\/spaces\/([^/]+)\/edges(?:\/|$)/,       operation: 'edge.list',      spaceGroup: 1, read: true },

  // ── Links ────────────────────────────────────────────────────────────────
  // No `link.list`: links are read through `/query` like any other collection, so the read is already
  // audited under that route rather than under a second one that does not exist.
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/links$/,      operation: 'link.create',    spaceGroup: 1 },
  { method: 'DELETE', pattern: /^\/api\/brain\/spaces\/([^/]+)\/links\/([^/]+)$/, operation: 'link.delete', spaceGroup: 1, entryGroup: 2 },

  // ── Chrono CRUD ──────────────────────────────────────────────────────────
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/chrono\/([^/]+)$/, operation: 'chrono.update', spaceGroup: 1, entryGroup: 2 },
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/chrono$/,     operation: 'chrono.create',  spaceGroup: 1 },
  { method: 'PATCH',  pattern: /^\/api\/brain\/spaces\/([^/]+)\/chrono\/([^/]+)$/, operation: 'chrono.update', spaceGroup: 1, entryGroup: 2 },
  { method: 'DELETE', pattern: /^\/api\/brain\/spaces\/([^/]+)\/chrono\/([^/]+)$/, operation: 'chrono.delete', spaceGroup: 1, entryGroup: 2 },
  // Bulk chrono delete had no rule — facts/entities/edges all had one, chrono did not.
  { method: 'DELETE', pattern: /^\/api\/brain\/spaces\/([^/]+)\/chrono$/,     operation: 'chrono.delete',  spaceGroup: 1 },
  { method: 'GET',    pattern: /^\/api\/brain\/spaces\/([^/]+)\/chrono(?:\/|$)/,      operation: 'chrono.list',    spaceGroup: 1, read: true },

  // ── File operations ──────────────────────────────────────────────────────
  //
  // NOTE: the file routes put the path in the QUERY STRING (`/api/files/:spaceId?path=…`),
  // and this middleware strips the query before matching. The rules here previously required
  // a trailing slash after the space segment (`/api/files/([^/]+)\/`) and, for upload, an
  // `/upload` segment that has never existed — so they matched NOTHING and every file upload,
  // delete and move went completely UNAUDITED. Anchor on the space segment instead.
  { method: 'POST',   pattern: /^\/api\/files\/([^/]+)\/mkdir$/,                   operation: 'file.mkdir',     spaceGroup: 1 },
  { method: 'POST',   pattern: /^\/api\/files\/([^/]+)\/retry_embedding$/,         operation: 'file.retry_embedding', spaceGroup: 1 },
  { method: 'POST',   pattern: /^\/api\/files\/([^/]+)$/,                          operation: 'file.create',    spaceGroup: 1 },
  { method: 'DELETE', pattern: /^\/api\/files\/([^/]+)$/,                          operation: 'file.delete',    spaceGroup: 1 },
  { method: 'PATCH',  pattern: /^\/api\/files\/([^/]+)$/,                          operation: 'file.update',    spaceGroup: 1 },
  { method: 'GET',    pattern: /^\/api\/files\/([^/]+)$/,                          operation: 'file.read',      spaceGroup: 1, read: true },
  // The client file change feed (bundle-255); `file_changes` is its MCP twin and records the same operation.
  { method: 'GET',    pattern: /^\/api\/files\/([^/]+)\/changes$/,                 operation: 'file.changes',   spaceGroup: 1, read: true },
  { method: 'GET',    pattern: /^\/api\/brain\/spaces\/([^/]+)\/files(?:\/|$)/,       operation: 'file.list',      spaceGroup: 1, read: true },
  // File METADATA mutations live on the brain router and had no rules at all.
  // `file.meta.delete` had a rule here and its route is gone (5.0): the metadata-only delete was a second
  // door onto half of one act, and `deleteFileCascade` removes the record with the file. A rule for a route
  // nobody serves is a classification about nothing, and it makes the coverage numbers read as complete.
  { method: 'PATCH',  pattern: /^\/api\/brain\/spaces\/([^/]+)\/files$/,      operation: 'file.meta.update', spaceGroup: 1 },
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/reindex$/,    operation: 'space.reindex',  spaceGroup: 1 },
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/embedding-queue\/media\/retry-failed$/, operation: 'file.retry_embedding_all', spaceGroup: 1 },
  // A record retry is audited because it is the operator saying "embed this again" about a record that already gave
  // up, and the snapshot is the only place the failure it was retried FROM survives: a successful retry clears
  // `lastError`, so without this row the reason the job failed is gone the moment someone fixes it.
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/embedding-queue\/records\/retry$/, operation: 'brain.retry_embedding', spaceGroup: 1 },
  // Review's forks (bundle-81): the list is a read of the space's records, the resolve deletes one of them and rewrites its parent, so it is the act an
  // operator is asked about afterwards ("who kept which text"). The entry names the fork, which is the record that goes.
  { method: 'GET',    pattern: /^\/api\/brain\/spaces\/([^/]+)\/forks$/,            operation: 'fork.list',     spaceGroup: 1, read: true },
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/forks\/([^/]+)\/resolve$/, operation: 'fork.resolve', spaceGroup: 1, entryGroup: 2 },

  // ── Space operations ─────────────────────────────────────────────────────
  { method: 'POST',   pattern: /^\/api\/spaces$/,                                  operation: 'space.create' },
  { method: 'POST',   pattern: /^\/api\/spaces\/reorder$/,                         operation: 'space.reorder' },
  // A rename is `PATCH /api/spaces/:id/rename`, which the anchored `…/([^/]+)$` rule below
  // does not match — so space renames were unaudited. Given a rename can hide a space's data
  // if it goes wrong (see the stale-spaceId fixes), that is exactly the operation you want a
  // record of. It must be listed BEFORE the generic space.update rule so it wins.
  { method: 'PATCH',  pattern: /^\/api\/spaces\/([^/]+)\/rename$/,                 operation: 'space.rename',   spaceGroup: 1 },
  // Clearing a space's recorded usage. Audited because the panel reads zero either way afterwards, so nothing
  // on screen distinguishes a reset from a genuinely idle space — and an operator asking "was this reset, or has
  // it really been quiet?" has no other place to look. The deleted count is in the snapshot.
  { method: 'POST',   pattern: /^\/api\/spaces\/([^/]+)\/activity\/reset$/,          operation: 'space.activity.reset', spaceGroup: 1 },
  // Rebuilding vector indexes leaves recall returning empty until the build finishes, so it is an
  // availability-affecting admin action and belongs in the trail alongside rename and wipe.
  { method: 'POST',   pattern: /^\/api\/spaces\/([^/]+)\/rebuild-indexes$/,        operation: 'space.indexes.rebuild', spaceGroup: 1 },
  // Audited even though it only queues work: it changes what a space is findable BY, which is the same class of
  // change as a rebuild, and it is the action an operator takes after turning suppression off. "Who un-suppressed
  // this space and when" is answerable from the meta write; "who then backfilled it" needs this row.
  { method: 'POST',   pattern: /^\/api\/spaces\/([^/]+)\/reembed$/,                 operation: 'space.embeddings.reembed', spaceGroup: 1 },
  // A schema conversion (Q-746) and the records it could not convert (Q-919). The start rewrites records and reaches every peer through the new
  // versions, so it is an act of its own; its status read is `space.list` (the read the schema-versions read is), with a rule of its own only so that the entry names the space. The list is
  // a read (dropped when `logReads` is off); a dismissal names its item (`entryGroup`) and the bulk dismissal is the one route no item names.
  { method: 'POST',   pattern: /^\/api\/spaces\/([^/]+)\/schema-convert$/,          operation: 'schema.convert.start', spaceGroup: 1 },
  { method: 'GET',    pattern: /^\/api\/spaces\/([^/]+)\/schema-convert$/,          operation: 'space.list', spaceGroup: 1, read: true },
  { method: 'GET',    pattern: /^\/api\/spaces\/([^/]+)\/schema-convert\/items$/,   operation: 'unconverted.list', spaceGroup: 1, read: true },
  // Q-751: the schema as OWL and SHACL is a read of the schema, like the library's export of one (`schema_library.export`). Above the
  // `GET /api/spaces` prefix rule, which would take it as `space.list` (audit-route-coverage: no anchored rule is shadowed).
  { method: 'GET',    pattern: /^\/api\/spaces\/([^/]+)\/schema-rdf$/,                operation: 'schema.rdf.export', spaceGroup: 1, read: true },
  // Q-1050: a type's statistics read the space's records, as stats does; above the prefix rule for the same reason.
  { method: 'GET',    pattern: /^\/api\/spaces\/([^/]+)\/entity-types\/[^/]+\/stats$/, operation: 'brain.entity_type_stats', spaceGroup: 1, read: true },
  // Q-754: a schema built from an RDF file, a build or a dry run; the planner's snapshot pair on a build, the counts alone on a dry run.
  { method: 'POST',   pattern: /^\/api\/spaces\/([^/]+)\/schema-rdf$/,                operation: 'schema.rdf.import', spaceGroup: 1 },
  { method: 'POST',   pattern: /^\/api\/spaces\/([^/]+)\/schema-convert\/items\/dismiss$/, operation: 'unconverted.dismiss_shown', spaceGroup: 1 },
  { method: 'POST',   pattern: /^\/api\/spaces\/([^/]+)\/schema-convert\/items\/([^/]+)\/dismiss$/, operation: 'unconverted.dismiss', spaceGroup: 1, entryGroup: DISMISS_ITEM_GROUP },
  // An ACT and not a read (no `read: true`): the report contacts every peer holding the space with this instance's
  // credentials, so "who asked the peers about this space, and when" is a question the trail answers whether or not
  // `logReads` is on. The tool door records the same operation (`audit-map.ts`).
  { method: 'POST',   pattern: /^\/api\/spaces\/([^/]+)\/file-stamp-report$/,      operation: 'file.stamps.reported', spaceGroup: 1 },
  { method: 'PATCH',  pattern: /^\/api\/spaces\/([^/]+)$/,                         operation: 'space.update',   spaceGroup: 1 },
  // There was no PUT rule in the entire table, so every schema write was unaudited.
  { method: 'PUT',    pattern: /^\/api\/spaces\/([^/]+)\/schema$/,                 operation: 'space.schema.update', spaceGroup: 1 },
  { method: 'PUT',    pattern: /^\/api\/spaces\/([^/]+)\/meta\/typeSchemas\//,     operation: 'space.schema.update', spaceGroup: 1 },
  { method: 'DELETE', pattern: /^\/api\/spaces\/([^/]+)\/meta\/typeSchemas\//,     operation: 'space.schema.delete', spaceGroup: 1 },
  { method: 'DELETE', pattern: /^\/api\/spaces\/([^/]+)$/,                         operation: 'space.delete',   spaceGroup: 1 },
  { method: 'POST',   pattern: /^\/api\/admin\/spaces\/([^/]+)\/wipe$/,            operation: 'space.wipe',     spaceGroup: 1 },
  /*
   * NO ROWS FOR THE TOOL DOOR, and that is a decision rather than an omission.
   *
   * `POST /api/<tool-name>` is audited by `callTool`, which derives the operation from `mcpAuditOperation`
   * — the same mapping the MCP door has always used, so one act is logged under one operation whichever
   * door it came through. Forty-five patterns here would be forty-five copies of a derivation that already
   * exists, and the copy nobody wrote is an unaudited mutation.
   */
  { method: 'GET',    pattern: /^\/api\/spaces/,                                   operation: 'space.list',     read: true },

  // ── Token operations ─────────────────────────────────────────────────────
  { method: 'POST',   pattern: /^\/api\/tokens$/,                                  operation: 'token.create' },
  { method: 'DELETE', pattern: /^\/api\/tokens\/([^/]+)$/,                         operation: 'token.delete' },
  { method: 'PATCH',  pattern: /^\/api\/tokens\/([^/]+)$/,                         operation: 'token.update' },

  { method: 'POST',   pattern: /^\/api\/tokens\/([^/]+)\/regenerate$/,             operation: 'token.regenerate' },

  // ── MFA ──────────────────────────────────────────────────────────────────
  // Both of these were unaudited, exempted by an entry in `audit-route-coverage` reading "covered by its
  // own auth events". There is exactly one auth event in the whole map — `auth.failed` — so nothing was
  // covering them, and turning off the second factor for every admin mutation left no trace at all.
  //
  // `setup` writes the new secret immediately (the confirm-with-a-code step is client-side), so it IS the
  // enable, and it is also the ROTATE when MFA is already on. One operation name for both: the audit entry
  // records that the secret changed, which is what a reader needs — and distinguishing them would require
  // reading state the middleware does not have.
  { method: 'POST',   pattern: /^\/api\/mfa\/setup$/,                              operation: 'mfa.enable' },
  { method: 'DELETE', pattern: /^\/api\/mfa$/,                                     operation: 'mfa.disable' },

  // ── Audit log export ─────────────────────────────────────────────────────
  // NOT marked `read: true`. Every other read is gated behind `logReads`, which is off by default because one
  // entry per list call would bury the record. Taking a COPY of the entire who-did-what history is not that kind
  // of read: it is the act itself, and an instance that only logs it when an operator happens to have opted into
  // logging reads would not record the one read that matters most.
  { method: 'GET',    pattern: /^\/api\/admin\/audit-log\/export$/,                 operation: 'audit.export', writtenWhenCutOff: true },

  // ── Space transfer and the signing key (declared on the app) ─────────────────────────────────────────
  // The export is NOT `read: true`, for the reason the audit-log export above is not: a copy of a whole space leaving the instance is the act itself,
  // and an instance that logs it only when an operator opted into logging reads would miss the one read that matters. Counts arrive through
  // `req.auditChangesExplicit`; a response the client cuts off is written too, with `complete: false`.
  { method: 'GET',    pattern: /^\/api\/admin\/spaces\/([^/]+)\/export$/,             operation: SPACE_EXPORT_OPERATION, spaceGroup: 1, writtenWhenCutOff: true },
  // Q-750: a space's (or a view's) records leaving as RDF are the same act, recorded whatever `logReads` says, with the page's scope, format,
  // counts and left-out values (never the data), through `req.auditChangesExplicit`; MCP `export_rdf` records the same act (`MCP_ACT_OPERATIONS`).
  { method: 'GET',    pattern: /^\/api\/brain\/spaces\/([^/]+)\/export\/rdf$/,        operation: 'rdf.export', spaceGroup: 1, writtenWhenCutOff: true },
  // Q-757: a SPARQL query reads a space's records out as the export does, so it is the same kind of act (r2 R5): recorded whatever `logReads`
  // says and when cut off, with its form, length, members, records read, rows and outcome through `req.auditChangesExplicit`, never its
  // text. The POST only carries the text. MCP `sparql_query` records the same act (`MCP_ACT_OPERATIONS`).
  { method: 'GET',    pattern: /^\/api\/brain\/spaces\/([^/]+)\/sparql$/,             operation: 'brain.sparql_query', spaceGroup: 1, writtenWhenCutOff: true },
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/sparql$/,             operation: 'brain.sparql_query', spaceGroup: 1, writtenWhenCutOff: true },
  // Q-761: a SPARQL Update, by the act's counts and outcome (never its text), also when the caller went away. MCP `sparql_update` records it too.
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/sparql\/update$/,     operation: 'brain.sparql_update', spaceGroup: 1, writtenWhenCutOff: true },
  // Q-764: a rebuild of the space's triple index started; MCP `space_rdf_rebuild` and `POST /api/space_rdf_rebuild` record the same operation.
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/rdf-index\/rebuild$/, operation: 'space.rdf.rebuild', spaceGroup: 1 },
  // Q-758: a Linked Data address read, a read like the record reads it is the twin of. No space group: the space is the one whose BASE holds
  // the address (a renamed space keeps its old segment), which the door resolved and handed over as `authorisedSpaces`; the record's id is
  // `entryId`, and `changes` holds counts only.
  { method: 'GET',    pattern: /^\/ld\/[^/]+(\/.*)?$/,                                operation: 'ld.read', read: true },
  // Q-753: an RDF import is one row per request with its counts (never a value of the file), through `req.auditChangesExplicit`; MCP
  // `import_rdf` records the same operation. Its status is a read.
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/import\/rdf$/,        operation: 'rdf.import', spaceGroup: 1 },
  { method: 'GET',    pattern: /^\/api\/brain\/spaces\/([^/]+)\/import\/rdf\/[^/]+$/, operation: 'rdf.import.status', spaceGroup: 1, read: true },
  // A restore writes every record family of the space from a body, so it is audited with its counts like the wipe beside it.
  { method: 'POST',   pattern: /^\/api\/admin\/spaces\/([^/]+)\/import$/,             operation: SPACE_IMPORT_OPERATION, spaceGroup: 1 },
  // Every peer verifies this instance's signatures against its published key, so replacing it changes what the network trusts of this instance.
  { method: 'POST',   pattern: /^\/api\/admin\/rotate-signing-key$/,                   operation: SIGNING_ROTATE_OPERATION },
  // A client's approval to act with a token's rights: the entry names the approving token, the client (as its entry) and the status the approval ended with.
  { method: 'POST',   pattern: /^\/mcp-oauth\/consent$/,                              operation: MCP_OAUTH_CONSENT_OPERATION },

  // ── Webhook operations ───────────────────────────────────────────────────
  // These rules used to point at `/api/notify/webhooks`, but the router is mounted at
  // `/api/admin/webhooks` — so webhook CRUD was entirely unaudited. A webhook exfiltrates
  // data to a third party on every change, so creating one is exactly what you want logged.
  { method: 'POST',   pattern: /^\/api\/admin\/webhooks$/,                          operation: 'webhook.create' },
  { method: 'POST',   pattern: /^\/api\/admin\/webhooks\/([^/]+)\/test$/,           operation: 'webhook.test' },
  { method: 'PATCH',  pattern: /^\/api\/admin\/webhooks\/([^/]+)$/,                 operation: 'webhook.update' },
  { method: 'DELETE', pattern: /^\/api\/admin\/webhooks\/([^/]+)$/,                 operation: 'webhook.delete' },

  // ── Network / governance operations ──────────────────────────────────────
  // NONE of this was audited. It is the most security-sensitive surface in the product:
  // adding or removing a member changes who can read the brain, and votes decide it.
  { method: 'PUT',    pattern: /^\/api\/spaces\/([^/]+)\/network-precedence$/, operation: 'space.precedence.update', spaceGroup: 1 },
  { method: 'POST',   pattern: /^\/api\/networks$/,                                 operation: 'network.create' },
  { method: 'POST',   pattern: /^\/api\/networks\/join-remote$/,                    operation: 'network.join_remote' },
  { method: 'POST',   pattern: /^\/api\/networks\/join-by-key$/,                    operation: 'network.join_by_key' },
  { method: 'PATCH',  pattern: /^\/api\/networks\/([^/]+)$/,                        operation: 'network.update' },
  { method: 'DELETE', pattern: /^\/api\/networks\/([^/]+)$/,                        operation: 'network.delete' },
  { method: 'POST',   pattern: /^\/api\/networks\/([^/]+)\/spaces$/,                operation: 'network.space.add' },
  { method: 'POST',   pattern: /^\/api\/networks\/([^/]+)\/pending-spaces$/,        operation: 'network.space.pending' },
  { method: 'POST',   pattern: /^\/api\/networks\/([^/]+)\/members$/,               operation: 'network.member.add' },
  { method: 'DELETE', pattern: /^\/api\/networks\/([^/]+)\/members\/([^/]+)$/,      operation: 'network.member.remove' },
  { method: 'POST',   pattern: /^\/api\/networks\/([^/]+)\/introductions\/([^/]+)\/accept$/, operation: 'network.introduction.accept' },

  // ── The invite handshake ──────────────────────────────────────────────────
  //
  // Both of these were unaudited, exempted by an entry in `audit-route-coverage` reading "network invite
  // handshake — peer-facing". That reason is true about WHO CALLS them and irrelevant to WHAT THEY CHANGE, which
  // is the distinction the sync-trigger routes already make: a sync cycle writes peer records locally, so it is
  // audited even though a peer triggers it.
  //
  // `finalize` calls `saveConfig` — it is the moment another instance BECOMES A MEMBER of a network on this
  // instance, or is held for a join vote. That is the most consequential local mutation in the whole flow, and it
  // left no trace. `generate` is an instance admin producing the material that makes it possible, which is a user
  // action with a security consequence by any reading.
  //
  // `apply` stays exempt and its narrowed reason says why: it registers an in-memory handshake session and
  // writes nothing. The exemption is now on that path rather than the whole prefix, so a fourth route added here
  // is unaudited-and-refused rather than silently covered.
  { method: 'POST',   pattern: /^\/api\/invite\/generate$/,                          operation: 'network.invite.generate' },
  { method: 'POST',   pattern: /^\/api\/invite\/finalize$/,                          operation: 'network.member.join' },
  { method: 'POST',   pattern: /^\/api\/networks\/([^/]+)\/members\/([^/]+)\/adopt$/, operation: 'network.member.adopt' },
  { method: 'POST',   pattern: /^\/api\/networks\/([^/]+)\/members\/([^/]+)\/revert-parent$/, operation: 'network.member.revert_parent' },
  { method: 'PUT',    pattern: /^\/api\/networks\/([^/]+)\/members\/([^/]+)\/signing-key$/, operation: 'network.member.signing_key' },
  { method: 'POST',   pattern: /^\/api\/networks\/([^/]+)\/votes\/([^/]+)$/,        operation: 'network.vote' },
  { method: 'POST',   pattern: /^\/api\/networks\/([^/]+)\/invite$/,                operation: 'network.invite' },
  { method: 'POST',   pattern: /^\/api\/networks\/([^/]+)\/join$/,                  operation: 'network.join' },
  { method: 'POST',   pattern: /^\/api\/networks\/([^/]+)\/fork$/,                  operation: 'network.fork' },
  { method: 'POST',   pattern: /^\/api\/networks\/([^/]+)\/reparent-self$/,         operation: 'network.reparent_self' },
  // The PEER door must come first: `/api/networks/peers/x/sync` also satisfies the network pattern below,
  // with `peers` captured as the network id. Order is the disambiguation, and getting it wrong would file
  // every peer sync under a network that does not exist.
  { method: 'POST',   pattern: /^\/api\/networks\/peers\/([^/]+)\/sync$/,           operation: 'peer.sync_trigger' },
  { method: 'POST',   pattern: /^\/api\/networks\/([^/]+)\/sync$/,                  operation: 'network.sync_trigger' },
  { method: 'POST',   pattern: /^\/api\/networks\/([^/]+)\/reread$/,                operation: 'network.reread' },

  // ── Conflict resolution ──────────────────────────────────────────────────
  // Resolving a conflict picks a winning version of a record — a data mutation.
  { method: 'POST',   pattern: /^\/api\/conflicts\/bulk-resolve$/,                  operation: 'conflict.bulk_resolve' },
  { method: 'POST',   pattern: /^\/api\/conflicts\/seed$/,                          operation: 'conflict.seed' },
  { method: 'POST',   pattern: /^\/api\/conflicts\/([^/]+)\/resolve$/,              operation: 'conflict.resolve' },
  { method: 'DELETE', pattern: /^\/api\/conflicts\/link-violations\/?([^/]*)$/,     operation: 'conflict.link_violation.delete' },

  // ── Duplicate handling ───────────────────────────────────────────────────
  // A merge REWRITES brain records (and deletes the loser) — squarely a data mutation.
  { method: 'POST',   pattern: /^\/api\/duplicates\/scan$/,                         operation: 'duplicate.scan' },
  { method: 'POST',   pattern: /^\/api\/duplicates\/([^/]+)\/merge$/,               operation: 'duplicate.merge' },
  { method: 'POST',   pattern: /^\/api\/duplicates\/([^/]+)\/dismiss$/,             operation: 'duplicate.dismiss' },
  { method: 'POST',   pattern: /^\/api\/duplicates\/([^/]+)\/reopen$/,              operation: 'duplicate.reopen' },
  // Contradiction review (F-REVIEW). Same shape as duplicates: reviewing a record-QA finding is a
  // decision about the knowledge base, so it belongs in the trail alongside the merge/dismiss actions.
  { method: 'POST',   pattern: /^\/api\/contradictions\/scan$/,                     operation: 'contradiction.scan' },
  { method: 'POST',   pattern: /^\/api\/contradictions\/([^/]+)\/dismiss$/,         operation: 'contradiction.dismiss' },
  { method: 'POST',   pattern: /^\/api\/contradictions\/([^/]+)\/reopen$/,          operation: 'contradiction.reopen' },
  { method: 'POST',   pattern: /^\/api\/contradictions\/([^/]+)\/resolve$/,         operation: 'contradiction.resolve' },

  // ── Schema library ───────────────────────────────────────────────────────
  { method: 'POST',   pattern: /^\/api\/schema-library$/,                           operation: 'schema_library.create' },
  { method: 'PUT',    pattern: /^\/api\/schema-library\/([^/]+)$/,                  operation: 'schema_library.update' },
  { method: 'DELETE', pattern: /^\/api\/schema-library\/([^/]+)$/,                  operation: 'schema_library.delete' },
  // The merge verb shares `schema_library.update` with PUT: both change what every space that `$ref`s the
  // entry validates against, which is the fact an auditor is looking for, and a reader filtering the log for
  // "who changed this schema" must not have to know which verb the caller happened to use. The change list
  // records what actually moved either way.
  //
  // `/publish` stays a separate operation because it changes visibility rather than content. The two patterns
  // cannot collide — `([^/]+)$` excludes a slash — so their order here is not load-bearing.
  { method: 'PATCH',  pattern: /^\/api\/schema-library\/([^/]+)$/,                  operation: 'schema_library.update' },
  { method: 'PATCH',  pattern: /^\/api\/schema-library\/([^/]+)\/publish$/,         operation: 'schema_library.publish' },
  { method: 'POST',   pattern: /^\/api\/schema-library\/catalogs$/,                 operation: 'schema_library.catalog.add' },
  { method: 'DELETE', pattern: /^\/api\/schema-library\/catalogs\/([^/]+)$/,        operation: 'schema_library.catalog.remove' },
  { method: 'POST',   pattern: /^\/api\/schema-library\/groups\/([^/]+)\/apply$/,   operation: 'schema_library.group.apply' },
  // Q-748: a group's namespace names the RDF terms of every space linking its entries.
  { method: 'PUT',    pattern: /^\/api\/schema-library\/groups\/([^/]+)\/namespace$/, operation: 'schema_library.group.namespace.set' },
  { method: 'DELETE', pattern: /^\/api\/schema-library\/groups\/([^/]+)\/namespace$/, operation: 'schema_library.group.namespace.remove' },
  { method: 'POST',   pattern: /^\/api\/schema-library\/export-space$/,             operation: 'schema_library.export', read: true },

  // ── Config / admin ───────────────────────────────────────────────────────
  { method: 'POST',   pattern: /^\/api\/admin\/reload-config$/,                    operation: 'config.reload' },
  { method: 'PATCH',  pattern: /^\/api\/admin\/media-config$/,                     operation: 'config.media.update' },
  // Verify makes a REAL request to a configured model. Audited rather than exempted like the
  // `test-connection` probe beside it, whose exemption reads "mutates nothing" — true there, and not
  // true here. This one leaves the instance, costs money on a metered endpoint, and for the assist
  // target it exercises the acknowledged-egress path. Which admin triggered that, and when, is worth
  // having.
  { method: 'POST',   pattern: /^\/api\/admin\/media-config\/verify$/,              operation: 'config.media.verify' },
  // Who may frame and restyle this instance. Worth auditing more than most config: an added origin gains a
  // clickjacking primitive and a UI-spoofing one together, and the change is invisible from inside the product —
  // nothing in the admin UI looks different afterwards, so the log is the only place it leaves a trace.
  { method: 'PATCH',  pattern: /^\/api\/admin\/embed-config$/,                     operation: 'config.embed.update' },
  { method: 'POST',   pattern: /^\/api\/admin\/local-agent\/bootstrap$/,           operation: 'local_agent.bootstrap' },
  { method: 'POST',   pattern: /^\/api\/admin\/local-agent\/enable-networks\/execute$/, operation: 'local_agent.enable_networks' },

  // ── Data management ──────────────────────────────────────────────────────
  { method: 'POST',   pattern: /^\/api\/admin\/data\/backup$/,                     operation: 'data.backup' },
  // The REQUEST of a restore: its acts run after the 202, and what they came to is one more row when the set ends
  // (`data.restore.completed` / `data.restore.abandoned`, `audit/act-set-operations.ts`).
  { method: 'POST',   pattern: /^\/api\/admin\/data\/restore$/,                    operation: 'data.restore.requested' },
  { method: 'GET',    pattern: /^\/api\/admin\/data\/restore$/,                    operation: 'data.restore.report', read: true },
  { method: 'POST',   pattern: /^\/api\/admin\/data\/restore\/abandon$/,           operation: 'data.restore.abandon' },
  // The REQUEST of a migrate, the same way: the outcome is `data.migrate.completed` (in the new database) or `data.migrate.failed`.
  { method: 'POST',   pattern: /^\/api\/admin\/data\/migrate$/,                    operation: 'data.migrate.requested' },
  { method: 'GET',    pattern: /^\/api\/admin\/data\/migrate$/,                    operation: 'data.migrate.report', read: true },
  { method: 'POST',   pattern: /^\/api\/admin\/data\/migrate\/abandon$/,           operation: 'data.migrate.abandon' },
  { method: 'POST',   pattern: /^\/api\/admin\/data\/maintenance$/,                operation: 'data.maintenance.toggle' },
  { method: 'PUT',    pattern: /^\/api\/admin\/data\/backup-config$/,              operation: 'data.backup_config.update' },
  // A connection test does not mutate, but it does reach out to an operator-supplied URI.
  { method: 'POST',   pattern: /^\/api\/admin\/data\/config\/test$/,               operation: 'data.config.test', read: true },

  // ── Space schema dry-run (validates only, writes nothing) ────────────────
  { method: 'POST',   pattern: /^\/api\/spaces\/([^/]+)\/validate-schema$/,        operation: 'space.schema.validate', spaceGroup: 1, read: true },

  // ── Brain query / recall / stats (reads) ─────────────────────────────────
  { method: 'POST',   pattern: /^\/api\/brain\/recall$/,                           operation: 'brain.recall',         read: true },
  // The search family takes its space from the BODY since 5.0, so the path carries no group to read.
  // `spaceId` falls back to the spaces the guard authorised — see the entry builder below.
  { method: 'POST',   pattern: /^\/api\/brain\/filter$/,                            operation: 'brain.filter',         read: true },
  { method: 'POST',   pattern: /^\/api\/brain\/similar$/,                           operation: 'brain.similar',        read: true },
  // A read spill (Q-92) names no space in its path: the spaces it touches are the spill's own record.
  { method: 'GET',    pattern: /^\/api\/brain\/spills\/[^/]+$/,                     operation: 'brain.spill.read',     read: true },
  { method: 'GET',    pattern: /^\/api\/brain\/spaces\/([^/]+)\/stats$/,      operation: 'brain.stats',          spaceGroup: 1, read: true },

  // ── Bulk write ───────────────────────────────────────────────────────────
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/bulk$/,       operation: 'bulk.write',     spaceGroup: 1 },
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/ingest$/,     operation: 'brain.ingest',   spaceGroup: 1 },
  { method: 'GET',    pattern: /^\/api\/brain\/spaces\/([^/]+)\/ingest\/[^/]+$/, operation: 'brain.ingest.status', spaceGroup: 1, read: true },

  // ── Traverse ─────────────────────────────────────────────────────────────
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/traverse$/,   operation: 'brain.traverse', spaceGroup: 1, read: true },

  // ── SSE ticket mints (read-shaped: they mint a single-use ticket to WATCH a stream, no state
  //    change worth auditing; the streams themselves are reads) ──────────────
  { method: 'POST',   pattern: /^\/api\/brain\/spaces\/([^/]+)\/events\/ticket$/, operation: 'brain.events.ticket', spaceGroup: 1, read: true },
  { method: 'POST',   pattern: /^\/api\/about\/logs\/ticket$/,                      operation: 'about.logs.ticket', read: true },
];

// Pre-group rules by HTTP method for O(1) method lookup instead of linear scan. Each pattern ignores case: the rules are written in one
// spelling and Express answers every casing of a literal segment (`http/path-spelling.ts`); the captures keep the casing that was sent.
const RULES_BY_METHOD: ReadonlyMap<string, readonly RouteRule[]> = (() => {
  const map = new Map<string, RouteRule[]>();
  for (const rule of ROUTE_RULES) {
    let bucket = map.get(rule.method);
    if (!bucket) { bucket = []; map.set(rule.method, bucket); }
    bucket.push({ ...rule, pattern: caseBlind(rule.pattern) });
  }
  return map;
})();

/**
 * The rule a request falls under. A `HEAD` falls under its `GET`'s rule (`governedMethod`): Express runs the GET route for it, so it
 * is the same read and leaves the same row, with `method: 'HEAD'` recorded as sent. Keyed by the method as sent, a HEAD matched no rule
 * and left no row at all, allowed or refused. The path is read as Express reads it: any casing, a trailing slash left off
 * (`http/path-spelling.ts`); `spaceId` and `entryId` come back as sent.
 */
export function resolveOperation(method: string, sentPath: string): { operation: string; spaceId: string | null; entryId: string | null; read: boolean; writtenWhenCutOff: boolean } | null {
  const rules = RULES_BY_METHOD.get(governedMethod(method));
  if (!rules) return null;
  const path = trimTrailingSlashes(sentPath);
  for (const rule of rules) {
    const m = rule.pattern.exec(path);
    if (!m) continue;
    return {
      operation: rule.operation,
      spaceId: rule.spaceGroup ? (m[rule.spaceGroup] ?? null) : null,
      entryId: rule.entryGroup ? (m[rule.entryGroup] ?? null) : null,
      read: rule.read ?? false,
      writtenWhenCutOff: rule.writtenWhenCutOff ?? false,
    };
  }
  return null;
}

/** `fullPath` with the view's id (in either spelling a client sends) replaced by `@view`. */
function pathWithoutView(fullPath: string, viewId: string): string {
  return fullPath.split('/').map(seg => {
    let decoded = seg;
    try { decoded = decodeURIComponent(seg); } catch { /* malformed: left as sent */ }
    return decoded === viewId ? '@view' : seg;
  }).join('/');
}

/** Whether a caller is an OIDC session: the one test (`auth/oidc-caller.ts`), re-exported where the audit callers have always found it. */
export { isOidc };

// ── Middleware ──────────────────────────────────────────────────────────────

/** The request's full path as this middleware matches it: `originalUrl` without its query (see the `finish` callback below). */
export function requestPath(req: Request): string {
  return (req.originalUrl || req.url || '').split('?')[0]!;
}

export function auditMiddleware(req: Request, res: Response, next: NextFunction): void {
  const start = process.hrtime.bigint();
  /*
   * CAPTURED HERE, not inside the callback below, and that is not a style choice.
   *
   * An EventEmitter listener is NOT bound to the async context it was registered in — `emit` runs it in the
   * emitter's context. Probed directly: a listener registered inside `AsyncLocalStorage.run` and fired on a
   * later tick reads `undefined`. So `currentRequestId()` called inside `res.on('finish')` would store `null` on
   * every entry while looking exactly like this line does. This middleware itself runs inside the request
   * context — it is mounted after the request-id middleware — so at THIS point the id is there.
   */
  const requestId = currentRequestId() ?? null;
  // The address too, while the socket is there: a client that leaves ends the response with `close`, and the row written then has no socket to ask.
  const ip = requestAddress(req);

  /*
   * ONE entry per request, from whichever of the two events comes first.
   *
   * A response that ends emits `finish` and then `close`; one the client abandons emits `close` alone. The entry is written on `finish`, and for the
   * acts a rule flags `writtenWhenCutOff` (an export: the data left the instance, whole or in part) on a `close` that never saw one too, so a
   * copy that was cut off is on record. `settled` is what keeps the pair from writing twice, and from writing for a cut-off request whose act
   * did not hand anything out.
   */
  let settled = false;
  const settle = (finished: boolean): void => {
    if (settled) return;
    settled = true;
    record(finished);
  };
  res.on('finish', () => settle(true));
  res.on('close', () => settle(res.writableFinished));

  const record = (finished: boolean): void => {
    // Use originalUrl (strip query string) — req.path inside the 'finish'
    // callback reflects the router-relative path (e.g. "/general/facts"
    // instead of "/api/brain/general/facts") because Express strips the
    // mount prefix for sub-routers and the response finishes within that
    // router context.
    const fullPath = requestPath(req);

    // Every prefix test below reads the path as the rule table does (`routeSpelling`: any casing, no trailing slash), never as typed:
    // Express answers `/API/...` and `/x/`, and a test on the typed spelling skipped the row for a request that was answered.
    const spelled = routeSpelling(fullPath);
    // Skip paths that are not API calls or are audit-log reads themselves. A Linked Data address (`/ld/`, Q-758) reads a space as the API does.
    if (!spelled.startsWith('/api/') && !spelled.startsWith('/mcp') && !spelled.startsWith('/ld/')) return;
    // Reading the log must not write to the log — one entry per page of every scroll is noise that would
    // eventually crowd out the record it is describing.
    //
    // The EXPORT is deliberately excluded from that exemption. Paging through the log on screen and taking a
    // copy of the entire who-did-what record are different acts, and the second is what someone covering their
    // tracks does first; exempting it by prefix meant the single most sensitive read of the audit log was the one
    // read it never recorded. A prefix skip also silently swallows any future sub-route added here, so it is now
    // an exact match on the paged endpoint.
    if (spelled === '/api/admin/audit-log') return;
    // Skip health / ready / metrics / theme / setup
    if (spelled.startsWith('/api/theme') || spelled.startsWith('/api/setup')) return;

    const matched = resolveOperation(req.method, fullPath);
    if (!matched) return; // not an operation we track
    // A request the client abandoned is an entry only where the act handed data out.
    if (!finished && !matched.writtenWhenCutOff) return;

    const durationMsForActivity = Number(process.hrtime.bigint() - start) / 1e6;

    // ── Per-space usefulness counters ────────────────────────────────────────
    //
    // Counted here, BEFORE the `logReads` gate, because the counters must see reads: recall is the demand
    // signal that says whether a space is worth keeping, and it is a read. Doing it by turning `logReads` on
    // instead would write one audit document per recall — the per-request cost this deliberately avoids.
    //
    // Riding on this middleware rather than adding another means one path-matcher decides which space a call
    // touched, so a count and its audit trail can never describe different things. The whole hook is a Map
    // lookup plus a few integer adds: ~19 ns, measured.
    //
    // `recallOutcome` is stashed on the request by the recall handler, which is the only code that knows
    // whether the answer contained anything — and "did it answer" is what separates a useful space from one
    // that is merely asked a lot.
    //
    // Only a call that was AUTHENTICATED and not refused by a guard is use of a space (Q-606, `04d-brain-ops-api.md`: an empty space must
    // not gain activity): no token and no view read means nobody was let in, and a 403 or a 429 is a caller told no. Stated as what counts,
    // not as what does not, so a maintenance 503 or a refusal added before authentication later fails closed. The skip is around the
    // counters only: the audit row below is written either way.
    const admitted = !!(req.authToken || req.viewRead) && res.statusCode !== 403 && res.statusCode !== 429;
    if (matched.spaceId && admitted) {
      const cls = classifyOperation(matched.operation);
      if (cls && req.viewRead) {
        // A read through a personal view counts one call in each member it READ and nothing under the view's id (which is its owner's
        // text and no space). The duration is shared out, not attributed whole to each member, and the recall outcome belongs to the
        // view's answer as a whole, so no member is credited with it.
        const members = req.viewRead.spaces;
        for (const member of members) recordSpaceCall(member, cls, { ms: durationMsForActivity / Math.max(1, members.length) });
      } else if (cls) {
        recordSpaceCall(matched.spaceId, cls, {
          ms: durationMsForActivity,
          answered: req.recallOutcome?.answered,
          topScore: req.recallOutcome?.topScore,
        });
      }
    }

    // A route that ran a tool whose door recorded the call (`restToolCaller`'s `onAudited`, Q-444): that row is the call's one
    // row, and it names the space the body named and a view's members, which this rule cannot see. After the counters above,
    // which are this middleware's alone.
    if (req.auditedByTool) return;

    // Check logReads config
    let cfg;
    try { cfg = getConfig(); } catch { /* pre-setup */ return; }
    if (matched.read && !cfg.audit?.logReads) return;

    // The token let in, else the one a guard resolved and then refused: a refusal's row names who was refused (D1).
    const token = req.authToken ?? req.resolvedToken;
    const authMethod: 'pat' | 'oidc' | null = token
      ? (isOidc(token) ? 'oidc' : 'pat')
      : null;

    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;

    logAuditEntryInBackground({
      requestId,
      tokenId: token && 'id' in token ? token.id : null,
      tokenLabel: token?.name ?? null,
      authMethod,
      oidcSubject: isOidc(token) ? token.id.replace(/^oidc:/, '') : null,
      ip,
      method: req.method,
      // A read through a personal view: the view's id is its owner's own text, so the recorded path names `@view` and the row names the
      // MEMBERS read (`spaces`), never the view.
      path: req.viewRead ? pathWithoutView(fullPath, req.viewRead.id) : fullPath,
      /*
       * The path first, then the space the GUARD authorised.
       *
       * A rule extracts the space from a path group, which is every route except the ones that moved the
       * space into the body at 5.0 so a caller could omit it. For those the path carries nothing, and an
       * audit entry with `spaceId: null` for a search that read real data is a hole in exactly the record
       * that exists to answer “who read what”.
       *
       * It is taken from `req.authorisedSpaces` rather than from `req.body.space`, and the difference
       * matters: that list is what the guard AUTHORISED and what the handler searched. Re-reading the body
       * here could record a space the request never touched — an audit trail that disagrees with what
       * happened is worse than one that says nothing.
       *
       * A cross-space read is joined rather than dropped: `a,b,c` says plainly that this one call read
       * three spaces, which is the fact an auditor is looking for.
       */
      spaceId: matched.spaceId ?? (req.authorisedSpaces?.length ? req.authorisedSpaces.join(',') : null),
      // Said last, so it wins: a read through a view names its members and never the view.
      ...(req.viewRead ? { spaceId: null, spaces: [...req.viewRead.spaces] } : {}),
      operation: matched.operation,
      status: res.statusCode,
      entryId: req.auditEntryId ?? matched.entryId,
      durationMs: Math.round(durationMs),
      // Only for a request that actually succeeded: a rejected PATCH changed nothing, and recording its
      // intended values would make the log claim an edit that never happened.
      ...(recordsChangesAtStatus(matched.operation, res.statusCode) && (req.auditChangesExplicit || !finished)
        // A list the act handed over itself goes through the operation's allowlist like a diff does (`explicitChanges`); a response cut off
        // says so, whatever counts the act had reached.
        ? { changes: explicitChanges(matched.operation, [...(req.auditChangesExplicit ?? []), ...(finished ? [] : [CUT_OFF])]) }
        : res.statusCode < 400 && req.auditSnapshots
          ? { changes: auditChanges(matched.operation, req.auditSnapshots.before, req.auditSnapshots.after) }
          : {}),
    });
  };

  next();
}

/** What an entry says of a response the client went away from before its end (the operation's allowlist names `complete`). */
const CUT_OFF: AuditChange = { field: 'complete', to: false };

/**
 * The one operation no ROUTE RULE produces.
 *
 * A rejected credential has no route to match — it is refused before the handler — so it is written
 * from `logAuthFailure` directly. That makes it invisible to anything deriving the operations from
 * `ROUTE_RULES`, which is how a sweep of what the log can contain concludes about all of it while
 * missing the entry an operator most wants to find. Named here so the derivation has three sources
 * and not two.
 */
export const AUTH_FAILED_OPERATION = 'auth.failed';

/**
 * A second-factor lockout that started (Q-694, `auth/code-attempts.ts`): the wrong code that brought a token, or a source address, to the
 * limit. The route's own `429` is a row of the call it refused, one per refused call and not per lock start, and `POST /api/mfa/verify` is not a
 * rule at all, so without a row of its own an operator reading the log sees nobody guessing. One row per lock start, with the token id and the
 * address, written directly like `auth.failed`, so named here for the same reason: the documentation gate derives its operations from this module.
 */
export const MFA_LOCKED_OPERATION = 'mfa.locked';

/**
 * A second row of a space id already listed in `config.json`, dropped (Q-1122): at the start, on a reload, by a save, or by the merge of another
 * hand's edit. One row per id dropped, whose path ends in the place that met it (`internal:config-duplicate-space:reload`).
 */
export const SPACE_RELOAD_DUPLICATE_DROPPED_OPERATION = 'space.reload_duplicate_dropped';

/**
 * What a config reload does to each space (S-10), written by `applyConfigFromDisk` for the watcher and for
 * `POST /api/admin/reload-config` alike — outside the route rules, like `auth.failed`, so named here for the same
 * reason: the documentation gate derives the operations it checks from this module. `duplicateDropped` is the exception:
 * the config loader's own step writes it, below.
 */
export const CONFIG_RELOAD_OPERATIONS = {
  added: 'space.reload_added',
  removed: 'space.reload_removed',
  kept: 'space.reload_kept',
  duplicateDropped: SPACE_RELOAD_DUPLICATE_DROPPED_OPERATION,
} as const;

/** Is there a database to write to yet? The loader reads config.json, and drops a repeated id, before the server connects. */
function storeIsOpen(): boolean {
  try { getMongo(); return true; } catch { return false; }
}

// Registered from here and not called by the loader: the loader cannot import the audit writer, which imports it (`no-runtime-import-cycles`).
onSpaceRowsDropped(({ spaceId, site }) => {
  if (!storeIsOpen()) return false;
  logInternalAudit({
    method: 'CONFIG', path: `internal:config-duplicate-space:${site}`, spaceId, tokenLabel: `config ${site}`,
    operation: SPACE_RELOAD_DUPLICATE_DROPPED_OPERATION,
  });
  return true;
});

/** A rename that was interrupted and can neither be finished nor undone, held until an operator settles it (`spaces/space-op-marker.ts`). */
export const SPACE_RENAME_HELD_OPERATION = 'space.rename_held';

/**
 * The recurring sweep (every TTL sweep cycle) of read spills older versions wrote into spaces (Q-92, `files/legacy-spill-sweep.ts`): one entry
 * per space it cleaned. Written directly, outside the route rules, so named here like the two above.
 */
export const LEGACY_SPILL_SWEEP_OPERATION = 'file.legacy_spill.sweep';

/**
 * The recurring sweep (every TTL sweep cycle) of the per-type schema files 6.5 wrote into spaces (Q-735, `files/retired-schema-file-sweep.ts`):
 * one entry per space it cleaned. Written directly, like the spill sweep's.
 */
export const RETIRED_SCHEMA_FILE_SWEEP_OPERATION = 'file.retired_schema_file.sweep';

/**
 * A member's missing alias for a network space, restored from its upstream's announcement (Q-133,
 * `networks/network-spaces.ts` `healAnnouncedAliases`): one entry per alias it recorded. It re-points which local
 * space a network id's traffic lands in, so it is audited though no request asked for it. Written directly, like the
 * sweep above.
 */
export const SPACE_ALIAS_HEAL_OPERATION = 'network.space_alias.heal';

/**
 * What a concluded round did here with no request of this instance's operator behind it (bundle-106, VR7, X17): an addition a later
 * deletion retired, a deletion or wipe completed with nobody waiting for it, a member admitted by a relay, gossip or the tick, and a
 * vote round the expiry job concluded because its deadline passed with nobody touching it (the record a flood of rounds cannot evict from
 * the network's bounded outcome log). Declared where they are written (`networks/round-audit.ts`, which the space-act runner imports and
 * this module may not be) and re-exported here, so the table gate reads them with the rest. The space-act runner's own completion of an
 * act with no round is the fifth.
 */
export {
  ROUND_ADDITION_RETIRED_OPERATION, ROUND_SPACE_ACT_OPERATION, ROUND_MEMBER_ADMITTED_OPERATION, ROUND_EXPIRED_OPERATION, SPACE_ACT_COMPLETED_OPERATION,
  SPACE_RDF_REBASE_OPERATION, SPACE_RDF_REBASE_SUPERSEDED_OPERATION, SPACE_RDF_REBASE_FAILED_OPERATION,
} from '../networks/round-audit.js';

/** What a restore or a migrate came to when its act set ended (bundle-157, R4.3): declared beside nothing that imports either, re-exported here. */
export { RESTORE_COMPLETED_OPERATION, RESTORE_ABANDONED_OPERATION, MIGRATE_COMPLETED_OPERATION, MIGRATE_FAILED_OPERATION } from './act-set-operations.js';

/**
 * A token given admin of the space it just created (`Q-134`, `auth/creator-grant.ts`). It widens a token's rights with
 * no request to the token routes, so it is audited separately from the create that caused it: the entry names the
 * token and the space. Written directly by `createSpace`.
 */
export const CREATOR_GRANT_OPERATION = 'token.creator_grant';

/**
 * A space's stray `<space>_filemeta` collection, which a 4.0-5.6.1 pull filled, dropped once the drain has recovered
 * what it could (`Q-219`, `sync/stray-filemeta-drain.ts`): one entry per space. The drop cannot be undone, so it is
 * audited though no request asked for it.
 */
export const STRAY_FILEMETA_DRAIN_OPERATION = 'file.stray_filemeta.drain';

/**
 * Conversion sidecars a peer delivered into a space, removed because a sidecar is now this instance's own and each instance
 * converts by its own settings (bundle-48, `sync/peer-sidecar-retirement.ts`): one entry per space per cycle that retired any.
 * The removal is of files no request named, so it is audited as the drain is.
 */
export const PEER_SIDECAR_RETIREMENT_OPERATION = 'file.peer_sidecar.retire';

/**
 * A file move whose bytes had moved and whose records had not, finished by the instance's own housekeeping rather than by a
 * retry of the request (`files/finish-owed-moves.ts`): one entry per move finished, with no token. The records of a file changed
 * path though no request was running, so it is audited as the other work no request named.
 */
export const FILE_MOVE_FINISH_OPERATION = 'file.move.finish';

/**
 * Rows a deleted file left behind, removed by the instance's own recurring repair (`files/leaked-rows-repair.ts`): one entry per space per
 * pass that removed any, with no token. Chunk, caption and face rows and links are deleted though no request was running, so it is audited as
 * the other work no request named.
 */
export const LEAKED_ROWS_REPAIR_OPERATION = 'file.leaked_rows.repair';

/**
 * Records of files whose bytes this instance lost, removed here only by the absent-bytes sweep (`files/absent-bytes-sweep.ts`, Q-337): one entry
 * per space per pass that retired any, with no token, naming the paths it really retired (capped) and how many.
 */
export const FILES_ABSENT_BYTES_SWEEP_OPERATION = 'file.absent_bytes.sweep';

/**
 * The records a TTL sweep cycle deleted from one space once their expiry had passed (`brain/ttl-sweep.ts`, bundle-40): one entry per space per
 * cycle that deleted any, with no token, and one change per record collection naming how many it took. Every deletion is every peer's (a tombstone
 * is issued), and no request asked for it, so it is audited as the other work no request named.
 */
export const TTL_EXPIRE_OPERATION = 'ttl.expire';

/**
 * An entity the duplicate scanner absorbed into another on its own, under a space's `automerge` rule (`brain/dupe-scanner.ts`, bundle-40): one entry
 * per merge that landed, the survivor as the entry and the absorbed entity's id in its changes. A merge a request asked for is `entity.merge`.
 */
export const DUPLICATE_AUTOMERGE_OPERATION = 'duplicate.automerge';

/**
 * The one internal entry a finished schema conversion run writes (`spaces/schema-convert-run.ts`, Q-746, bundle-284), no token: how it was started, its
 * types and its counts, never record content. Outside the route rules, so named here for the same reason as the operations above.
 */
export const SCHEMA_CONVERT_RUN_OPERATION = 'schema.convert.run';

/**
 * What a personal view's own lifecycle does (Q-531), written by the shared view acts for REST and MCP alike (`spaces/view-acts.ts`), outside the
 * route rules, so named here for the same reason as the operations above. A row records the owner key and the member COUNT and never the view's
 * name or member ids: the audit log is read by an admin, and a view is its owner's.
 */
export const VIEW_OPERATIONS = {
  created: 'view.create',
  updated: 'view.update',
  deleted: 'view.delete',
  copied: 'view.copy',
  claimed: 'view.claim',
  purgedRetiredId: 'space.retired_id.purge',
} as const;

/** Log a failed auth attempt — called explicitly from auth middleware when needed. */
export function logAuthFailure(req: Request): void {
  const fullPath = (req.originalUrl || req.url).split('?')[0];
  logAuditEntryInBackground({
    // Read directly, not captured: this runs synchronously inside the request rather than in a listener, so
    // the context is live here. It is also the entry where the id matters most — a rejected credential is the
    // one thing an operator wants to trace back through the log line by line.
    requestId: currentRequestId() ?? null,
    tokenId: null,
    tokenLabel: null,
    authMethod: null,
    oidcSubject: null,
    ip: requestAddress(req),
    method: req.method,
    path: fullPath,
    spaceId: null,
    operation: AUTH_FAILED_OPERATION,
    status: 401,
    entryId: null,
    durationMs: 0,
  });
}

/**
 * How a caller authenticated, for an audit entry. Exported so the MCP dispatcher derives it the same way
 * this middleware does — MCP writes its own entries (it is not an HTTP route the rules can match), and a
 * second copy of this two-line derivation is how the two surfaces would come to disagree about identity.
 */
export function auditAuthMethod(token: unknown): 'pat' | 'oidc' | null {
  if (!token) return null;
  return isOidc(token) ? 'oidc' : 'pat';
}

/** The OIDC subject behind a token, or null for a PAT. */
export function auditOidcSubject(token: unknown): string | null {
  return isOidc(token) ? token.id.replace(/^oidc:/, '') : null;
}
