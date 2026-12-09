import type { ToolHandler, ToolContext, ToolResult, ToolSchemas } from './types.js';
import { describeFieldRequirement } from '../../auth/space-field-rights.js';
import { writeSpaceMeta } from '../../spaces/space-meta-write-act.js';
import { refuseFaceWidthChange } from '../../spaces/face-width-change.js';
import { planSpaceCreate, applySpaceCreate } from '../../spaces/space-create.js';
import { listTokens } from '../../auth/tokens.js';
import { BRAIN_COLLECTIONS, UNKNOWN_WRITE_FIELD_ANSWERS } from '../../config/types.js';
import { getConfig } from '../../config/loader.js';
import { canWriteAnywhere } from '../../auth/write-anywhere.js';
import type { TokenRights } from '../../config/rights-shape.js';
import { readSpacesOfCall } from '../../spaces/read-scope.js';
import { spaceMetaAnswer, spaceStatsAnswer, META_RESOLVE_DEFAULT } from '../../spaces/space-meta-answer.js';
import { deleteSpaceData, wipeToolResult } from '../../spaces/delete-space-data.js';
import { spacePurpose, unknownWriteFieldsToReport, spaceActPendingField } from '../../spaces/spaces.js';
import { SPACE_PURPOSE_MAX } from '../../spaces/_shared.js';
import { IRI_MAX, RDF_BASE_EPOCH_MAX } from '@ythril-network/schema';
import { measureSpaceUsage } from '../../spaces/space-usage.js';
import { countRecordsOfSpaces } from '../../spaces/space-counts.js';
import { spaceForWire } from '../../spaces/space-for-wire.js';
import { renameSpaceAct } from '../../spaces/rename.js';
import { toResult } from './networks.js';
import { toolErrorResult } from '../tool-error-text.js';
import { ToolRefusal, toolRefusalOfAct } from '../../util/errors.js';
import { entityTypeStatsAnswer, typeStatsRefusal, TYPE_NAME_MAX } from '../../spaces/entity-type-stats.js';
import { mayReadArea } from '../../auth/reachable-spaces.js';
import { lostSpaceAnswer } from '../../spaces/unknown-space.js';
import { forwardedArgNames } from '../../contract/write-accepts.js';
import { CONVERT_RECORDS_PARAMETER, refusedMetaUpdate, metaUpdateNoticeText } from './schema-update-parts.js';

/** The status a refused or failed space write names in its text, as the REST door answers the same outcome. */
const SPACE_WRITE_STATUS = { notAllowed: 403, conflict: 409, retry: 503, failed: 500 } as const;

export const list_spacesTool: ToolHandler = {
  name: 'list_spaces',
  description: 'List every space this token can reach, with ids, labels, purposes and entry counts. CALL THIS FIRST in an unfamiliar instance: every other tool takes a space id, and the ids are not guessable from the labels.\n\n'
    + 'READ THE `purpose`. It is the space owner telling you what belongs there and how to behave in it — conventions, what to write, what not to. A space with a purpose has one because somebody needed you to follow it.\n\n'
    + 'The counts are what make this a planning tool rather than a directory: an empty space is not worth a recall, and a space with 40 000 records needs a filter rather than a broad query. A space whose count failed has NO `counts` and its id is in `countsIncomplete`, beside `spaces` in the structured answer (absent when every count succeeded): it is not an empty space, so ask `space_stats` for it before leaving it alone. Your personal views are listed by `view_list`, not here: a view is not a space.\n\n'
    + 'STORAGE: `maxGiB` is the space\'s quota and `usageGiB` what its files occupy, the same figures `GET /api/spaces` reports and from the same measurement. `usageGiB` is a FLOOR whenever `usageIncomplete` is present — a directory the instance could not read contributes nothing, and an unreadable space would otherwise be indistinguishable from an empty one. A space with no `maxGiB` has no quota rather than a quota of zero.\n\n'
    + 'Accessibility is per TOKEN. A space absent here is not a space that does not exist; it is one this token holds no rung in.',
  inputSchema: (_s: ToolSchemas) => ({ type: 'object', properties: {}, required: [], additionalProperties: false }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { accessibleSpaces  } = ctx;
    /*
     * Storage, through the SAME measurement REST uses.
     *
     * This tool returned counts and nothing else while `help()` told callers *"Call list_spaces for
     * storage/quota details"* — so a caller who read the authoritative reference and believed it found no
     * storage anywhere on this door. A capability present on one surface and absent from the other, arriving as
     * an omission, and the schema description was the surface that was wrong.
     */
    const usageBySpaceId = await measureSpaceUsage(accessibleSpaces.map(sp => sp.id));
    // A space whose count failed has NO `counts` and is named in `countsIncomplete`, as on `GET /api/spaces?counts=true` (Q-332). It used
    // to be answered `{ facts: 0, entities: 0, edges: 0, chrono: 0 }`, which is what an empty space answers.
    const { countsBySpaceId, countsIncomplete } = await countRecordsOfSpaces(
      accessibleSpaces.map(s => ({ id: s.id, memberIds: readSpacesOfCall(ctx, s.id) })),
    );
    // `purpose` is the field an admin can edit, the one `space_meta` returns, and since 3.0 the only
    // spelling — its `description` alias was removed from every surface in the same release.
    const result = accessibleSpaces.map(s => {
      // Q-320: this instance's answer to a top-level field a write does not take, so an integrator learns the mode BEFORE it writes.
      // `'refuse'`, absent when the space warns — the same convention and the same reader as `GET /api/spaces`.
      const unknownWriteFields = unknownWriteFieldsToReport(s);
      // An owed or running act of the space, for an instance administrator only — the reader `GET /api/spaces` asks too (W17).
      const actPending = spaceActPendingField(getConfig(), s.id, { rights: ctx.rights });
      return {
      ...(actPending ? { actPending } : {}),
      id: s.id,
      label: s.label ?? null,
      purpose: spacePurpose(s) ?? null,
      ...(countsBySpaceId[s.id] ? { counts: countsBySpaceId[s.id] } : {}),
      // `null` rather than an omission: a space with no quota is a FACT about that space, and a missing key
      // reads as "this tool does not report quotas" — which is the misunderstanding this whole change fixes.
      maxGiB: s.maxGiB ?? null,
      usageGiB: usageBySpaceId.get(s.id)?.usageGiB ?? 0,
      // Present only when the figure is a floor, exactly as on REST. An absent field means it is a total.
      ...((usageBySpaceId.get(s.id)?.incomplete.length ?? 0) > 0
        ? { usageIncomplete: usageBySpaceId.get(s.id)!.incomplete }
        : {}),
      ...(unknownWriteFields ? { unknownWriteFields } : {}),
      };
    });
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
      // NAMED, because `structuredContent` must be an object and this tool's text half is a bare array.
      // Naming it here changes nothing about that array: the two halves are the same answer, not the
      // same bytes. `countsIncomplete` rides beside the list here, where the bare array of the text half has no room for it:
      // a space missing from it with no `counts` is the same fact in both halves.
      structuredContent: { spaces: result, ...(countsIncomplete.length > 0 ? { countsIncomplete } : {}) },
    };
  },
};

export const space_statsTool: ToolHandler = {
  name: 'space_stats',
  description: 'Return counts of facts, entities, edges, chrono entries and files for one space, and `embedQueue`, how much of the space is still waiting for its embedding — the cheapest call there is, and the right way to check whether a space holds anything, or is ready to search, before spending a recall on it.\n\n'
    + 'These are TOTALS, not search coverage. A record retired from semantic ranking is counted here and cannot be reached by `recall`, and a record written seconds ago is counted before its embedding exists. So a count that exceeds what a search returns is normal and is not evidence of a broken index.\n\n'
    + '`embedQueue` is `{ pending, processing, failed }`: records queued for their embedding, in flight, and given up on after retrying. A record in it exists; `recall` finds it by its words for a few minutes after it is written (embedding it during the recall), and otherwise not until it is embedded. `pending` normally drains within moments; a `failed` that does not clear means recall is quietly returning less than the space holds, usually a misconfigured embedding endpoint; an unreachable one leaves jobs `pending` with `transientFailures` rising. `list_embed_jobs` lists the jobs themselves. REST stats answers the same `embedQueue`, from the same function.\n\n'
    + 'THE FILES NUMBER IS THE SPACE\'S FILES: not the passages a document was split into, not the record a deleted file leaves behind where the operator keeps one, and not a record whose bytes this instance lost. The REST stats route and a space\'s own shape answer that same number, so a count never depends on which door you asked. `filesAwaitingBytes` is how many records are left out because their bytes are gone from this instance: each waits out its window (a day, or longer for a record with no recorded hash or a restored space) for a peer to deliver the bytes back, and is then removed here only.\n\n'
    + 'Through a personal view (`space: "@name"`) the numbers are the members\' totals combined, so a per-member breakdown means asking each member by id.',
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
          type: 'object',
          properties: {
            space: s.requiredSpace,
          },
          required: ['space'],
          additionalProperties: false,
        }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { callSpace  } = ctx;
    // Built ONCE, by the function REST stats sends the body of, and carried in both halves. Two literals is two places for a
    // field to be added to one of them, which is this whole file's defect with a smaller blast radius.
    const stats = await spaceStatsAnswer(callSpace, readSpacesOfCall(ctx, callSpace));
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify(stats),
      }],
      structuredContent: stats,
    };
  },
};

export const entity_type_statsTool: ToolHandler = {
  name: 'entity_type_stats',
  description: 'How one entity type of a space is filled in: how many entities it holds, how many of them fill each field, and which entity is the newest and which was changed last, by id and name. The REST route `GET /api/spaces/:id/entity-types/:type/stats` answers the same body.\n\n'
    + 'EXACT TYPE ONLY: the entities stored under exactly `type`, never a sub-type (unlike `filter`, whose `type` reads sub-types where the schema relates them). An unchosen version of a record awaiting review is not counted. An unknown type answers `count: 0`.\n\n'
    + 'FILLED IS NOT PRESENT. A field is filled when its value is not null, \'\' or []; a space, 0, false and {} are filled. Completeness counts whether the key is there at all, so a field holding \'\' is complete and not filled.\n\n'
    + 'FIELDS: the keys the type\'s schema declares first, then the keys its records use (found in the first `fieldsSampled` records, so a key used only after them may be missing), at most 50. A declared key nobody fills is listed only where you can read the schema.\n\n'
    + 'BOUNDS, said and never hidden: `count`, `newest` and `lastChanged` are exact up to 200 000 entities; past that `truncated.scan` is set, `count` is the cap and both ends carry `partial: true`. On a large type with many fields the fill is counted over the first `scanned` entities and `truncated.fill` says `{ scanned, of }`: read each fill as a share of `scanned`. A count the store could not finish in time is refused 503 `type_stats_busy`; ask again. Repeating the call costs nothing until an entity of the space is written.\n\n'
    + 'Through a personal view (`space: "@name"`) each member is answered on its own in `members`, never summed.',
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
    type: 'object',
    properties: {
      space: s.requiredSpace,
      type: { type: 'string', minLength: 1, maxLength: TYPE_NAME_MAX, description: 'The entity type, exactly as stored: its sub-types are not counted.' },
    },
    required: ['space', 'type'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { callSpace, args } = ctx;
    try {
      // The body REST sends, from the same function, in both halves.
      const stats = await entityTypeStatsAnswer(callSpace, readSpacesOfCall(ctx, callSpace), String(args['type']), {
        schemaReadable: mid => mayReadArea(ctx.rights, mid, 'schema'),
      });
      return { content: [{ type: 'text' as const, text: JSON.stringify(stats) }], structuredContent: stats };
    } catch (err) {
      const busy = typeStatsRefusal(err);
      if (busy) throw toolRefusalOfAct(busy.status, busy.body.error, busy.body);
      throw err;
    }
  },
};

export const space_metaTool: ToolHandler = {
  name: 'space_meta',
  description:
        // Deliberately NOT the words "reindex state": `mcp-help.test.js` holds that a read-only token is never told
        // the name of a tool it cannot call, and `reindex` is one. Naming the STATE rather than the repair is also
        // the more useful sentence for a reader who cannot perform the repair — `needsReindex` still names the field.
        'What this space DECLARES: its purpose, usage notes, per-type schemas, validation posture and entry '
        + 'counts. Call it before writing to an unfamiliar space, so the write is shaped to what the space '
        + 'expects instead of being refused by it.\n\n'
        + 'DECLARED **AND** ACTUAL, in one answer, because a caller needs both to know what a space is like. '
        + '`declared` is what MAY exist: the types somebody defined, with their naming patterns and required '
        + 'properties. `actualSchema` is what DOES exist: the entity types that actually hold records, the edge '
        + 'labels that really connect which of them, and the count of each. A space can declare twenty types and '
        + 'hold three, or hold records of a type nobody declared.\n\n'
        + 'These were two tools until 5.0 and the split was the defect. Together they do something neither did '
        + 'alone: `actualSchema` comes back in the DECLARED schema\u2019s own format, so a type the space really '
        + 'holds can be PROMOTED into its declared schema without writing the JSON by hand.\n\n'
        + 'The counts and `actualSchema` reflect every write the instance has committed, and a schema edit '
        + 'shows at once — so calling this again after writing is how you see what the write did, and it is '
        + 'cheap to call.\n\n'
        + 'A TYPE LINKED TO THE SCHEMA LIBRARY comes back as `{ "$ref": "library:<name>", ...its definition }` — '
        + 'the link and the fields side by side. Send it back as it came and the link is kept; to change such a '
        + 'type’s fields, change its library entry or drop `$ref` and define the type inline — an edited '
        + 'field beside a `$ref` is refused with the field named, because it would otherwise be lost. '
        + '`resolve: false` returns only the stored `{ $ref }`. `schemaFingerprint` names the schema as it stands (the SHA-256 of its canonical text; the same schema is the same fingerprint on every instance); it is derived, and stripped when the meta is sent back.\n\n'
        + 'WHEN THERE IS SOMETHING TO SAY: `typeHierarchy`, per kind, lists each related type’s DIRECT parents, direct children, equivalents and `disjointWith` (a `type` filter already reads the subtypes) and `ignored`, the relations the space ignores; `schemaSummary` is the short text to read first: each type with its direct parents (`Cat (subTypeOf Animal)`), each edge label with its inverse name and flags (`owns (inverse: ownedBy, functional)`), the fixed `sameAs`/`differentFrom` while RDF is on, and the marked properties; `actualSchema.labelReadings` says the same per label as data, and `inheritedFrom` on a property names the type it comes from; `rdfBaseConflict` is the RDF base a network offers that this space did not take. All are derived and stripped when the meta is sent back.\n\n'
        + 'WHAT `validationMode` MEANS FOR YOUR WRITE: `off` accepts anything but a broken companion key of a marked property (a bad '
        + 'language tag in `label@<tag>`, a `weight@unit` that is no UCUM code or of another kind), which every mode refuses; `warn` accepts the write and '
        + 'reports violations; `strict` REFUSES a write that breaks a schema. With `strictLinkage` on, a '
        + 'reference that does not resolve is refused too. A space with no `typeSchemas` yet accepts every '
        + 'type even on `strict`, because there is nothing to violate — so `strict` plus an empty schema is '
        + 'not a contradiction.\n\n'
        + 'AND A SUBTLETY ON `strict`: it refuses what your change BREAKS, not what was already broken. '
        + 'Editing a record that was invalid before you touched it reports the pre-existing violation and '
        + 'still saves, because refusing would not fix a problem that is already stored.\n\n'
        + '`needsReindex` IS TRUE WHEN THE STORED VECTORS WERE MADE BY A DIFFERENT EMBEDDING MODEL from the '
        + 'one configured now. While it is, `recall` in this space REFUSES with an error and `similar` leaves the space out '
        + '— ranking new queries against another model\'s vectors would return plausible results in the '
        + 'wrong order. `filter` and `graph_traverse` still answer. Treat a true value as the explanation for a '
        + 'refused or empty semantic search, and as something for whoever administers the instance. It stays true '
        + 'until every record has been rebuilt. `reindexRun` is that rebuild\'s progress: `running` while one is '
        + 'going, `remaining` records still to rebuild, `failed` records whose rebuild gave up.\n\n'
        + 'RESPONSE: `purpose` and `usageNotes` (prose written for whoever reads this space), `typeSchemas` '
        + 'per knowledge type, `validationMode`, `strictLinkage`, the entry counts, `needsReindex`, '
        + '`reindexRun`, and `version` — which increments on every meta write and is what a conditional update '
        + 'is checked against.',
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
          type: 'object',
          properties: {
            space: s.requiredSpace,
            resolve: {
              type: 'boolean',
              description: 'Default true: a schema-library type carries its stored `$ref` AND the library entry’s '
                + 'definition beside it. false returns only the stored `{ $ref }`. REST '
                + '`GET /api/spaces/:id/meta?resolve=` takes the same parameter with the same default true.',
            },
          },
          required: ['space'],
          additionalProperties: false,
        }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { callSpace , args } = ctx;
    const space = getConfig().spaces.find(s => s.id === callSpace);
    // The default both doors share (`Q-168`); the answer, from the one function (`Q-95`).
    const resolveRefs = typeof args['resolve'] === 'boolean' ? args['resolve'] : META_RESOLVE_DEFAULT;
    const metaResult = await spaceMetaAnswer({
      spaceId: callSpace, space, memberIds: readSpacesOfCall(ctx, callSpace), resolveRefs, rights: ctx.rights,
    });
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify(metaResult),
      }],
      structuredContent: metaResult,
    };
  },
};

/**
 * Rename a space — the MCP door of `PATCH /api/spaces/:id/rename` (`Q-139`).
 *
 * It was classified as kept off the agent surface, a judgement no owner ruling stood behind, while the rule is that
 * every capability has both doors and the rights matrix decides who uses it. Same caller (`spaceAdmin: true` is the
 * dispatcher's per-space twin of the route's `requireAdminOrSpaceAdminMfaScoped`), same body, and the same answer
 * and refusals, because both call `renameSpaceAct`.
 */
export const space_renameTool: ToolHandler = {
  name: 'space_rename',
  description: 'Rename the space named in `space` to `newId`: every collection, file and index moves, token rights for '
    + 'the space move with it, and each network that carries it keeps syncing it under the name the network knows. '
    + 'Needs instance-admin rights OR administering the space named in `space`. Same answer and refusals as '
    + '`PATCH /api/spaces/:id/rename`: 409 when `newId` exists, or (with `code: space_name_in_use`) when another space '
    + 'already syncs under that name in one of this instance\'s networks, or (with `code: space_being_restored` or '
    + '`space_being_migrated`, at once, nothing registered) while a restore or migration of the instance stands; 400 for a built-in space or an invalid id; '
    + '404 for an unknown space; 503 (with `code: space_still_being_removed`, `retryable: true`) when `newId` is the id of a space deleted a moment ago whose search-index drop is still running, nothing registered. A connection opened before the rename still lists the old id until it reconnects.',
  mutating: true,
  spaceAdmin: true,
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
    type: 'object',
    properties: {
      space: s.requiredSpace,
      newId: {
        type: 'string', minLength: 1, maxLength: 40, pattern: '^[a-z0-9-]+$',
        description: 'The new space id: lowercase letters, digits and hyphens, at most 40.',
      },
    },
    required: ['space', 'newId'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { args: a, callSpace } = ctx;
    const r = await renameSpaceAct(callSpace, { newId: a['newId'] });
    if (r.status === 200) ctx.recordChanges?.({ id: callSpace }, { id: r.space.id });
    return toResult(r.status === 200 ? { status: 200, body: { space: spaceForWire(r.space) } } : r, `Space '${callSpace}' renamed.`);
  },
};

/** What `update_space` declares that is not a change: the space it addresses. Every other declared argument is one the call may carry. */
const NOT_A_SPACE_CHANGE = new Set(['space']);

export const update_spaceTool: ToolHandler = {
  name: 'update_space',
  description: 'Update the label, purpose or face-descriptor width of the specified space. Needs EITHER instance-admin rights OR the '
    + '`admin` rung on all four areas (knowledge, files, schema, dataQuality) of the space named in `space` — '
    + 'administering a different space does not grant this one. `purpose` is the space-level directive MCP '
    + 'clients receive at handshake. Its `description` alias was removed in 3.0 — sending `description` is now '
    + 'rejected, not silently folded into `purpose`. To change the space\'s storage quota you need instance-admin '
    + 'rights and the REST route: `maxGiB` is the space\'s share of the host disk, so it is not a space setting. `faceDescriptorDims` is accepted here and refused by the space\'s STATE rather than by this surface: 409 if the gallery already holds descriptors, or if its index is built at a different width. On a space that has never held a face it succeeds, which is the case an operator was blocked on. On a space in more than one network a `purpose` change opens a round per network and the reply '
    + 'carries `layers` (`applied` or `vote_pending` per network), exactly as `schema_update`\'s does. '
    + '`unknownWriteFields` is THIS instance\'s answer to an argument a write does not take (see its own description); it is applied at once, even on a networked space whose meta changes wait for a vote.',
  mutating: true,
  spaceAdmin: true,
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
          type: 'object',
          properties: {
            space: s.requiredSpace,
            label: { type: 'string', minLength: 1, maxLength: 200, description: 'New display label for the space (1–200 chars).' },
            unknownWriteFields: {
              // `null` is its own branch rather than a value of the enum, as on every nullable argument here: the value set the
              // two doors compare is the string branch's, which is UpdateSpaceBody's enum ('null' clears on both).
              anyOf: [{ type: 'string', enum: [...UNKNOWN_WRITE_FIELD_ANSWERS, ''] }, { type: 'null' }],
              description: 'What THIS instance does with a top-level field a brain write to this space does not take: `refuse` refuses the write and stores nothing; `warn` (also `""` and `null`, which clear the setting) stores the record and names each such field in the answer. It is this instance\'s own setting: it is not shared with networks, never voted on, and each member of a network decides for itself. It is applied at once, also on a networked space whose meta changes wait for a vote. Not the same as a space\'s validation mode, which judges an undeclared property of a record\'s type. `list_spaces` and `space_meta` report it as `refuse` and omit it when the space warns.',
            },
            purpose: { type: 'string', maxLength: SPACE_PURPOSE_MAX, description: `New purpose for the space (max ${SPACE_PURPOSE_MAX} chars) — the space-level directive injected into MCP instructions at handshake.` },
            faceDescriptorDims: {
              type: 'integer', minimum: 64, maximum: 4096,
              description: 'New face-descriptor width: 128 for MobileFaceNet-class models, 512 for ArcFace / AdaFace / FaceNet / EdgeFace. REFUSED BY STATE, NOT BY SURFACE — 409 if this space already holds face descriptors (nothing re-derives a stored face vector, so re-declaring the width would leave every one unmatchable while reporting success), or if its face index is already built at a different width. It SUCCEEDS on a space that has never held a face, which is the case the create-only rule used to block for no reason. READ THIS BEFORE POINTING AN EXTERNAL RECOGNISER AT AN INSTANCE: a space with no width set resolves to 128, and nothing derives it from your endpoint, so a 512-d model against an unset space builds a 128-wide index and skips every descriptor it is handed — one warning per process, silent after that.',
            },
          },
          required: ['space'],
          additionalProperties: false,
        }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    // No second copy of the authorisation rule here. `spaceAdmin: true` is decided in the dispatcher by
    // `spaceAdminRefusal`, against the rights matrix and the space this call names. The `if (!isAdmin)` that
    // used to sit here read the LEGACY boolean, which `ToolContext` says outright nothing should read for a
    // new decision — and left in place it would have refused exactly the space administrator this feature
    // admits, silently, one layer below the guard that let them in.
    const { args: a, callSpace } = ctx;
    const newLabel = typeof a['label'] === 'string' ? a['label'].trim() : undefined;
    const newDesc = typeof a['purpose'] === 'string' ? a['purpose'] : undefined;
    const newDims = typeof a['faceDescriptorDims'] === 'number' ? a['faceDescriptorDims'] : undefined;
    // Present is not truthy: `null` and `''` are how the setting is cleared. The dispatcher's schema has already refused any other value.
    const newUnknownWriteFields = a['unknownWriteFields'] === undefined ? undefined : a['unknownWriteFields'] as 'warn' | 'refuse' | '' | null;
    if (newLabel === undefined && newDesc === undefined && newDims === undefined && newUnknownWriteFields === undefined) {
      // Named from the tool's own schema, as `schema_update`'s is: a new argument is named here by being declared.
      throw new Error(`At least one of ${forwardedArgNames(update_spaceTool, NOT_A_SPACE_CHANGE).join(', ')} must be provided`);
    }
    if (newLabel !== undefined && newLabel.length === 0) throw new Error('label must not be empty');
    if (newDesc !== undefined && newDesc.length > SPACE_PURPOSE_MAX) throw new Error(`purpose must not exceed ${SPACE_PURPOSE_MAX} characters`);
    if (newLabel !== undefined && newLabel.length > 200) throw new Error('label must not exceed 200 characters');
    // `meta.purpose` directly. Until 3.0 this sent `description` and let the planner fold it in — that fold is
    // gone with the alias, so a tool still sending the old spelling would now be dropped by a `.strict()` body
    // rather than rewritten. The planner is the same one the REST route uses, so both doors keep one rule.
    const updates: { label?: string; meta?: { purpose: string }; faceDescriptorDims?: number; unknownWriteFields?: 'warn' | 'refuse' | '' | null } = {};
    if (newLabel !== undefined) updates.label = newLabel;
    if (newUnknownWriteFields !== undefined) updates.unknownWriteFields = newUnknownWriteFields;
    if (newDesc !== undefined) updates.meta = { purpose: newDesc };

    // The state check runs HERE, before the planner, exactly where the REST route puts it — one implementation
    // of the rule, called from both doors, rather than a second copy of the two queries. `runSpaceMetaUpdate`
    // below reports a refusal's status alongside its text, so an agent sees the same 409 a REST caller does.
    if (newDims !== undefined) {
      const current = getConfig().spaces.find(sp => sp.id === callSpace);
      const refusal = await refuseFaceWidthChange(callSpace, newDims, current?.faceDescriptorDims);
      // A `ToolRefusal`, so the dispatcher answers the refusal's own status and writes the prefix once. Thrown as a plain
      // `Error` around an already-built text, it came out as "Error: Error (409): ..." with the status of an unknown failure.
      if (refusal) throw new ToolRefusal(refusal.status, refusal.reason);
      updates.faceDescriptorDims = newDims;
    }

    // Through the planner, NOT `updateSpace` directly — and this was a live governance bypass, not a tidy-up.
    //
    // `updateSpace` folds `description` into `meta.purpose` and bumps the meta version, so writing it here was a
    // META write. On a networked space `PATCH /api/spaces/:id` opens a `meta_change` vote for exactly that edit;
    // this tool applied it immediately. So a directive change made over MCP skipped the vote in precisely the
    // spaces that had voted to govern directive changes — the same *two surfaces, one rule, one weaker* defect the
    // rest of this batch is about, one field over. Found while adding `schema_update` below.
    return await runSpaceMetaUpdate(callSpace, updates, `Space '${callSpace}' updated.`, ctx.rights, ctx.recordChanges, ctx.rateKey);
  },
};

/**
 * The settings write act, and its outcome in words.
 *
 * Both space-writing tools go through here, and here through the act PATCH runs (`spaces/space-meta-write-act.ts`), so neither can drift
 * from the REST route's rules: the same field rungs, refusals, normalisation, price and network vote. The refusal's HTTP status is reported
 * alongside the message rather than translated away — an agent that sees `412` can re-read and retry, where "it failed" leaves it guessing.
 */
async function runSpaceMetaUpdate(
  spaceId: string,
  body: Record<string, unknown>,
  okText: string,
  rights: TokenRights | undefined,
  recordChanges: ToolContext['recordChanges'] | undefined,
  rateKey: string,
): Promise<ToolResult> {
  // The caller as the planner and the notices read it: the rights alone (a tool has no token record of its own here).
  const caller = { ...(rights ? { rights } : {}) };
  const noticeText = metaUpdateNoticeText;

  /*
   * The per-field table the REST door asks in its middleware is asked inside the act, for the reason this function exists at all: two
   * callers, one rule. `PATCH /api/spaces/:id` stopped demanding Space-admin for its whole body on 2026-09-08 and now asks each field's own
   * area; leaving these two tools on the four-area demand would have made a `files` writer able to set a media level through one door and
   * refused through the other.
   *
   * No `If-Match`: MCP has no header to carry one, and absence means "no precondition asked for" — the same default a REST caller gets. A
   * tool parameter for it would be inventing a concurrency protocol for a surface that has not asked for one.
   */
  const answer = await writeSpaceMeta({
    spaceId, body, ifMatch: undefined, caller: { record: caller, rights, instanceAdmin: !!rights?.instanceAdmin }, rateKey,
  });
  if (answer.kind === 'fields-refused') {
    return toolErrorResult(`Not allowed to change ${answer.fields.map(describeFieldRequirement).join(', ')}.`, SPACE_WRITE_STATUS.notAllowed);
  }
  if (answer.kind === 'refused') {
    // The hold of an RDF import is answered as the dispatcher answers every act refusal a writer throws (its status, the body as structured
    // content), as it was before the act caught it.
    if (answer.held) throw answer.held;
    // The sentence, and the refusal's `code` and `step` as the REST body carries them (`schema-update-parts.ts`).
    return refusedMetaUpdate({ status: answer.status, body: answer.body });
  }
  if (answer.kind === 'lost') {
    const lost = lostSpaceAnswer(null, spaceId);
    return toolErrorResult(lost.body.error, lost.status);
  }
  // Q-50: the snapshot pair the REST route hands its audit entry, taken before anything was applied. What the write says beyond its outcome,
  // as REST's body carries it: the structured half is the notice itself and the text says the same in words (`metaUpdateNoticeText`).
  recordChanges?.(answer.audit.before, answer.audit.after);
  const { outcome: result, notice } = answer;
  if (result.outcome === 'vote_pending') {
    // NOT reported as success. The space belongs to a network that votes on meta changes, so nothing is stored yet
    // and an agent that read this as "done" would build on a schema that does not exist.
    const nets = result.rounds.map(r => r.networkLabel).join(', ');
    return {
      content: [{ type: 'text' as const, text:
        `Proposed, NOT yet applied: '${spaceId}' belongs to ${result.rounds.length === 1 ? 'a network' : 'networks'} `
        + `that votes on meta changes (${nets}), so this opened a vote round instead of writing. The change takes `
        + `effect if and when the round concludes in favour.` + noticeText(notice) }],
      structuredContent: { outcome: 'vote_pending', rounds: result.rounds, ...notice },
    };
  }
  return { content: [{ type: 'text' as const, text: okText + noticeText(notice) }], structuredContent: { outcome: 'applied', ...notice } };
}

/**
 * Write a space's type schemas — the second of the three REST-only capabilities that needed an extraction first.
 *
 * ## The report
 *
 * The canary operator listed it among five capabilities a token could HOLD and not exercise, and gave the case that
 * makes it more than ergonomics: they designed an 11-entity / 7-fact / 13-edge / 10-chrono research model with an
 * agent, and the agent could not apply it. `space_meta` reads the schema; nothing wrote it. A sixth instance
 * arrived on 2026-08-12 with the sharper consequence — under `validationMode: 'strict'` a stale enum makes every
 * write fail, and a schema write is the documented way out. So this is the recovery path for a wedged space.
 *
 * ## Why it is not a wrapper
 *
 * `updateSpace()` exists, but `PATCH /api/spaces/:id` wraps it in a chain of refusals: the strict parse, the
 * server-owned strip, the schema-library `$ref` check, and the network vote. A tool calling `updateSpace()` directly
 * would skip all of them — so the chain was extracted first (`spaces/meta-update.ts`, pinned by
 * `space-meta-update-contract.test.js`) and this tool calls it. **Merge semantics are the REST default**: types not
 * mentioned are preserved, a type that is named is replaced whole, and `typeSchemasMode: 'replace'` is how a deletion
 * is expressed.
 */
/**
 * The keys `schema_update` forwards into `meta` — read from the tool's OWN schema, once.
 *
 * `space` and `typeSchemasMode` are the two arguments that are NOT meta: one names the space, the other says
 * how `typeSchemas` combines. Everything else the tool declares is a meta field by construction, so this is a
 * derivation rather than a list, and the omission it replaces cannot recur: a field added to the schema is
 * forwarded by the same commit.
 */
const NOT_META = new Set(['space', 'typeSchemasMode', 'targetNetwork', 'convertRecords']);

/**
 * `save_space` declares `purpose`, which the create body still calls `description` — so it is translated
 * at the call site rather than forwarded, and must not be forwarded under its own name as well.
 */
const NOT_BODY = new Set(['purpose']);

export const schema_updateTool: ToolHandler = {
  name: 'schema_update',
  argumentsJudgedByTheAct: ['convertRecords'],
  description: 'Write a space\'s type schemas (and its other meta fields). Needs EITHER instance-admin rights OR '
    + 'the `admin` rung on the `schema` area of the space named in `space` — holding it on a different space does '
    + 'not grant this one. '
    + 'MERGES by default: types you do not mention are preserved, so editing one type does not require resending '
    + 'the others. Naming a type replaces its whole definition in the layer written (a network\'s composed type still '
    + 'unions layers), so send the complete type as `space_meta` returned it plus your addition: a property you leave '
    + 'out of a named type is dropped. There is no If-Match on this door, so the write is last-writer-wins: read '
    + '`space_meta` again after it. Pass `typeSchemasMode: "replace"` to make the payload authoritative — that is the only way to '
    + 'DELETE a type. Knowledge-type keys are singular: entity, fact, edge, chrono. A `$ref` to a schema-library '
    + 'entry that does not exist is refused (422) rather than silently stored as an empty schema. A linked type '
    + 'may be sent back exactly as `space_meta` returned it — `$ref` beside the entry’s definition — and the '
    + 'link is kept; a CHANGED definition beside a `$ref` is refused (400, naming the field), because the '
    + 'type’s definition is its library entry: edit the entry, or drop `$ref` to define the type inline. RULES (`rules`, and '
    + 'a type\'s own `rules`) are replaced whole with their owner and a rule that could not be applied is refused when '
    + 'saved, naming it; the limits are on the `rules` parameter. On a pub/sub network this instance SUBSCRIBES to, the '
    + 'edit is this instance\'s own: it opens no round, the publisher never sees it, and the publisher\'s schema outranks it. '
    + 'On a space whose other network votes on meta changes this opens a vote round instead of writing — the reply says so, and nothing is '
    + 'stored until the round concludes; `rounds` names each round opened, with the round as the vote list shows it. A space in MORE THAN ONE network gets a round per network and the reply carries '
    + '`layers`: for each network, `applied` (its round passed on this instance\'s own vote) or `vote_pending`; what '
    + 'happens after that (a round that fails, a network\'s layer that outranks the edit) is not in the reply — read '
    + '`space_schema_layers`. When the write sets a key that members on an earlier release refuse (`stampSkew`, `rules`) the '
    + 'reply is still a success and carries a `warnings` row naming the keys and the members behind (their labels only '
    + 'with `networks: read`, otherwise a count): upgrade every instance of the network.',
  mutating: true,
  /*
   * NOT `spaceAdmin: true`, since 2026-09-08, and the REST door is why.
   *
   * `PUT /api/spaces/:id/schema` is the `schema` area's `admin` rung and admits a token holding it. Keeping
   * the four-area demand here would leave one capability reachable through one door and refused through the
   * other, which is the divergence this repo pays most for and always discovers from outside.
   *
   * A space administrator holds `admin` on all four areas, so everyone who reached this tool yesterday still
   * does. What changed is that a token whose only admin rung is `schema` now reaches it on both doors.
   */
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
    type: 'object',
    properties: {
      space: s.requiredSpace,
      typeSchemas: {
        type: 'object',
        description: 'Per knowledge type, a map of type name to its schema. Keys are singular: `entity`, `fact`, '
          + '`edge`, `chrono`. A schema is either `{"$ref": "library:<name>"}` or an inline definition. Its '
          + 'fields are collection-scoped and the complete, current list is the `TypeSchema` block in '
          + '`docs/integration-guide/06a-schema-api.md` — `namingPattern` (entity), `propertySchemas`, '
          + '`retention` (`contentDays` chrono-only), `suppressEmbeddings`, `whenDuePasses` (chrono-only), '
          + '`endpoints`/`functional`/`inverseFunctional`/`inverseOf`/`symmetric`/`transitive` (edge-only), and `rules` — the type\'s own rules, `{ <name>: { rule, message } }`, '
          + 'which belong to the type: a type written without `rules` has none. A field sent on the wrong collection is '
          + 'REFUSED and the message names the one it belongs to.',
      },
      typeSchemasMode: {
        type: 'string', enum: ['merge', 'replace'],
        description: 'How `typeSchemas` combines with what is stored. `merge` (default) adds and updates named '
          + 'types and preserves the rest; naming a type replaces its whole definition, so send it complete; `replace` makes the payload authoritative, so types absent from it are '
          + 'REMOVED. Use `replace` to delete a type.',
      },
      targetNetwork: {
        type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
        description: 'Propose this edit to ONE network carrying the space, as that network\'s definition, instead of '
          + 'editing this instance\'s own — how a clash between two networks is settled (`space_schema_layers` lists '
          + 'them). It merges over that network\'s layer, opens a vote there alone, and lands in its layer on every '
          + 'member once passed. Same as `targetNetwork` on `PATCH /api/spaces/:id`.',
      },
      convertRecords: CONVERT_RECORDS_PARAMETER,
      validationMode: {
        type: 'string', enum: ['off', 'warn', 'strict'],
        description: 'Whether records are validated against the schemas: not at all, warn on violation, or refuse '
          + 'the write.',
      },
      strictLinkage: { type: 'boolean', description: 'Refuse a write whose entity references do not resolve.' },
      purpose: {
        type: 'string', maxLength: SPACE_PURPOSE_MAX,
        description: `The space-level directive injected into MCP instructions at handshake (max ${SPACE_PURPOSE_MAX} chars). Same as `
          + '`meta.purpose` on `PATCH /api/spaces/:id` (and `purpose` on `update_space`); needs the space administrator.',
      },
      usageNotes: { type: 'string', maxLength: 50_000, description: 'Free-text guidance about the space, returned to MCP clients with its meta.' },
      suppressEmbeddings: { type: 'boolean', description: 'Space-level default for suppressing embeddings; a type schema can override it.' },
      whenDuePasses: {
        type: 'string', enum: ['overdue', 'nothing'],
        description: 'Space-level default for what a PASSED chrono due moment means: `overdue` (the built-in '
          + 'behaviour) or `nothing`, which returns the STORED status for entries recording something that '
          + 'happened rather than a deadline. A chrono type schema can override it. Absent leaves it unset, '
          + 'which is the built-in behaviour.',
      },
      stampSkew: {
        type: 'object',
        description: 'The stamp-integrity check: compare a record\'s OWN timestamp property against the server\'s `createdAt` on write '
          + 'and warn (never refuse) when they disagree by more than `warnMinutes` (default 40; `0` DISABLES the check). `properties` names '
          + 'the properties to read, the first that parses wins (default `stampedAt`, `postedAt`). The object is replaced whole: a field '
          + 'you leave out is gone. Same as `meta.stampSkew` on `PATCH /api/spaces/:id`.',
        properties: {
          warnMinutes: {
            type: 'number', minimum: 0, maximum: 525_600,
            description: 'Warn when the record\'s own stamp and the server\'s `createdAt` differ by more than this many minutes. Default 40; `0` disables the check.',
          },
          properties: {
            type: 'array', items: { type: 'string', minLength: 1, maxLength: 200 }, maxItems: 20,
            description: 'Names of the properties holding the record\'s own timestamp, tried in order, the first that parses wins. Default `stampedAt`, `postedAt`.',
          },
        },
        additionalProperties: false,
      },
      rules: {
        type: 'object',
        description: 'Space-level rules every record must satisfy: a map of rule name to `{ rule, message, kinds? }`, `kinds` being the '
          + 'knowledge types the rule governs (omitted: every kind whose record has the fields the rule reads). `rule` is an expression '
          + 'over the record as `self` — `self.title`, `self.type`, `self.description`, `self.tags`, `self.properties.<name>`, and on an '
          + 'edge `self.label` (never its ends) — that must answer true or false; `message` is what a record that breaks it is told. '
          + 'LIMITS: a name is a lower-case letter then letters, digits, `_` and `-` (64 characters at most); a rule at most 1000 '
          + 'characters; a message at most 300; at most 50 rules on the space, 50 on one type, and 50 applying to one record (its '
          + 'type\'s plus the space\'s for its kind). The map is REPLACED whole: send it without a rule to delete it, `{}` to clear '
          + 'them; a type\'s rules are replaced with the type. A rule this instance could not apply — it does not parse, reads a '
          + 'property its type does not declare, calls an unknown function, or need not answer true or false — is REFUSED when the '
          + 'schema is saved, naming the rule. A property the rule reads that a record lacks makes the rule not apply to it. With '
          + '`validationMode: strict` a write that breaks a rule is refused; `warn` reports it; `off` evaluates none. '
          + 'Try one on a record first with `schema_validate`. Same as `meta.rules` on `PATCH /api/spaces/:id`; needs the schema '
          + '`admin` rung, as `validationMode` does.',
      },
      rdf: {
        type: 'object',
        description: 'The space\'s RDF names. OFF until `enabled: true`; nothing changes for the space before. The first enable gives every '
          + 'record the address `<base><kind>/<id>`, `base` being yours or one under the instance\'s public URL named for the space (refused with '
          + '`rdf_base_needed` when the instance has no public URL and you send none). Every write names `enabled`. The base is then FROZEN: a '
          + 'write that omits `base` or `vocab` keeps it, a different `base` or `vocab` is refused with `rdf_base_frozen`. `rebase: true` with a new base changes it on purpose, '
          + 'which changes every address the space gave out: on a space in no network at once; on a shared space it opens a `space_rebase` '
          + 'vote counted like a deletion and lands at the vote\'s deadline (send it alone; one at a time: while one is held, another is '
          + 'refused with `rdf_rebase_pending`). A base another space of this instance already holds with RDF on is refused with `409 rdf_base_shared`, and so is a base that starts '
          + 'another such space\'s base or is started by it (`409 rdf_base_nested`); nothing is saved (also for a rebase onto it): send another base. '
          + 'While on, the space has the edge labels `sameAs` and `differentFrom` without declaring them, and its types may declare `subTypeOf`, '
          + '`equivalentTo` and `disjointWith`; switching off keeps them as plain data (`warnings`: `rdf_switched_off`); switching on answers `rdf_switched_on` with the `schema_validate` dry run (against `current`). '
          + 'Same as `meta.rdf` on `PATCH /api/spaces/:id`; '
          + 'needs the schema `admin` rung.',
        properties: {
          enabled: { type: 'boolean', description: 'Switch the space\'s RDF names on or off; off keeps the base for when it is switched on again.' },
          base: { type: 'string', maxLength: IRI_MAX, description: 'The records\' address prefix: an absolute IRI ending in "/" with no "#". Set once.' },
          vocab: { type: 'string', maxLength: IRI_MAX, description: 'The namespace of the space\'s own type and property names: an absolute IRI ending in "/" with no "#"; `<base>vocab/` when absent. Moves only with the base.' },
          baseEpoch: { type: 'integer', minimum: 0, maximum: RDF_BASE_EPOCH_MAX, description: 'How many times the base was changed; the server keeps its own count and ignores yours.' },
          rebase: { type: 'boolean', enum: [true], description: 'Change the base on purpose (see above). Never stored.' },
        },
        required: ['enabled'],
        additionalProperties: false,
      },
    },
    required: ['space'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    // Authorised by `spaceAdmin: true` in the dispatcher — see the note on `update_space`. The legacy
    // `isAdmin` check that stood here would have refused a space administrator the guard had just admitted.
    const { args: a, callSpace } = ctx;

    /*
     * Everything except `space`/`typeSchemasMode` belongs inside `meta`, which is where the planner's
     * `.strict()` schema expects it. Still built by PICKING rather than spreading `args`: a spread would
     * carry `space` into `meta` and earn a 400 for a field the caller never sent.
     *
     * **The names come from this tool's own `inputSchema`, not from a second list beside it.** They were a
     * hard-coded array of five, and adding `whenDuePasses` to the schema without also adding it there meant
     * the field was declared, accepted by the dispatcher, and then SILENTLY DROPPED before the write — the
     * REST door storing it and this one not, which the y-flows convention `convention-ythril-both-doors-same-parameters` names as worse than either door refusing.
     * The schema is the contract, so the schema is the list.
     */
    const declared = forwardedArgNames(schema_updateTool, NOT_META);
    const meta: Record<string, unknown> = {};
    for (const k of declared) {
      if (a[k] !== undefined) meta[k] = a[k];
    }
    // `convertRecords` alone names no meta, and the planner says so (`convert_needs_meta`) as REST does: an empty `meta` object sent in its place would
    // read as "a meta with nothing in it", and the steps would be held to a schema change that is not there.
    if (Object.keys(meta).length === 0 && a['convertRecords'] === undefined) {
      throw new Error(`At least one of ${declared.join(', ')} must be provided`);
    }

    const body: Record<string, unknown> = Object.keys(meta).length > 0 ? { meta } : {};
    if (a['typeSchemasMode'] !== undefined) body['typeSchemasMode'] = a['typeSchemasMode'];
    if (a['targetNetwork'] !== undefined) body['targetNetwork'] = a['targetNetwork'];
    if (a['convertRecords'] !== undefined) body['convertRecords'] = a['convertRecords'];

    const wrote = Object.keys(meta).join(', ');
    return await runSpaceMetaUpdate(callSpace, body, `Space '${callSpace}' schema updated (${wrote}).`, ctx.rights, ctx.recordChanges, ctx.rateKey);
  },
};

/**
 * Create a space — the last of the five REST-only capabilities that needed an extraction first.
 *
 * ## Why it is not a wrapper over `createSpace()`
 *
 * `createSpace()` has existed all along, which is exactly what made this dangerous rather than easy. The REST route
 * wraps it in checks a direct call skips: the retired-field refusal, the schema-library `$ref`, and the
 * strict-posture seeding. A tool calling it directly would let a token holding `createSpaces` produce spaces that a
 * REST caller could not — an un-seeded space with no validation.
 * That is the *two surfaces, one rule, one weaker* defect this batch closes, so the chain was extracted first
 * (`spaces/space-create.ts`, pinned by `space-create-contract.test.js`) and this calls it.
 *
 * ## `faceDescriptorDims` is on the tool deliberately
 *
 * It is the parameter the canary operator was blocked on for a week. Leaving it off the tool would mean an agent could
 * create a space but never one that works with a 512-float recogniser — the exact shape of their complaint.
 *
 * It used to be described here as **create-only by design**, on the grounds that a populated gallery cannot be
 * re-dimensioned. That reason is sound and the conclusion was too broad: the guard is about STORED VECTORS, and a
 * space that has never held a face has none to strand. `update_space` now accepts it and refuses by state — the
 * same operator asked the question on 2026-08-20, and neither the schema nor the guide covered the empty case.
 * Setting it at creation is still the reliable path, because it is the only one that cannot be refused.
 */
export const save_spaceTool: ToolHandler = {
  name: 'save_space',
  description: 'Create a new space. Needs the createSpaces right (or instance admin), and the token that creates it '
    + 'becomes its administrator. The id is derived from the label when omitted. '
    + 'A new space is seeded with a fully strict schema posture (validationMode: strict, strictLinkage: true) '
    + 'unless you pass meta saying otherwise — with no typeSchemas defined yet that accepts every type, so it does '
    + 'not block an empty space. A personal view is not made here: use `view_create`. '
    + 'Set `faceDescriptorDims` HERE if you are bringing your own recogniser: it can be changed later with `update_space`, but ONLY while the space has never held a face descriptor, so getting it right at creation is the reliable path. Refusals match POST /api/spaces exactly, including 422 for a $ref to a schema-library entry that '
    + 'does not exist, 409 when the id is taken and 409 `rdf_base_shared` (or `rdf_base_nested`, a base that starts the base of another RDF space or is started by it) when `meta.rdf` gives the space a base another space already holds with RDF on (no space is made), and 503 (`structuredContent.code: space_still_being_removed`, `retryable: true`) when the id is that of a space deleted a moment ago whose '
    + 'search-index drop is still running: nothing was written, call again in a few seconds.',
  mutating: true,
  createsSpaces: true,
  inputSchema: (_s: ToolSchemas) => ({
    type: 'object',
    properties: {
      label: {
        type: 'string', minLength: 1, maxLength: 200,
        description: 'Human-readable name for the space, 1 to 200 characters. Required, and it is NOT the '
          + 'identity — the `id` is, and it is derived from this label when you omit one. Two spaces may '
          + 'carry the same label; nothing deduplicates on it. Changing it later never moves data, because '
          + 'nothing is keyed on it.',
      },
      id: {
        type: 'string', minLength: 1, maxLength: 40, pattern: '^[a-z0-9-]+$',
        description: 'Space id — lowercase letters, digits and hyphens. Derived from the label when omitted.',
      },
      purpose: {
        type: 'string', maxLength: SPACE_PURPOSE_MAX,
        description: `The space-level directive injected into MCP instructions at handshake (max ${SPACE_PURPOSE_MAX} chars).`,
      },
      maxGiB: { type: 'number', exclusiveMinimum: 0, description: 'Storage quota in GiB. Omit for unlimited.' },
      faceDescriptorDims: {
        type: 'integer', minimum: 64, maximum: 4096,
        description: 'Face-descriptor width for this space: 128 for MobileFaceNet-class models, 512 for '
          + 'ArcFace / AdaFace / FaceNet / EdgeFace. OMITTING IT DOES NOT MEAN "decide later" — it resolves to '
          + '128, and nothing derives it from the recogniser you configure, so a 512-d model against an unset '
          + 'space builds a 128-wide index and silently skips every descriptor. Changeable afterwards with '
          + '`update_space`, but only while the space has never held a face descriptor.',
      },
      meta: {
        type: 'object',
        description: 'Initial meta: typeSchemas, validationMode, strictLinkage, usageNotes, suppressEmbeddings, whenDuePasses, '
          + 'stampSkew, rules and rdf (the keys `schema_update` takes). An explicit value here wins over the seeded strict defaults.',
      },
    },
    required: ['label'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    // Authorised by `admin: true` in the dispatcher, which refuses this tool unless the token's matrix says
    // `instanceAdmin`. The `if (!isAdmin)` that stood here was a second copy of that rule, reading the legacy
    // boolean — and a second copy of an authorization rule is what this codebase pays most for.
    const { args: a } = ctx;

    // `purpose` is the current name for what the create body still calls `description`. Translated here rather than
    // widening the body schema: the REST field is the deprecated spelling, and a tool that took the deprecated name
    // would be a new surface adopting an old one on the day it is written.
    /*
     * The forwarded names come from this tool's OWN schema, not from an array written beside it.
     *
     * `schema_update` had the same shape and it FAILED: an array of five key names sitting next to a
     * schema that declared six, so `whenDuePasses` was declared, accepted by the dispatcher, and silently
     * dropped before the write. This one is correct today and is the same accident waiting — the two lists
     * have to agree and nothing makes them. `RENAMED` is the only exception, and it is an exception because
     * it is a TRANSLATION rather than an omission.
     */
    const body: Record<string, unknown> = {};
    for (const k of forwardedArgNames(save_spaceTool, NOT_BODY)) {
      if (a[k] !== undefined) body[k] = a[k];
    }
    // `purpose` is the current name for what the create body still calls `description`. Translated here
    // rather than widening the body schema: the REST field is the deprecated spelling, and a tool that took
    // the deprecated name would be a new surface adopting an old one on the day it is written.
    if (a['purpose'] !== undefined) body['description'] = a['purpose'];

    const decision = await planSpaceCreate(body, { rights: ctx.rights ?? null });
    if (!decision.ok) {
      // The sentence, and the refusal's `code` beside it as the REST body carries it (as `schema_update` answers its refusals).
      return refusedMetaUpdate(decision.refusal);
    }

    // The calling token is credited, so it administers what it created (Q-134) — as the REST door credits its caller.
    const result = await applySpaceCreate(decision.plan, { tokenId: ctx.actor?.tokenId ?? null });
    if (result.outcome === 'conflict') {
      // 409, and reported as its own thing rather than as a generic failure: the id being taken is often a successful
      // retry of a request whose response was lost, and an agent that can tell the two apart stops retrying.
      return { ...toolErrorResult(result.error, SPACE_WRITE_STATUS.conflict), structuredContent: { outcome: 'conflict' } };
    }
    if (result.outcome === 'retry') {
      // 503 on REST with `Retry-After`: MCP has no header, so `retryable` rides beside the code in the structured content.
      return { ...toolErrorResult(result.error, SPACE_WRITE_STATUS.retry), structuredContent: { outcome: 'retry', code: result.code, retryable: true } };
    }
    if (result.outcome === 'failed') {
      return toolErrorResult(result.error, SPACE_WRITE_STATUS.failed);
    }

    const s = result.space;
    return {
      content: [{ type: 'text' as const, text:
        `Created space '${s.id}' (${s.label})`
        + `${s.meta?.validationMode ? `, validationMode: ${s.meta.validationMode}` : ''}.` }],
      structuredContent: { outcome: 'created', id: s.id, label: s.label },
    };
  },
};

export const delete_space_dataTool: ToolHandler = {
  name: 'delete_space_data',
  description: 'Empty a space of its DATA while keeping the space itself — its id, label, purpose, schema, '
    + 'rights and network membership all survive. Requires SPACE ADMIN on the space named in `space` — the '
    + 'grant, which is its own right and is not the same as holding the admin rung on all four areas. '
    + 'IRREVERSIBLE: there is no undo and no trash, so `confirm: true` is required, and the call that '
    + 'arrives carrying it is the call that runs. Throttled to five calls a minute, on both doors.\n\n'
    + 'ON A NETWORKED SPACE IT OPENS A VOTE in every network that holds the space, and this instance votes yes. '
    + 'Where that yes decides — a club, a pub/sub network this instance publishes, a network where it is the only '
    + 'member — the round passes at once and the space is wiped HERE IN THIS CALL (`status: wiped`, with the counts), '
    + 'and on every other member when it applies the round. Elsewhere nothing is wiped yet (`status: vote_pending`): '
    + 'the wipe happens on every member when a round passes, and a single veto stops it there. A pub/sub SUBSCRIBER '
    + 'wipes only its own copy, opens no vote, and refills from the publisher (`refills: true`). `status: passed` with '
    + '`queued: true` means the vote passed and the change here is still running, or failed and is retried at '
    + '`retryAt` — see `network_get` (`owedSpaceActs`). Every answer on a networked space carries `rounds`, each with its `outcome`.\n\n'
    + 'ON A SPACE IN NO NETWORK it wipes immediately and finally, exactly as it always has. A wipe no vote decides '
    + '(this case, or a subscriber\'s own copy) is not a vote: if it outlasts the answer budget the answer is '
    + '`queued: true` with no `status` and no `rounds` (`retryAt` when it failed and is owed), and the space\'s '
    + '`actPending` (`list_spaces`) shows it.\n\n'
    + 'WHY IT VOTES RATHER THAN PROPAGATING. A wipe writes NO tombstones and deletes the existing ones, and '
    + 'tombstones are the only thing that tells a peer a record is gone — so a local wipe on a shared space '
    + 'used to be undone by the next sync, which offered everything back to an instance with no record of any '
    + 'deletion. Voting removes that problem rather than solving it: the peers are wiping too.\n\n'
    + 'A REPEAT answers the vote while it is open, or the change while it is still being applied here, in each '
    + 'network (`repeated: true`), and opens no second vote; in a network where the change has completed, the same '
    + 'call is a new request. Wiping an empty space succeeds and returns zeroes rather than erroring.\n\n'
    + 'WHAT ELSE GOES WITH IT: the review queues are cleared for whatever you wiped — duplicate and '
    + 'contradiction findings are claims ABOUT two records, so once those records are gone the finding is not '
    + 'merely stale, it is unopenable. Wiping `files` also deletes the space\'s file directory on disk and '
    + 'recreates it empty.\n\n'
    + 'PARAMETERS:\n'
    + `- \`types\` — a subset of ${BRAIN_COLLECTIONS.map(t => '`' + t + '`').join(', ')}. OMIT IT TO WIPE THEM ALL; ` // no nested template: the call-graph index cannot read past one
    + 'an omitted `types` is not a safe default. A partial wipe clears only the tombstones and review findings '
    + 'belonging to the types you named.\n'
    + '- `space` — the space to empty.\n\n'
    + 'RESPONSE: `status`, `types`, `rounds` when the space is networked, and when it was wiped here the '
    + 'per-collection counts, both flat and in `deleted`. Zeroes mean the space was already empty, not that '
    + 'anything refused. A failure after a passed vote is an error with `code: space_act_failed` and '
    + '`status: passed`: do not retry it — the vote stands and this instance retries the change itself. The same '
    + 'failure of a wipe no vote decided carries no `status` and no `rounds`: do not retry that either.',
  mutating: true,
  /*
   * SPACE-admin, not instance-admin. Owner, 2026-09-16: *"Sync both doors!!! Space admin to wipe space"*.
   *
   * The five REST routes this mirrors ask `<area>: admin` on the space in the path. `admin: true` here
   * meant INSTANCE admin — not a stricter door, a DIFFERENT question, so the administrator of a space
   * could empty it over REST and was refused over MCP. The two were recorded as agreeing; they agreed on
   * the word and not on its scope.
   *
   * This flag is the ONE rights decision for both tool doors, networked or not (D-41, owner 2026-10-15: *"space admin can do it
   * and as always a network member may decide to leave the network instead of wiping"*): space admin may empty a networked
   * space too — the network's own rules decide whether the wipe acts at once, and a member that does not want to be emptied
   * leaves the network. No ROUTE_RIGHTS or TOOL_RIGHTS row governs it; changing the answer is one edit, here.
   */
  spaceAdmin: true,
  spaceRequired: true,
  /*
   * Throttled, and declared HERE so both doors throttle it. `bulkWipeRateLimit` was express middleware on
   * the five REST routes and on nothing at all over MCP — five wipes a minute from a browser, unlimited
   * from the caller most likely to be doing it in a loop.
   */
  heavy: true,
  inputSchema: (s: ToolSchemas) => ({
          type: 'object',
          properties: {
            space: s.requiredSpace,
            confirm: {
              type: 'boolean' as const,
              description: 'Must be `true`. REQUIRED since 5.0 — the REST route always demanded it and this '
                + 'tool did not, so one irreversible act had two safety levels depending on the door. '
                + 'Aligned on the safer side, which is the only direction that cannot cost somebody data.',
            },
            types: {
              type: 'array',
              maxItems: BRAIN_COLLECTIONS.length,
              items: { type: 'string', enum: [...BRAIN_COLLECTIONS] },
              description: 'Optional subset of collection types to wipe. Omit to wipe all.',
            },
          },
          required: ['space'],
          additionalProperties: false,
        }),
  /**
   * An ADAPTER over `deleteSpaceData`, which `POST /api/delete_space_data` also calls.
   *
   * It used to be an implementation, and the five REST routes beside it were another — so on a space
   * belonging to a network this door opened a vote and those deleted the data immediately. Same act,
   * same instance, and whether the other members got a say depended on which door you came through.
   *
   * So there is nothing here to get wrong: read the arguments, call the module, render what it returns.
   * A CHECK added to this function would be the second implementation arriving again.
   */
  async handle(ctx: ToolContext): Promise<ToolResult> {
    // Authorised by `spaceAdmin: true` in the dispatcher, which refuses this tool unless the token
    // administers the space named in the call — the same rung its REST twin asks for.
    const { args: a, callSpace } = ctx;
    const out = await deleteSpaceData({ space: callSpace, confirm: a['confirm'], types: a['types'] });

    if (!out.ok) throw new Error(out.error);
    return wipeToolResult(callSpace, out.outcome, out.types);
  },
};

/**
 * List the instance's tokens.
 *
 * ## Why this is a tool
 *
 * The canary operator, 2026-08-11T1722Z, third of five: *"The rights matrix decides what a token may do; the
 * surface should not also decide whether it can."* Their workaround was a Kubernetes CronJob that curls
 * `GET /api/tokens` and posts the result into a space as a chrono entry so an agent can read it — a scheduler
 * standing in for a tool call. That workaround also means the inventory an agent reads is as stale as the last
 * tick, which is the part that makes it wrong rather than merely inconvenient.
 *
 * ## The hash cannot leak from here, and not because this code is careful
 *
 * `listTokens()` is typed `Omit<TokenRecord, 'hash'>[]` and destructures the hash out, so the omission is the
 * function's contract rather than this call site's discipline. That matters: a tool that stripped the hash
 * itself would be one edit away from forgetting to, and the compiler would not object.
 *
 * Admin-gated exactly as the REST route is. The response is credential METADATA — names, prefixes, expiry,
 * rights — which is what an audit of who-can-reach-what needs and is no wider than the REST answer.
 */
export const list_tokensTool: ToolHandler = {
  name: 'list_tokens',
  description: 'List this instance\'s API tokens — names, prefixes, expiry and rights matrix. Requires '
    + 'instance-admin rights. Read-only.\n\n'
    + 'SECRETS ARE NEVER INCLUDED, and there is no parameter that changes that. A token\'s value exists only '
    + 'at the moment it is minted; what is stored is a hash, and the hash is not returned by this or any other '
    + 'surface. If a token\'s value is lost the answer is to rotate it, never to look it up.\n\n'
    + 'THE `prefix` IS HOW YOU IDENTIFY A TOKEN FROM A LOG. Audit entries and error reports carry the prefix '
    + 'rather than the secret, so matching one to a row here is how you find out who did something.\n\n'
    + 'READ `rights`, NOT THE LEGACY FLAGS. `rights` is the matrix that actually governs access: a `floor` '
    + 'applying to every space including ones created later, a `perSpace` row per space, and `instanceAdmin` / '
    + '`createSpaces`. The older `admin` and `readOnly` booleans still appear on records that predate the '
    + 'matrix and are on their way out — a token showing `legacy scope` has no matrix and is governed by its '
    + '`spaces` allowlist instead. That distinction matters for an audit: the two are not different spellings '
    + 'of the same thing.\n\n'
    + 'An expired token is still LISTED. Expiry is enforced when the token is used, not by removing the row, '
    + 'so seeing it here does not mean it works — check `expiresAt` before concluding anything about who has '
    + 'access.\n\n'
    + 'THE QUOTA IS TWO FIELDS AND YOU WANT THE SECOND ONE. `rateLimitPerMinute` is what an admin SET on '
    + 'this token, and it is absent on most of them — absent means "inherit the instance value", which is '
    + 'not the same as unlimited. `rateLimitEffective` is the number actually enforced, resolved from the '
    + 'token, then YTHRIL_RATE_LIMIT_PER_MINUTE, then the 1200/minute default. Read the effective one to '
    + 'answer "why is this client getting 429"; read the stored one to answer "did somebody set this".\n\n'
    + 'RESPONSE: one row per token with its id, name, prefix, expiry, last use (`lastUsed`, and `lastUsedIp`: the address of the LAST use only, '
    + 'not a history; behind a proxy, the client only when TRUST_PROXY trusts it), whether it carries a rights matrix or legacy scope, the matrix itself, and both quota fields. Use it to answer "which tokens reach this '
    + 'space, and at what level" — the question the rights editor answers one token at a time.',
  admin: true,
  inputSchema: () => ({
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  }),
  async handle(_ctx: ToolContext): Promise<ToolResult> {
    // Same call the REST route makes, and its return type is what guarantees no hash rides along.
    const tokens = listTokens();

    const lines = tokens.map(t => {
      const bits = [
        // Derived from the MATRIX (D-8d): `admin` is gone from the record, and the matrix is what every
        // guard has read since the predicate was unified.
        t.rights?.instanceAdmin ? 'instance-admin' : null,
        // Derived from the MATRIX, not from the deleted `readOnly` flag (D-8d). "Read-only" is now a
        // property of what the rights say — no write rung anywhere — rather than a boolean somebody set,
        // which also makes it correct for a token that was never given the flag but holds only `read`.
        canWriteAnywhere(t.rights as TokenRights | undefined) ? null : 'read-only',
        t.expiresAt ? `expires ${t.expiresAt}` : 'no expiry',
        t.rights ? 'rights matrix' : 'legacy scope',
      ].filter(Boolean).join(', ');
      return `- ${t.name} (${t.id}) — ${bits}`;
    });

    const text = tokens.length > 0
      ? `${tokens.length} token(s):\n${lines.join('\n')}`
      : 'No tokens are configured on this instance.';

    // The full records ride here so an audit can branch on the matrix rather than parse the summary above.
    return { content: [{ type: 'text' as const, text }], structuredContent: { tokens } };
  },
};
