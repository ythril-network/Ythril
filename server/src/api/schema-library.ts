/**
 * Instance-level schema library CRUD API.
 *
 * Provides reusable TypeSchema definitions that spaces can reference via
 * `$ref: "library:<name>"` in their typeSchemas instead of duplicating
 * schema definitions inline.
 *
 * Routes (authenticated):
 *   GET    /api/schema-library                        — list all entries
 *   GET    /api/schema-library/:name                  — get a single entry
 *   GET    /api/schema-library/:name/usages           — list space $ref usages
 *   POST   /api/schema-library                        — create a new entry
 *   PUT    /api/schema-library/:name                  — create or replace an entry
 *   PATCH  /api/schema-library/:name/publish          — publish or unpublish an entry
 *   DELETE /api/schema-library/:name                  — remove an entry
 *   GET    /api/schema-library/catalogs               — list foreign catalog links
 *   POST   /api/schema-library/catalogs               — add a foreign catalog link
 *   DELETE /api/schema-library/catalogs/:name         — remove a foreign catalog link
 *   GET    /api/schema-library/catalogs/:name/entries — browse a foreign catalog (proxied)
 *   GET    /api/schema-library/catalogs/:name/entries/:entryName — preview one foreign entry
 *   GET    /api/schema-library/groups                 — list distinct schema group names
 *   POST   /api/schema-library/groups/:group/apply    — apply all entries in a group to a space
 *   PUT    /api/schema-library/groups/:group/namespace — set the RDF namespace of a group's entries (Q-748)
 *   DELETE /api/schema-library/groups/:group/namespace — remove it
 *   POST   /api/schema-library/export-space           — export a space's typeSchemas as a named group
 *
 * Routes (unauthenticated, public):
 *   GET    /api/schema-library/public                 — index of published entries
 *   GET    /api/schema-library/public/:name           — a single published entry
 */

import { voteOnSchemaEditIfNetworked, type WriteCaller } from '../spaces/meta-update.js';
import { unitCheckOfOwnTypeEdit } from '../spaces/own-type-edit-unit-check.js';
import { carriesChangeRefusalOfEntry } from '../spaces/carries-change.js';
import { commitOwnMetaEdit } from '../spaces/effective-meta.js';
import { Router, type Response } from 'express';
import { isDeepStrictEqual } from 'node:util';
import { boundedJson } from '../util/bounded-read.js';
import { requireAuth, requireAdminMfa, acceptSchemaLibraryToken } from '../auth/middleware.js';
import { globalRateLimit, timedRateLimit } from '../rate-limit/middleware.js';
import { getSchemaLibrary, saveSchemaLibrary, getConfig, getSchemaCatalogs, saveSchemaCatalogs } from '../config/loader.js';
import { isSsrfSafeUrl, ssrfSafeFetch } from '../util/ssrf.js';
import { z } from 'zod';
import {
  InlineTypeSchemaZ, LIBRARY_SCHEMA_KEYS, libraryDeletePathProblem, parseInlineDefinition, withTypeSchemas, typeSchemasRefusal, typeSchemasRefusalBody,
  entryDeclarationRefusal, type ParsedLibraryEntry,
} from '../spaces/body-schemas.js';
import { reservedEdgeNames } from '../spaces/reserved-edge-names.js';
import { withReferences } from '../spaces/library-references.js';
import { TYPE_NAME_MAX, rdfIsOn } from '@ythril-network/schema/internal';
import type { SchemaCatalog, KnowledgeType } from '../config/types.js';
import { KNOWLEDGE_TYPES } from '../config/types.js';
import { libraryUsages } from '../spaces/library-usages.js';
import { shippedLibraryEntries } from '../config/shipped-library-entries.js';
import { announceSpaceMetaStored } from '../spaces/meta-stored-listeners.js';
// A save changes what every space linking the entry validates against, so its fingerprint: each keeps its new version (Q-735).
import { keepSnapshotsOfSpacesLinking } from '../spaces/schema-snapshot-store.js';
import { mergeTypeDefinition } from '../spaces/meta-fields.js';
import { applyDeleteFields, validateDeleteFields } from '../brain/delete-fields.js';
import { log, peerText, peerList, refusalOfParse, NAME_QUOTED } from '../util/log.js';
import { notFoundSentence } from '../util/errors.js';
import { sendLostSpace } from './write-target-answer.js';
import { restartSchemaConvertInTurn } from '../sync/governance.js';
import { schemaRoomRefusal } from '../spaces/schema-room.js';
import { currentLibraryState, libraryNamespaces, libraryRdfGuard, namespaceOfGroup, spaceEditRdfGuard } from '../spaces/library-terms.js';
import { deleteNamespace, forgetNamespacesOfEmptyGroups, putNamespace } from './schema-library-namespaces.js';

export const schemaLibraryRouter = Router();

/**
 * What a save of library entries `names` owes every space that links one of them, whose fingerprint it moved (refs are inlined into it): the
 * space keeps its new schema version (`keepSnapshotsOfSpacesLinking`, Q-735), and an unfinished conversion run of the space is restarted toward
 * the schema the edit left (`Q-746`, design 2.1, 5.2) — a library edit converts nothing, and without the restart the types the run had not
 * finished would be converted toward a schema that is gone. One call, so no library door keeps the one and drops the other.
 */
function afterLibraryEdit(names: readonly string[]): void {
  keepSnapshotsOfSpacesLinking(names);
  const usages = libraryUsages(getConfig().spaces);
  const linking = [...new Set(names.flatMap(n => (usages.get(n) ?? []).map(u => u.spaceId)))];
  void restartSchemaConvertInTurn(linking);
  // The entry is the type of each space that links it, so the marks they run on changed with it: their followers (the restamp of converted values)
  // are told as for a stored meta write, which this edit is not (`updateSpace` announces only its own).
  for (const spaceId of linking) announceSpaceMetaStored(spaceId);
}

/**
 * Save `next` as the library unless the change would rename an RDF-enabled linking space's terms without `rebase`, or give two of its
 * terms one address (Q-748, `libraryRdfGuard`): then answer the 409 and store nothing. Every library write that changes entries saves here.
 */
function savedUnlessRdfRefuses(next: ParsedLibraryEntry[], rebase: boolean, res: import('express').Response): boolean {
  const refused = libraryRdfGuard(getConfig().spaces, currentLibraryState(), { library: next, namespaces: libraryNamespaces() }, rebase);
  if (refused) { res.status(refused.status).json(refused.body); return false; }
  saveSchemaLibrary(next);
  forgetNamespacesOfEmptyGroups(next);
  return true;
}

// ── Rate limiters ──────────────────────────────────────────────────────────

/** 60 req/min per IP for unauthenticated public read endpoints. */
const publicRateLimit = timedRateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Rate limit exceeded.' },
});

/** 20 req/min per IP for catalog proxy (each call makes an outbound fetch). */
const catalogProxyRateLimit = timedRateLimit({
  windowMs: 60_000,
  max: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Catalog proxy rate limit exceeded.' },
});

// ── Validation ─────────────────────────────────────────────────────────────

const MAX_LIBRARY_ENTRIES = 500;
const MAX_CATALOGS = 50;
const CATALOG_PROXY_TIMEOUT_MS = 8_000;

/**
 * Zod schema for the inline TypeSchema stored in library entries.
 *
 * It is the INLINE type definition and nothing else different (`Q-215`): the keys are READ OUT of the inline branch of `TypeSchemaZ`
 * (`spaces/body-schemas.ts`), never restated here. This file used to carry a hand-built copy "kept in step by a comment", and the copy
 * drifted: it lacked `description` and `whenDuePasses`, accepted a ReDoS naming pattern, knew nothing of the collection an entry is
 * filed under, and its PATCH merged two keys of the eight it accepted. The property grammar, the pattern rule and the endpoints
 * grammar are the inline body's own, so a value one door accepts and the other refuses cannot arise from here.
 *
 * `$ref` is not permitted inside a library entry (no recursive references).
 *
 * ## `retention` is refused ON PURPOSE, and says so
 *
 * A library entry is referenced by any number of spaces, and a delete policy is not a property of a shape — so a
 * window belongs to a type IN a space, never to the library definition. That decision predates this comment and is
 * already documented in `04-brain-api.md`; the client strips the field before saving to the library
 * (`typeSchemaFromState(..., { withRetention: false })`).
 *
 * What was missing was the explanation at the point of refusal. `.strict()` alone answers `Unrecognized key(s) in
 * object: 'retention'`, which tells a direct API caller that a field valid one place is invalid here and nothing
 * about why. Declaring the key with a message that fails is uglier than omitting it, and worth it: the alternative
 * is a caller reading the Zod error and concluding it is a bug.
 *
 * Anything else unrecognised still falls through to `.strict()`, because a generic rejection is the right answer for
 * a genuine typo — this is only for the one field whose absence is a design decision rather than an oversight.
 */
export const LibraryTypeSchemaZ = z.object({
  ...InlineTypeSchemaZ.shape,
  retention: z.never({
    message: 'retention cannot be set on a schema-library entry: one entry is referenced by any number of spaces, '
      + 'and a delete window belongs to a type in a space rather than to the shape. Set it on the type after '
      + 'resolving the $ref to an inline definition, or use the space-wide recordTtlDays.',
  }).optional(),
}).strict();

/** One entry's schema, parsed with the collection the entry is filed under — what every door of the library stores. */
const parseLibraryEntrySchema = (kind: KnowledgeType, schema: unknown) => parseInlineDefinition(LibraryTypeSchemaZ, kind, schema);

/** The status a schema the save doors refuse is answered with (a `$ref` or a label declaration, `typeSchemasRefusal`), as at every other door. */
const SCHEMA_REFUSED_STATUS = 422;

/**
 * Answers a library save whose entry contradicts itself (an inverse name beside `symmetric`, and the rest of what one label decides alone) as every
 * save door answers a label declaration: 422, `label_declaration_refused` and each cause by id (Q-775 review F1), and says it did. THE one asker of
 * the three saves of an entry (POST, PUT, PATCH), so a fourth cannot answer a bare `{ error }` the client could not word.
 */
function answeredIfEntryContradicts(res: Response, kind: KnowledgeType, typeName: string, schema: unknown): boolean {
  const refusal = entryDeclarationRefusal(kind, typeName, schema);
  if (!refusal) return false;
  res.status(SCHEMA_REFUSED_STATUS).json(typeSchemasRefusalBody(refusal));
  return true;
}

/** Name must be URL-safe and reasonably short. Allows uppercase, dots, dashes, underscores. */
const LIBRARY_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/;

/** What a 400 for a name the pattern refuses says — read from the pattern's own meaning, never a second statement of it. */
const LIBRARY_NAME_REFUSAL = 'Invalid library entry name. It must start with a letter or a digit and contain only letters, digits, dots, dashes and underscores (200 characters at most).';

/**
 * Why an entry cannot be filed under another kind, or `undefined` when it can: a space that references it as a type of its OWN kind
 * would, after the change, take fields that only mean something on another collection (`Q-215`). Named by space, so the operator knows
 * which reference to move first.
 */
function kindChangeRefusal(name: string, newKind: KnowledgeType): string | undefined {
  const holding = (libraryUsages(getConfig().spaces).get(name) ?? []).filter(u => u.knowledgeType !== newKind);
  if (holding.length === 0) return undefined;
  const spaces = [...new Set(holding.map(u => u.spaceId))];
  return `Library entry '${name}' is referenced as a ${holding[0]!.knowledgeType} type by ${peerList(spaces, ', ')} and cannot be filed under ${newKind}: `
    + 'those spaces would run fields that only mean something on another collection. Move the references first.';
}

export const LibraryEntryBodyZ = z.object({
  name: z.string().min(1).max(200).regex(LIBRARY_NAME_RE, 'name must start with an alphanumeric character and contain only letters, digits, dots, dashes, or underscores'),
  knowledgeType: z.enum(KNOWLEDGE_TYPES),
  // A library entry names a type a space will declare: the per-type maps' own bound, read from where it is declared.
  typeName: z.string().min(1).max(TYPE_NAME_MAX),
  schema: LibraryTypeSchemaZ,
  description: z.string().max(1000).optional(),
  schemaGroup: z.string().min(1).max(200).optional(),
  published: z.boolean().optional(),
  sourceUrl: z.string().url().max(2048).optional(),
  sourceCatalog: z.string().max(200).optional(),
});

/** Body for PUT (name comes from the URL param). */
export const LibraryEntryPutBodyZ = z.object({
  knowledgeType: z.enum(KNOWLEDGE_TYPES),
  typeName: z.string().min(1).max(TYPE_NAME_MAX),
  schema: LibraryTypeSchemaZ,
  /** Pass null to explicitly clear a previously set description. */
  description: z.string().max(1000).nullable().optional(),
  /** Pass null to explicitly clear a previously set group. */
  schemaGroup: z.string().min(1).max(200).nullable().optional(),
  published: z.boolean().optional(),
  sourceUrl: z.string().url().max(2048).nullable().optional(),
  sourceCatalog: z.string().max(200).nullable().optional(),
  /** Q-748: rename the RDF terms of a linking RDF-enabled space on purpose (the edit is refused 409 `rdf_term_rename` without it). */
  rebase: z.literal(true).optional(),
});

/**
 * Body for `PATCH /:name` — every field optional, and `schema` MERGES.
 *
 * The gap this closes, reported by an integrator: `PUT` requires `knowledgeType`, `typeName` and the whole
 * `schema`, and replaces `schema` wholesale. So adding one optional property meant resending the type name,
 * the description and **every pre-existing property** — precisely the shape in which a property gets dropped
 * by accident. They had resorted to asserting afterwards that nothing was lost and no enum had narrowed,
 * which is a workaround for a missing merge.
 *
 * `deleteFields` rather than a new convention: the brain record routes already use dot-notation paths for
 * removal, so an integrator who has used `PATCH .../facts/:id` already knows this. Two vocabularies for
 * one operation is how they diverge.
 */
export const LibraryEntryPatchBodyZ = z.object({
  knowledgeType: z.enum(KNOWLEDGE_TYPES).optional(),
  typeName: z.string().min(1).max(200).optional(),
  schema: LibraryTypeSchemaZ.optional(),
  description: z.string().max(1000).nullable().optional(),
  schemaGroup: z.string().min(1).max(200).nullable().optional(),
  published: z.boolean().optional(),
  sourceUrl: z.string().url().max(2048).nullable().optional(),
  sourceCatalog: z.string().max(200).nullable().optional(),
  /** Dot paths inside `schema`: `propertySchemas.<key>`, `namingPattern`, `propertySchemas`. */
  deleteFields: z.array(z.string().min(1).max(300)).max(100).optional(),
  /** Q-748: as on PUT. */
  rebase: z.literal(true).optional(),
}).strict();

/** Body for PATCH /:name/publish */
export const PublishPatchZ = z.object({
  published: z.boolean(),
});

/** Body for POST /catalogs */
const CATALOG_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
export const CatalogBodyZ = z.object({
  name: z.string().min(1).max(100).regex(CATALOG_NAME_RE, 'catalog name must start with an alphanumeric character and contain only letters, digits, dots, dashes, or underscores'),
  url: z.string().url().max(2048)
    .refine(u => { try { return new URL(u).protocol === 'https:'; } catch { return false; } }, { message: 'Catalog URL must use HTTPS.' })
    .refine(u => isSsrfSafeUrl(u), { message: 'Catalog URL must not target private IPs, loopback, or cloud metadata endpoints.' }),
  description: z.string().max(500).optional(),
  /** Bearer token forwarded when proxying requests to this catalog's /public endpoint. */
  accessToken: z.string().min(1).max(500).optional(),
});

// ── GET / — list all library entries ──────────────────────────────────────

schemaLibraryRouter.get('/', globalRateLimit, requireAuth, (_req, res) => {
  // `usageCounts` beside the entries rather than on them: an entry is also what a client sends back on a write,
  // and a derived count on it would be a field the write has to refuse or strip (Q-112).
  // `shipped` beside them for the same reason (Q-950): the names of the entries this build ships that the library holds, so a client can
  // show those under a translated name. Seeding adds only a name the library lacks, so an admin who deleted a shipped entry and made their
  // own under that name keeps theirs: an entry is the shipped one only while its type name and kind are the shipped file's (an edited
  // description or schema is still the shipped entry, a replaced meaning is not).
  const used = libraryUsages(getConfig().spaces);
  const entries = getSchemaLibrary();
  const held = new Map(entries.map(e => [e.name, e]));
  const shipped = shippedLibraryEntries()
    .filter(s => { const mine = held.get(s.name); return mine !== undefined && mine.typeName === s.typeName && mine.knowledgeType === s.knowledgeType; })
    .map(s => s.name).sort();
  res.json({ entries, usageCounts: Object.fromEntries(entries.map(e => [e.name, used.get(e.name)?.length ?? 0])), shipped });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Public endpoints — unauthenticated, rate-limited
//  MUST be registered before GET /:name to avoid the generic pattern
//  shadowing these literal paths.
// ─────────────────────────────────────────────────────────────────────────────

// ── GET /public — index of published entries ─────────────────────────────

schemaLibraryRouter.get('/public', publicRateLimit, acceptSchemaLibraryToken, (_req, res) => {
  const published = getSchemaLibrary()
    .filter(e => e.published)
    .map(({ name, knowledgeType, typeName, description, updatedAt }) => ({
      name, knowledgeType, typeName, description, updatedAt,
    }));
  res.json({ entries: published });
});

// ── GET /public/:name — a single published entry ─────────────────────────

schemaLibraryRouter.get('/public/:name', publicRateLimit, acceptSchemaLibraryToken, (req, res) => {
  const name = req.params['name'] as string;
  const entry = getSchemaLibrary().find(e => e.name === name);

  if (!entry || !entry.published) {
    res.status(404).json({ error: notFoundSentence('Published schema library entry', name) });
    return;
  }

  // Return the full entry (schema + metadata) so consumers can import it
  res.json({ entry: { name: entry.name, knowledgeType: entry.knowledgeType, typeName: entry.typeName, schema: entry.schema, description: entry.description, updatedAt: entry.updatedAt } });
});

// ── GET /catalogs — list catalog links ────────────────────────────────────
// Must precede GET /:name to avoid 'catalogs' being treated as a library entry name.
schemaLibraryRouter.get('/catalogs', globalRateLimit, requireAuth, (_req, res) => {
  // Never expose stored accessToken values — return a boolean flag instead
  const catalogs = getSchemaCatalogs().map(({ accessToken, ...rest }) => ({
    ...rest,
    hasAccessToken: !!accessToken,
  }));
  res.json({ catalogs });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Schema group endpoints — must precede GET /:name
// ─────────────────────────────────────────────────────────────────────────────

// ── GET /groups — list all distinct schema groups ─────────────────────────

schemaLibraryRouter.get('/groups', globalRateLimit, requireAuth, (_req, res) => {
  const library = getSchemaLibrary();
  const groupMap = new Map<string, number>();
  for (const entry of library) {
    if (entry.schemaGroup) {
      groupMap.set(entry.schemaGroup, (groupMap.get(entry.schemaGroup) ?? 0) + 1);
    }
  }
  const namespaces = getConfig().schemaLibraryNamespaces ?? {};
  const groups = Array.from(groupMap.entries())
    .map(([name, count]) => ({ name, count, ...(namespaceOfGroup(namespaces, name) ? { namespace: namespaceOfGroup(namespaces, name) } : {}) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  res.json({ groups });
});

// ── PUT|DELETE /groups/:group/namespace — the RDF namespace of a group's entries (Q-748, `schema-library-namespaces.ts`) ──

schemaLibraryRouter.put('/groups/:group/namespace', globalRateLimit, requireAdminMfa, (req, res) => putNamespace(req, res, afterLibraryEdit));
schemaLibraryRouter.delete('/groups/:group/namespace', globalRateLimit, requireAdminMfa, (req, res) => deleteNamespace(req, res, afterLibraryEdit));

// ── POST /export-space — export a space's typeSchemas as a named group ────
//
//  Body: { spaceId: string; groupName: string; namePrefix?: string }
//  Creates (or updates) one library entry per inline type schema found in the
//  space's meta.typeSchemas.  Entries tagged with `$ref` are skipped (they are
//  already backed by a library entry).  Entry names are derived as:
//    <namePrefix|groupName>-<knowledgeType>-<typeName>   (sanitised)
//  Returns the list of created/updated entries.

export const ExportSpaceBodyZ = z.object({
  spaceId: z.string().min(1).max(200),
  groupName: z.string().min(1).max(200),
  namePrefix: z.string().min(1).max(200).optional(),
});

schemaLibraryRouter.post('/export-space', globalRateLimit, requireAdminMfa, (req, res) => {
  const parsed = ExportSpaceBodyZ.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json(refusalOfParse(parsed.error));
    return;
  }

  const { spaceId, groupName, namePrefix } = parsed.data;
  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === spaceId);
  if (!space) {
    sendLostSpace(req, res, spaceId);
    return;
  }

  const typeSchemas = space.meta?.typeSchemas;
  if (!typeSchemas) {
    res.json({ created: 0, updated: 0, entries: [] });
    return;
  }

  const prefix = (namePrefix ?? groupName)
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 100);

  // A COPY (review finding 6): the export pushes and replaces entries, and the cached array is what the guard compares against and every
  // reader validates by until a save; a refused export must leave it as it was. Entries are replaced by new objects, never changed in place.
  const library = [...getSchemaLibrary()];
  const now = new Date().toISOString();
  const kts = KNOWLEDGE_TYPES;
  const resultEntries: ParsedLibraryEntry[] = [];
  let created = 0;
  let updated = 0;
  // What the export left out or changed, and why (`Q-215`): a space can hold a schema stored before a rule existed (config.json, an
  // import, a peer), and exporting it must not launder it into the library — where every space that references the entry would run
  // the pattern — nor carry a `retention` window the library refuses on every other door.
  const skipped: { type: string; reason: string }[] = [];
  const retentionDropped: string[] = [];

  for (const kt of kts) {
    const ktMap = typeSchemas[kt];
    if (!ktMap) continue;
    for (const [typeName, schema] of Object.entries(ktMap)) {
      // Skip $ref entries — they already point at a library entry
      if ('$ref' in schema) continue;

      // The library's own parse of what would be stored: `retention` is taken off (a window belongs to a type in a space, never to a shape)
      // and said so; a type the library would refuse is left out, naming it and why.
      const { retention, ...withoutRetention } = schema as Record<string, unknown>;
      const checked = parseLibraryEntrySchema(kt, withoutRetention);
      if (!checked.ok) {
        skipped.push({ type: `${kt}:${peerText(typeName, { max: 200 })}`, reason: peerText(checked.message, { max: 300 }) });
        continue;
      }
      // A type that contradicts itself would be refused by the entry's own save: left out, saying why (the sentence; a skip has no causes).
      const contradicts = entryDeclarationRefusal(kt, typeName, checked.schema);
      if (contradicts) {
        skipped.push({ type: `${kt}:${peerText(typeName, { max: 200 })}`, reason: peerText(contradicts.message, { max: 300 }) });
        continue;
      }
      if (retention !== undefined) retentionDropped.push(`${kt}:${peerText(typeName, { max: 200 })}`);

      const safeName = typeName.toLowerCase().replace(/[^a-z0-9_.-]/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 80);
      const entryName = `${prefix}-${kt}-${safeName}`.slice(0, 200);

      const existingIdx = library.findIndex(e => e.name === entryName);

      // Inline schema (no $ref), as the library parses it.
      const inlineSchema = checked.schema;

      // The entry this export would replace keeps what its marks mean, as its PUT does: a type that would change them is left out, saying why.
      const marked = existingIdx === -1 ? undefined : carriesChangeRefusalOfEntry(typeName, library[existingIdx]!.schema, inlineSchema, entryName);
      if (marked) { skipped.push({ type: `${kt}:${peerText(typeName, { max: NAME_QUOTED })}`, reason: marked.body.error }); continue; }

      if (existingIdx === -1) {
        if (library.length >= MAX_LIBRARY_ENTRIES) {
          // Stop if limit reached — still return what was exported so far
          break;
        }
        const newEntry: ParsedLibraryEntry = {
          name: entryName,
          knowledgeType: kt,
          typeName,
          schema: inlineSchema,
          schemaGroup: groupName,
          createdAt: now,
          updatedAt: now,
        };
        library.push(newEntry);
        resultEntries.push(newEntry);
        created++;
      } else {
        const updatedEntry: ParsedLibraryEntry = {
          ...library[existingIdx]!,
          knowledgeType: kt,
          typeName,
          schema: inlineSchema,
          schemaGroup: groupName,
          updatedAt: now,
        };
        library[existingIdx] = updatedEntry;
        resultEntries.push(updatedEntry);
        updated++;
      }
    }
  }

  if (!savedUnlessRdfRefuses(library, false, res)) return;
  afterLibraryEdit(resultEntries.map(e => e.name));
  res.json({
    created, updated, entries: resultEntries,
    ...(skipped.length ? { skipped } : {}),
    ...(retentionDropped.length ? { retentionDropped, retentionNote: 'a retention window belongs to a type in a space, not to a library entry: it was left out of these entries' } : {}),
  });
});

// ── POST /groups/:group/apply — apply all entries in a group to a space ───
//
//  Body: { spaceId: string }
//  Creates `$ref: "library:<name>"` entries in the target space's typeSchemas
//  for every library entry that belongs to the specified group.
//  Existing type definitions for matching names are overwritten.

export const ApplyGroupBodyZ = z.object({
  spaceId: z.string().min(1).max(200),
  /** Q-748: rename the RDF terms of the space on purpose (the apply is refused 409 `rdf_term_rename` without it). */
  rebase: z.literal(true).optional(),
});

schemaLibraryRouter.post('/groups/:group/apply', globalRateLimit, requireAdminMfa, async (req, res) => {
  const group = req.params['group'] as string;
  const parsed = ApplyGroupBodyZ.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json(refusalOfParse(parsed.error));
    return;
  }

  const { spaceId } = parsed.data;
  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === spaceId);
  if (!space) {
    sendLostSpace(req, res, spaceId);
    return;
  }

  const groupEntries = getSchemaLibrary().filter(e => e.schemaGroup === group);
  if (groupEntries.length === 0) {
    res.status(404).json({ error: `No library entries found for group '${peerText(group, { max: NAME_QUOTED })}'` });
    return;
  }

  // Build updated typeSchemas by injecting $ref entries
  const existingMeta = space.meta ?? {};
  const applied = groupEntries.map(entry => ({ knowledgeType: entry.knowledgeType, typeName: entry.typeName, entryName: entry.name }));
  const typeSchemas = withReferences(existingMeta.typeSchemas, applied);
  // Room for the schema with the group's references in it (Q-981): one stored document and the storage quota, as every schema write asks.
  const room = await schemaRoomRefusal(existingMeta, { ...existingMeta, typeSchemas });
  if (room) { res.status(room.status).json(room.body); return; }
  // Review finding 9: the term-clash rule and the rename guard, as every library write that renames a linked term runs them.
  const rdfRefused = spaceEditRdfGuard(spaceId, existingMeta, { ...existingMeta, typeSchemas }, parsed.data.rebase === true);
  if (rdfRefused) { res.status(rdfRefused.status).json(rdfRefused.body); return; }
  // Q-765 (P9): the refusal every save door asks, on the space's map with the group's references in it. The references resolve by
  // construction; an entry's `inverseOf` naming a label the space already has would not, and is refused before anything is priced.
  // Q-770: a relation of a group's entry names a type the way the space names it, so a missing parent is refused here, naming the group that supplies it.
  const declared = typeSchemasRefusal(typeSchemas,
    { reserved: reservedEdgeNames(), before: existingMeta.typeSchemas, rdf: { before: rdfIsOn(existingMeta), after: rdfIsOn(existingMeta) } });
  if (declared) { res.status(SCHEMA_REFUSED_STATUS).json(typeSchemasRefusalBody(declared)); return; }
  // Q-1002 (review of E1, F6): a usual unit that changes through the references is asked what `PUT /schema` asks: the refusal, the price, the count.
  const unitAnswer = await unitCheckOfOwnTypeEdit(res, space, applied, req); if (!unitAnswer) return;

  // Through the own definitions (F-39.2): the group's references land in what this instance defines, so a space
  // whose meta is rebuilt from network layers keeps them.
  // Q-52: a networked space's schema is the network's to decide, as on PATCH — this answers 202 with the round.
  const voted = await voteOnSchemaEditIfNetworked(spaceId, typeSchemas, 'replace', req.authToken as WriteCaller);
  if (voted) { res.status(voted.status).json(voted.body); return; }
  // Parsed like every other write of a type schema: the map is the own definitions' types and `$ref`s to entries of the right kind.
  const updated = commitOwnMetaEdit(spaceId, base => withTypeSchemas(base, withReferences(base.typeSchemas, applied)));

  if (!updated) {
    sendLostSpace(req, res, spaceId);
    return;
  }
  // `Q-746`: applying a group converts nothing, and an unfinished conversion run is restarted toward the schema it leaves (design 2.1, 5.2).
  await restartSchemaConvertInTurn([spaceId]);

  res.json({ applied, count: applied.length, ...unitAnswer });
});

// ── GET /:name — get a single library entry ────────────────────────────────

schemaLibraryRouter.get('/:name', globalRateLimit, requireAuth, (req, res) => {
  const name = req.params['name'] as string;
  const entry = getSchemaLibrary().find(e => e.name === name);
  if (!entry) {
    res.status(404).json({ error: notFoundSentence('Schema library entry', name) });
    return;
  }
  res.json({ entry });
});

// ── POST / — create a new library entry ───────────────────────────────────

schemaLibraryRouter.post('/', globalRateLimit, requireAdminMfa, (req, res) => {
  const parsed = LibraryEntryBodyZ.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json(refusalOfParse(parsed.error));
    return;
  }

  const { name, knowledgeType, typeName, schema: bodySchema, description, schemaGroup, published, sourceUrl, sourceCatalog } = parsed.data;
  const library = getSchemaLibrary();

  if (library.some(e => e.name === name)) {
    res.status(409).json({ error: `Schema library entry '${name}' already exists. Use PUT to update it.` });
    return;
  }

  if (library.length >= MAX_LIBRARY_ENTRIES) {
    res.status(400).json({ error: `Maximum of ${MAX_LIBRARY_ENTRIES} library entries reached. Remove unused entries before adding new ones.` });
    return;
  }

  // The same refusals the inline doors make, with the collection the entry is filed under (`Q-215`).
  const checked = parseLibraryEntrySchema(knowledgeType, bodySchema);
  if (!checked.ok) {
    res.status(400).json({ error: checked.message });
    return;
  }
  if (answeredIfEntryContradicts(res, knowledgeType, typeName, checked.schema)) return;
  const schema = checked.schema;

  const now = new Date().toISOString();
  const entry: ParsedLibraryEntry = {
    name,
    knowledgeType,
    typeName,
    schema,
    ...(description ? { description } : {}),
    ...(schemaGroup ? { schemaGroup } : {}),
    ...(published ? { published } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(sourceCatalog ? { sourceCatalog } : {}),
    createdAt: now,
    updatedAt: now,
  };

  // A new entry can resolve a linked `$ref` that named nothing until now (POST carries no `rebase`: such a write goes by PUT with it).
  if (!savedUnlessRdfRefuses([...library, entry], false, res)) return;
  afterLibraryEdit([entry.name]);
  res.status(201).json({ entry });
});

// ── PUT /:name — create or replace a library entry ────────────────────────

schemaLibraryRouter.put('/:name', globalRateLimit, requireAdminMfa, (req, res) => {
  const name = req.params['name'] as string;

  if (!LIBRARY_NAME_RE.test(name)) {
    res.status(400).json({ error: LIBRARY_NAME_REFUSAL });
    return;
  }

  const parsed = LibraryEntryPutBodyZ.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json(refusalOfParse(parsed.error));
    return;
  }

  const { knowledgeType, typeName, schema: bodySchema, description, schemaGroup, published, sourceUrl, sourceCatalog } = parsed.data;

  const library = getSchemaLibrary();
  const existingIdx = library.findIndex(e => e.name === name);

  if (existingIdx === -1 && library.length >= MAX_LIBRARY_ENTRIES) {
    res.status(400).json({ error: `Maximum of ${MAX_LIBRARY_ENTRIES} library entries reached. Remove unused entries before adding new ones.` });
    return;
  }

  // The same refusals the inline doors make, with the collection the entry is filed under (`Q-215`).
  const checked = parseLibraryEntrySchema(knowledgeType, bodySchema);
  if (!checked.ok) {
    res.status(400).json({ error: checked.message });
    return;
  }
  if (answeredIfEntryContradicts(res, knowledgeType, typeName, checked.schema)) return;
  const schema = checked.schema;
  const stranded = existingIdx === -1 ? undefined : kindChangeRefusal(name, knowledgeType);
  if (stranded) {
    res.status(409).json({ error: stranded });
    return;
  }
  const marked = existingIdx === -1 ? undefined : carriesChangeRefusalOfEntry(typeName, library[existingIdx]!.schema, schema, name);
  if (marked) { res.status(marked.status).json(marked.body); return; }

  const now = new Date().toISOString();
  const isNew = existingIdx === -1;

  if (isNew) {
    const newEntry: ParsedLibraryEntry = {
      name,
      knowledgeType,
      typeName,
      schema,
      ...(description ? { description } : {}),
      ...(schemaGroup ? { schemaGroup } : {}),
      ...(published ? { published } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(sourceCatalog ? { sourceCatalog } : {}),
      createdAt: now,
      updatedAt: now,
    };
    // Guarded too: a new entry can resolve a linked `$ref` that named nothing until now, and so rename that space's term.
    if (!savedUnlessRdfRefuses([...library, newEntry], parsed.data.rebase === true, res)) return;
    afterLibraryEdit([name]);
    res.status(201).json({ entry: newEntry });
  } else {
    const existing = library[existingIdx]!;
    const updatedEntry: ParsedLibraryEntry = {
      ...existing,
      knowledgeType,
      typeName,
      schema,
      // null explicitly clears; undefined preserves existing; string updates
      ...(description === null
        ? { description: undefined }
        : description !== undefined
          ? { description }
          : existing.description !== undefined ? { description: existing.description } : {}),
      ...(schemaGroup === null
        ? { schemaGroup: undefined }
        : schemaGroup !== undefined
          ? { schemaGroup }
          : existing.schemaGroup !== undefined ? { schemaGroup: existing.schemaGroup } : {}),
      ...(published !== undefined ? { published } : {}),
      ...(sourceUrl === null
        ? { sourceUrl: undefined }
        : sourceUrl !== undefined ? { sourceUrl } : existing.sourceUrl !== undefined ? { sourceUrl: existing.sourceUrl } : {}),
      ...(sourceCatalog === null
        ? { sourceCatalog: undefined }
        : sourceCatalog !== undefined ? { sourceCatalog } : existing.sourceCatalog !== undefined ? { sourceCatalog: existing.sourceCatalog } : {}),
      updatedAt: now,
    };
    const updatedLibrary = [...library];
    updatedLibrary[existingIdx] = updatedEntry;
    if (!savedUnlessRdfRefuses(updatedLibrary, parsed.data.rebase === true, res)) return;
    afterLibraryEdit([name]);
    // A library entry is referenced by `$ref` from any number of spaces, so editing one changes what all
    // of them validate against. The audit layer records the scalar metadata plus the property-key names
    // that changed — never the property schemas, which can carry example values.
    req.auditSnapshots = { before: existing, after: updatedEntry };
    res.json({ entry: updatedEntry });
  }
});

// ── PATCH /:name — merge into an existing entry ───────────────────────────────
//
// `PUT` remains the full replace, and is still the right verb when you hold the whole entry. This is for the
// case that produced the report: change one thing without restating everything else.
//
// It does NOT create. A `404` here means "no such entry", which is a different fact from the `404` an
// integrator used to get — that one was Express refusing an unrouted method, and it read as "PATCH is not
// supported" because it was.

schemaLibraryRouter.patch('/:name', globalRateLimit, requireAdminMfa, (req, res) => {
  const name = req.params['name'] as string;

  if (!LIBRARY_NAME_RE.test(name)) {
    res.status(400).json({ error: LIBRARY_NAME_REFUSAL });
    return;
  }

  const parsed = LibraryEntryPatchBodyZ.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json(refusalOfParse(parsed.error));
    return;
  }
  const patch = parsed.data;

  // A patch that names nothing is a request that cannot be carried out, and answering 200 to it would make a
  // no-op indistinguishable from an applied change — the same trap the brain PATCH handlers now refuse.
  const named = Object.keys(patch).filter(k => patch[k as keyof typeof patch] !== undefined);
  if (named.length === 0) {
    res.status(400).json({ error: 'At least one field must be provided' });
    return;
  }

  const library = getSchemaLibrary();
  const idx = library.findIndex(e => e.name === name);
  if (idx === -1) {
    res.status(404).json({ error: notFoundSentence('Library entry', name, { after: '. Use PUT to create one.' }) });
    return;
  }
  const existing = library[idx]!;

  // Merge the schema BY THE KEYS THE BODY ACCEPTS, not by a list kept beside it (`Q-215`): this merged two keys of the eight the body
  // took, so `suppressEmbeddings`, `endpoints` and `functional` were ACCEPTED and then DROPPED — a 200 for an entry that had not
  // changed. A key named replaces what the entry held; `propertySchemas` is the one map that is added to, a named property replacing
  // its namesake and every unnamed one surviving — the merge of one type definition over another (`mergeTypeDefinition`), the same one
  // a network layer's type is laid over the local one with.
  const mergedSchema: Record<string, unknown> = mergeTypeDefinition(existing.schema, (patch.schema ?? {}) as Record<string, unknown>);

  // Removals, applied AFTER the merge so a single request can replace one property and drop another without
  // the order mattering to the caller. Any path inside the schema is deletable, by the one deleter the record routes use; a path that
  // names nothing a schema has is refused naming it, not ignored — a typo'd path that is silently dropped leaves the caller believing
  // a property was removed when it is still validating records.
  const deletable = validateDeleteFields(patch.deleteFields, { keysUnder: 'propertySchemas' });
  if (!deletable.ok) {
    res.status(400).json({ error: deletable.error });
    return;
  }
  const unknownPaths = (patch.deleteFields ?? []).filter(p => libraryDeletePathProblem(p) !== undefined);
  if (unknownPaths.length > 0) {
    res.status(400).json({
      error: `deleteFields paths must start with a key of the schema (${LIBRARY_SCHEMA_KEYS.join(', ')}) — unrecognised: ${peerList(unknownPaths, ', ', { each: 120 })}`,
    });
    return;
  }
  if (patch.deleteFields?.length) {
    applyDeleteFields(mergedSchema, patch.deleteFields);
    // `endpoints` with neither end names no constraint and is refused by the body: taking out its last end takes the whole key out.
    const ends = mergedSchema['endpoints'];
    if (ends && typeof ends === 'object' && Object.keys(ends).length === 0) delete mergedSchema['endpoints'];
  }

  // The result is what the entry becomes, so it is what is checked: the collection the entry will be filed under is the one in the
  // patch, or the one it has.
  // A patch that changes neither the schema nor the kind is not answerable for what the entry already holds (one stored before a rule
  // existed): the schema is checked when the write changes it.
  const finalKind: KnowledgeType = patch.knowledgeType ?? existing.knowledgeType;
  const schemaChanged = !isDeepStrictEqual(mergedSchema, existing.schema ?? {}) || finalKind !== existing.knowledgeType;
  let nextSchema = existing.schema;
  if (schemaChanged) {
    const checked = parseLibraryEntrySchema(finalKind, mergedSchema);
    if (!checked.ok) {
      res.status(400).json({ error: checked.message });
      return;
    }
    if (answeredIfEntryContradicts(res, finalKind, patch.typeName ?? existing.typeName, checked.schema)) return;
    nextSchema = checked.schema;
  }
  const stranded = finalKind !== existing.knowledgeType ? kindChangeRefusal(name, finalKind) : undefined;
  if (stranded) {
    res.status(409).json({ error: stranded });
    return;
  }
  const marked = carriesChangeRefusalOfEntry(patch.typeName ?? existing.typeName, existing.schema, nextSchema, existing.name);
  if (marked) { res.status(marked.status).json(marked.body); return; }

  const now = new Date().toISOString();
  const updated: ParsedLibraryEntry = {
    ...existing,
    ...(patch.knowledgeType !== undefined ? { knowledgeType: patch.knowledgeType } : {}),
    ...(patch.typeName !== undefined ? { typeName: patch.typeName } : {}),
    schema: nextSchema,
    // null clears, a value sets, absent preserves — the same three-way contract PUT already honours for these.
    ...(patch.description === null ? { description: undefined } : patch.description !== undefined ? { description: patch.description } : {}),
    ...(patch.schemaGroup === null ? { schemaGroup: undefined } : patch.schemaGroup !== undefined ? { schemaGroup: patch.schemaGroup } : {}),
    ...(patch.published !== undefined ? { published: patch.published } : {}),
    ...(patch.sourceUrl === null ? { sourceUrl: undefined } : patch.sourceUrl !== undefined ? { sourceUrl: patch.sourceUrl } : {}),
    ...(patch.sourceCatalog === null ? { sourceCatalog: undefined } : patch.sourceCatalog !== undefined ? { sourceCatalog: patch.sourceCatalog } : {}),
    updatedAt: now,
  };

  const next = [...library];
  next[idx] = updated;
  if (!savedUnlessRdfRefuses(next, patch.rebase === true, res)) return;
  afterLibraryEdit([updated.name]);
  // Same reasoning as PUT: this entry is `$ref`d from any number of spaces, so editing it changes what all of
  // them validate against. The audit layer records the scalar metadata and which property KEYS changed, never
  // the property schemas themselves, which can carry example values.
  req.auditSnapshots = { before: existing, after: updated };
  res.json({ entry: updated });
});

// ── GET /:name/usages — list all spaces that $ref this library entry ─────────

schemaLibraryRouter.get('/:name/usages', globalRateLimit, requireAuth, (req, res) => {
  const name = req.params['name'] as string;
  // The same function the list's `usageCounts` comes from, so the two cannot disagree (Q-112).
  res.json({ usages: libraryUsages(getConfig().spaces).get(name) ?? [] });
});

// ── DELETE /:name — remove a library entry ─────────────────────────────────

schemaLibraryRouter.delete('/:name', globalRateLimit, requireAdminMfa, (req, res) => {
  const name = req.params['name'] as string;
  const library = getSchemaLibrary();
  const idx = library.findIndex(e => e.name === name);

  if (idx === -1) {
    res.status(404).json({ error: notFoundSentence('Schema library entry', name) });
    return;
  }

  // Through the guard (review finding 10): a linked namespaced entry's terms fall back to the space's vocab when it goes.
  if (!savedUnlessRdfRefuses(library.filter(e => e.name !== name), req.query['rebase'] === 'true', res)) return;
  afterLibraryEdit([name]);
  res.status(204).end();
});

// ── PATCH /:name/publish — publish or unpublish an entry ─────────────────

schemaLibraryRouter.patch('/:name/publish', globalRateLimit, requireAdminMfa, (req, res) => {
  const name = req.params['name'] as string;
  const library = getSchemaLibrary();
  const idx = library.findIndex(e => e.name === name);

  if (idx === -1) {
    res.status(404).json({ error: notFoundSentence('Schema library entry', name) });
    return;
  }

  const parsed = PublishPatchZ.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json(refusalOfParse(parsed.error));
    return;
  }

  const updated = [...library];
  updated[idx] = { ...updated[idx]!, published: parsed.data.published, updatedAt: new Date().toISOString() };
  saveSchemaLibrary(updated);
  res.json({ entry: updated[idx] });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Foreign catalog link management
// ─────────────────────────────────────────────────────────────────────────────

// ── POST /catalogs — add a new catalog link ───────────────────────────────

schemaLibraryRouter.post('/catalogs', globalRateLimit, requireAdminMfa, (req, res) => {
  const parsed = CatalogBodyZ.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json(refusalOfParse(parsed.error));
    return;
  }

  const catalogs = getSchemaCatalogs();
  if (catalogs.some(c => c.name === parsed.data.name)) {
    res.status(409).json({ error: `Catalog '${parsed.data.name}' already exists.` });
    return;
  }
  if (catalogs.length >= MAX_CATALOGS) {
    res.status(400).json({ error: `Maximum of ${MAX_CATALOGS} catalog links reached.` });
    return;
  }

  const catalog: SchemaCatalog = {
    name: parsed.data.name,
    url: parsed.data.url,
    ...(parsed.data.description ? { description: parsed.data.description } : {}),
    ...(parsed.data.accessToken ? { accessToken: parsed.data.accessToken } : {}),
    createdAt: new Date().toISOString(),
  };
  saveSchemaCatalogs([...catalogs, catalog]);
  // Return catalog without exposing the stored accessToken
  const { accessToken: _at, ...safeCatalog } = catalog;
  res.status(201).json({ catalog: { ...safeCatalog, hasAccessToken: !!catalog.accessToken } });
});

// ── DELETE /catalogs/:name — remove a catalog link ────────────────────────

schemaLibraryRouter.delete('/catalogs/:name', globalRateLimit, requireAdminMfa, (req, res) => {
  const name = req.params['name'] as string;
  const catalogs = getSchemaCatalogs();
  if (!catalogs.some(c => c.name === name)) {
    res.status(404).json({ error: notFoundSentence('Catalog', name, { after: '.' }) });
    return;
  }
  saveSchemaCatalogs(catalogs.filter(c => c.name !== name));
  res.status(204).end();
});

// ─────────────────────────────────────────────────────────────────────────────
//  Catalog proxy — server-side fetch to avoid browser CORS and validate SSRF
// ─────────────────────────────────────────────────────────────────────────────

/** Fetch a foreign URL with timeout and basic safety checks. */
async function proxyCatalogFetch(url: string, accessToken?: string): Promise<{ ok: boolean; status: number; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CATALOG_PROXY_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': 'Ythril-CatalogProxy/1.0' };
    if (accessToken) headers['Authorization'] = `Bearer ${accessToken}`;
    // ssrfSafeFetch (not bare fetch): the catalog URL passed `isSsrfSafeUrl` at creation time, but that
    // is a static string check — it does not resolve DNS and does not re-check redirect targets. A
    // catalog host can rebind to an internal IP, or 3xx-redirect to one (IMDS, internal services), and
    // bare `fetch` defaults to redirect:'follow'. ssrfSafeFetch resolves + pins + re-validates every hop.
    // External catalogs must never reach private space, so allowPrivate stays false (the default).
    const resp = await ssrfSafeFetch(url, { headers, signal: controller.signal });
    clearTimeout(timer);
    const body = await boundedJson<unknown>(resp, 'schema library peer').catch(() => null);
    return { ok: resp.ok, status: resp.status, body };
  } catch (err: unknown) {
    clearTimeout(timer);
    // The cause (a socket's host and port, a resolver's text) is the operator's, in the log; the caller reads our sentence.
    log.warn(`schema-library: catalog fetch of ${peerText(url)} failed: ${peerText(err)}`);
    return { ok: false, status: 502, body: { error: 'Catalog fetch failed; the reason is in the server log.' } };
  }
}

// ── GET /catalogs/:name/entries — browse a foreign catalog (proxied) ─────

schemaLibraryRouter.get('/catalogs/:name/entries', catalogProxyRateLimit, requireAuth, async (req, res) => {
  const catalogName = req.params['name'] as string;
  const catalog = getSchemaCatalogs().find(c => c.name === catalogName);
  if (!catalog) {
    res.status(404).json({ error: notFoundSentence('Catalog', catalogName, { after: '.' }) });
    return;
  }

  // Build the index URL (ensure no double slash)
  const indexUrl = catalog.url.replace(/\/$/, '') + (catalog.url.endsWith('/public') ? '' : '/public');

  const result = await proxyCatalogFetch(indexUrl, catalog.accessToken);
  if (!result.ok) {
    // Normalize all upstream errors to 502 — never forward upstream status codes.
    const outStatus = result.status === 504 ? 504 : 502;
    res.status(outStatus).json(result.body);
    return;
  }
  res.json({ catalog: catalogName, ...( result.body as object) });
});

// ── GET /catalogs/:name/entries/:entryName — preview one foreign entry ────

schemaLibraryRouter.get('/catalogs/:name/entries/:entryName', catalogProxyRateLimit, requireAuth, async (req, res) => {
  const catalogName = req.params['name'] as string;
  const entryName  = req.params['entryName'] as string;

  const catalog = getSchemaCatalogs().find(c => c.name === catalogName);
  if (!catalog) {
    res.status(404).json({ error: notFoundSentence('Catalog', catalogName, { after: '.' }) });
    return;
  }

  const base = catalog.url.replace(/\/$/, '');
  const entryUrl = (base.endsWith('/public') ? base : base + '/public') + '/' + encodeURIComponent(entryName);

  const result = await proxyCatalogFetch(entryUrl, catalog.accessToken);
  if (!result.ok) {
    // Normalize all upstream errors to 502 — never forward upstream status codes.
    const outStatus = result.status === 504 ? 504 : 502;
    res.status(outStatus).json(result.body);
    return;
  }
  res.json({ catalog: catalogName, ...(result.body as object) });
});
