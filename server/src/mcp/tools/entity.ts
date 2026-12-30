import type { ToolHandler, ToolContext, ToolResult, ToolSchemas } from './types.js';
import { shapeError } from '../../brain/write-shape.js';
import { UUID_V4_RE, TTL_DAYS_SCHEMA, SUPPRESS_EMBEDDINGS_SCHEMA, SUPERSEDED_SCHEMA, ttlDaysFromArgs, uuidSchema, unitScoreSchema, waitForEmbeddingSchema, DELETION_REACH, FORKS_GO_WITH_THEIR_SUBJECT, FORK_ROWS_ARE_READ_ONLY } from './shared.js';
import { validateDeleteFields } from '../../brain/delete-fields.js';
import { deleteEntity, getEntityById, updateEntityById, upsertEntity } from '../../brain/entities.js';
import { readEditAudit } from '../../brain/edit-audit.js';
import { entityDeleteBlockers } from '../../brain/entity-delete-guard.js';
import { deleteEntityCascade } from '../../brain/entity-delete-cascade.js';
// The shared write gate, imported rather than reimplemented — see the note in memory.ts.
import type { UpdateValidation } from '../../brain/write-validation.js';
import { schemaWarningAnswer, UNDECLARED_KEY_RULE, UNKNOWN_ARGUMENT_RULE, VIOLATION_ROW_RULE } from '../schema-warnings.js';
import { type PropertyResolution, type EndpointRuleWarning, mergeEntities, MERGE_MAX_RELINKS } from '../../brain/merge.js';
import { getConfig } from '../../config/loader.js';
import { findFirstAcrossMembers } from '../../spaces/across-members.js';
import { resolveMetaRefs, getSpaceMeta } from '../../spaces/schema-validation.js';
import { parseRecordSuppression } from '../../brain/suppress-embeddings.js';
import { parseRecordSuperseded } from '../../brain/record-flag.js';
import { connectionSchemas, applyConnections, assertConnections, connectionSubject, saveWithConnections } from '../../brain/write-connections.js';
import { inlineNormalisedFields, inlineNormalisedLines } from '../../brain/normalised-answer.js';
import { MAX_TAGS, MAX_DELETE_FIELDS } from '../../util/request-bounds.js';
import { NotFoundError, notFoundSentence } from '../../util/errors.js';

export const save_entityTool: ToolHandler = {
  name: 'save_entity',
  description: 'Create or update a named entity in the knowledge graph. Identity is by `id` — supply one and the matching record is updated, omit it and a NEW record is always inserted regardless of name. Two entities may share a name; nothing deduplicates for you. Search by name with `filter` on the `entities` collection first if you meant to update.\n\n'
    + 'An upsert onto an existing record MERGES: properties and tags are merged over what is stored, so you can set one field without restating the rest, and the record is validated in its MERGED form rather than as the fragment you sent. That is why a partial upsert of a conformant record is accepted even when the fragment alone would fail a required-property rule.\n\n'
    + 'IF THE SPACE VALIDATES, a refusal names WHOSE FAULT it is. `introduced` are violations your write caused — fix those. `preExisting` were already stored and your write neither caused nor fixed them; in `strict` mode they are REPORTED and do NOT refuse the write, so an unrelated edit is never blocked by a field somebody else broke. Branch on `introduced` and treat `preExisting` as a repair opportunity rather than an error.\n\n'
    + VIOLATION_ROW_RULE + '\n\n'
    + UNKNOWN_ARGUMENT_RULE,
  mutating: true,
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
          type: 'object',
          properties: {
            // `F-27`: the `link*` fields and `edges`, from the one builder REST reads with — so a field
            // on one door and not the other cannot happen.
            ...connectionSchemas('entity'),
            space: s.requiredSpace,
            id: uuidSchema('UUID v4 of an EXISTING record to update. It is not a way to choose an id: identity is server-generated, so an id that names nothing is ignored rather than adopted. To carry your own reference, use `name` or `description`.'),
            name: {
              type: 'string', minLength: 1,
              description: 'Entity name. NOTHING DEDUPLICATES BY IT — omit `id` and a NEW record is always '
                + 'inserted, even when an entity of the same name already exists, so two entities may share '
                + 'a name. Search by name with `filter` on the `entities` collection first if you meant to update '
                + 'one. The name is '
                + 'embedded, so it also affects how `recall` ranks this entity.',
            },
            type: { type: 'string', minLength: 1, description: 'Entity type (person, place, concept, …).' },
            tags: {
              type: 'array', maxItems: MAX_TAGS, items: { type: 'string' },
              description: 'Categorisation tags. MERGED over the stored tags when this upsert lands on an '
                + 'existing record, so sending `["b"]` on an entity tagged `["a"]` leaves it `["a","b"]` — '
                + 'there is no value here that removes a tag. Clearing them is `update_entity` with '
                + '`deleteFields: ["tags"]`.',
            },
            description: { type: 'string', description: 'Optional prose description or summary of this entity.' },
            properties: {
              type: 'object',
              description: 'Key-value properties (e.g. {"wheels": 4, "color": "red"}). Values must be string, number, or boolean. ' + UNDECLARED_KEY_RULE,
              additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
            },
            checkContradictions: { type: 'boolean', default: false, description: 'Also flag existing entities that CONTRADICT this one — a near-neighbour setting the same single-valued property to a different value. Deterministic only (no model call). The entity is still stored regardless.' },
            checkDuplicates: { type: 'boolean', default: true, description: 'On a NEW entity insert (no id / unknown id), run a semantic near-duplicate check first (default true). Flags highly similar existing entities (id + summary + score) so you can merge or update instead of creating a duplicate. Does not fire on updates. Set false to skip.' },
            waitForEmbedding: waitForEmbeddingSchema('entity', true),
            dupeThreshold: unitScoreSchema('Cosine-similarity threshold for the duplicate check (0-1, default ~0.92). Lower to flag looser matches.'),
            suppressEmbeddings: SUPPRESS_EMBEDDINGS_SCHEMA,
            superseded: SUPERSEDED_SCHEMA,
            ttlDays: TTL_DAYS_SCHEMA,
          },
          required: ['space', 'name', 'type'],
          additionalProperties: false,
        }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { args: a, callSpace } = ctx;
    const eName = String(a['name'] ?? '');
    const eType = String(a['type'] ?? '');
    if (!eName.trim()) throw new Error('name must not be empty');
    if (!eType.trim()) throw new Error('type must not be empty');
    const tags = Array.isArray(a['tags']) ? (a['tags'] as string[]) : [];
    const props = (a['properties'] != null && typeof a['properties'] === 'object' && !Array.isArray(a['properties']))
      ? (a['properties'] as Record<string, string | number | boolean>)
      : {};
    const description = typeof a['description'] === 'string' ? a['description'] : undefined;
    const rawId = typeof a['id'] === 'string' ? a['id'].trim() : undefined;
    if (rawId !== undefined && !UUID_V4_RE.test(rawId)) throw new Error('id must be a valid UUID v4');
    // `W-14`..`W-22`: the same table the REST door reads, so the two cannot disagree about a value. The
    // dispatcher has already run this tool's own schema; what reaches here is what the schema does not
    // declare.
    const shapeErr = shapeError('entity', a);
    if (shapeErr) throw new Error(shapeErr);

    // Schema validation of the record this upsert will PRODUCE, not of the payload. With an `id` that
    // matches, `upsertEntity` merges into the stored record, so validating the payload alone refused
    // partial patches whose merged result was perfectly conformant.
    const entMetaRaw = getConfig().spaces.find(s => s.id === callSpace)?.meta;
    const entMeta = entMetaRaw ? resolveMetaRefs(entMetaRaw) : undefined;
    // The check runs inside `upsertEntity` now — this tool, the REST route and `bulk.ts` each held a copy of
    // it, and `bulk.ts`'s enforced a different rule. The refusal arrives as `SchemaViolationError`, whose
    // `toStructured()` produces exactly the body this tool used to build by hand.
    let entCheck: UpdateValidation | undefined;

    // Insert-time duplicate check defaults ON for the interactive upsert tool
    // (only fires on inserts, not updates — see upsertEntity).
    const entDupeCheck = a['checkDuplicates'] !== false;
    const entContraCheck = a['checkContradictions'] === true;
    const entDupeThreshold = typeof a['dupeThreshold'] === 'number' ? a['dupeThreshold'] : undefined;
    const entTtlDays = ttlDaysFromArgs(a);
    // Refused BEFORE the record is written: the connections' shape, a class this kind cannot hold, under strict
    // linkage an id that names nothing, and every inline edge the space's schema refuses. `applyConnections` runs after
    // the write, so a refusal there would leave the record stored without the connections the same call asked for.
    await assertConnections(callSpace, 'entity', await connectionSubject(callSpace, 'entity', a, { id: rawId, type: eType.trim() }), a);

    // The record tier, which no create door stated until 2026-09-02. `parseRecordSuppression` owns the
    // grammar, so a change to it reaches every create door at once rather than one at a time.
    const supCreate = parseRecordSuppression(a);
    if (!supCreate.ok) throw new Error(supCreate.error);
    const susCreate = parseRecordSuperseded(a);
    if (!susCreate.ok) throw new Error(susCreate.error);
    // A schema refusal is NOT caught here (`Q-315`): it reaches `callTool`, which answers every tool's refusal the one way — the
    // structured body and `Error: schema_violation: <message>`. A tool that caught its own could say something else, and the chrono
    // tool did (it dropped the message).
    const { entity, warning, similar, contradicts, connected } = await saveWithConnections(callSpace, 'entity', rawId, a, async () => {
      const upserted = await upsertEntity(callSpace, eName, eType, tags, props, description, rawId,
        {
          checkDuplicates: entDupeCheck, checkContradictions: entContraCheck, dupeThreshold: entDupeThreshold,
          ...(a['waitForEmbedding'] === true ? { waitForEmbedding: true } : {}),
          ...(supCreate.value !== undefined ? { suppressEmbeddings: supCreate.value } : {}),
          ...(susCreate.value !== undefined ? { superseded: susCreate.value } : {}),
        },
        ctx.actor, entTtlDays, c => { entCheck = c; });
      // Links REPLACE per class, edges UPSERT. Both semantics live in `applyConnections`, after the record
      // exists — a relationship needs both ends, and the `from` is what was just minted.
      return { ...upserted, connected: await applyConnections(callSpace, upserted.entity._id, 'entity', a, upserted.entity.author, ctx.actor) };
    });

    let msg = `Entity '${entity.name}' (${entity.type}) upserted (ID ${entity._id}).${warning ? `\n⚠️ ${warning}` : ''}`;
    if (similar && similar.length > 0) {
      msg += `\n⚠️ Possible duplicate — ${similar.length} existing entit${similar.length === 1 ? 'y is' : 'ies are'} highly similar: ${similar.map(s => `"${s.summary}" (ID ${s._id}, ${s.score.toFixed(2)})`).join('; ')}. Pass checkDuplicates:false to skip, or provide the existing id to update it instead.`;
    }
    if (contradicts && contradicts.length > 0) {
      const detail = contradicts.map(c =>
        `"${c.summary}" (ID ${c.id}: ${c.fields.map(f => `${f.key} ${f.aValue} vs ${f.bValue}`).join(', ')})`).join('; ');
      msg += `
⚠️ Contradiction — ${contradicts.length} existing entit${contradicts.length === 1 ? 'y disagrees' : 'ies disagree'} with this one: ${detail}. The entity was still stored. If you are correcting an outdated fact, update the record above instead of leaving both.`;
    }
    // Schema warnings, taken from the classification the writer handed back rather than re-derived — which
    // would be a second lookup per write and the second copy of the rule this change exists to remove.
    const schemaWarnings = schemaWarningAnswer(entMeta, entCheck as UpdateValidation | undefined, connected.warnings);
    for (const line of [...inlineNormalisedLines(connected.normalised), ...schemaWarnings.lines]) msg += `\n${line}`;
    return {
      content: [{ type: 'text' as const, text: msg }],
      structuredContent: { ...entity, ...(warning ? { warning } : {}), ...inlineNormalisedFields(connected.normalised), ...schemaWarnings.structured },
    };
  },
};

export const update_entityTool: ToolHandler = {
  name: 'update_entity',
  description: 'Update one entity by its ID. ' + FORK_ROWS_ARE_READ_ONLY + 'Every field except `id` is optional; a field you omit is left '
    + 'exactly as it was.\n\n'
    + 'MERGE, NOT REPLACE, for `tags` and `properties` — this is the trap. Sending `tags: ["b"]` on an entity '
    + 'tagged `["a"]` leaves it tagged `["a","b"]`, and sending `properties: {"colour":"red"}` keeps every '
    + 'other property. There is no way to shrink either by sending a smaller value; to REMOVE something use '
    + '`deleteFields` with its dot path (`properties.colour`, or `tags` for all of them). Scalar fields — '
    + '`name`, `type`, `description` — do replace, because there is nothing to merge.\n\n'
    + 'VALIDATION IS OF THE RESULT, and it refuses only what your edit BREAKS. The record as it will be — your '
    + 'fields plus the ones already stored — is checked against the space schema. A record that was already '
    + 'invalid before you touched it (written before the schema was tightened, imported, or synced from a peer) '
    + 'is REPORTED and still saved: the problem is already stored, so refusing your edit would not fix it, only '
    + 'stop you maintaining the record. Before 3.1 it did refuse, which quietly froze every record that no '
    + 'longer fitted a tightened schema. Violations your change introduces are refused as before, in a '
    + '`strict` space.\n\n'
    + 'PARAMETERS:\n'
    + '- `id` — the entity\'s `_id`, as `filter` and `recall` report it. Required.\n'
    + '- `name` / `type` / `description` — replaced when sent. Changing `type` is re-validated against the '
    + 'space\'s type allowlist, so it cannot be moved somewhere `save_entity` would have refused.\n'
    + '- `tags` — MERGED into the existing tags, never replacing them.\n'
    + '- `properties` — MERGED key by key. Values must be string, number or boolean; nested objects are not '
    + 'stored.\n'
    + '- `deleteFields` — dot-notation paths to remove, permanently and with no undo. The system fields (`id`, '
    + '`name`, `type`, `spaceId`, `createdAt`, `updatedAt`) are refused. This is the ONLY way to unset '
    + 'anything.\n'
    + '- `suppressEmbeddings` — see its own description. In short: it removes the vector, so `recall` can '
    + 'no longer RANK this record by meaning, but `filter`, `list`, `get` and recall\'s own `traverse` expansion '
    + 'all still reach it. An excluded entity linked to an embedded one still appears in that neighbour\'s '
    + '`_graph`.\n'
    + '- `ttlDays` — this record\'s own expiry, and the MOST specific of three tiers: it beats the type\'s '
    + 'retention window, which beats the space-wide one.\n'
    + '\n'
    + 'RESPONSE: one line naming the entity, its type, its id and its new `seq` — the entity\'s version, which a peer '
    + 'compares to know whether this copy is newer. An entity whose next version would pass the ceiling is refused (`409` '
    + '`record_version_at_ceiling`, nothing written). An edit that other writes keep moving ahead of, on every one of its tries, is refused '
    + '(`409` `write_race_lost`, nothing written; send it again). An id that does not exist is an error, not a silent no-op, so a successful '
    + 'reply means a record really changed.\n\n'
    + VIOLATION_ROW_RULE + '\n\n'
    + UNKNOWN_ARGUMENT_RULE,
  mutating: true,
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
          type: 'object',
          properties: {
            space: s.requiredSpace,
            id: {
              type: 'string', minLength: 1,
              description: 'The entity\'s `_id`, as `filter` and `recall` report '
                + 'it. Required, and an id that names nothing is an ERROR rather than a silent no-op.',
            },
            name: {
              type: 'string',
              description: 'Replaces the stored name. Renaming does not merge anything: edges point at the '
                + 'id, so they follow automatically, but a SECOND entity that already carries the new name '
                + 'stays a separate record — use `graph_merge` for that.',
            },
            type: {
              type: 'string',
              description: 'Replaces the stored type. It selects the per-type schema used to validate '
                + '`properties`, so changing it re-validates the record against a DIFFERENT set of rules — a '
                + 'move that was valid under the old type can be refused under the new one.',
            },
            description: {
              type: 'string',
              description: 'Replaces the stored description. Embedded alongside the name and type, so it '
                + 'widens what a `recall` can match. An omitted field is left alone, so clearing it needs '
                + '`deleteFields: ["description"]`.',
            },
            tags: {
              type: 'array', maxItems: MAX_TAGS, items: { type: 'string' },
              description: 'MERGED into the stored tags, never replacing them — sending `["b"]` on an entity '
                + 'tagged `["a"]` leaves it `["a","b"]`, so no value here removes a tag. `update_fact` and '
                + '`update_chrono` REPLACE the same field. Removing one is `deleteFields`, with `tags` for '
                + 'all of them.',
            },
            properties: {
              type: 'object',
              description: 'Key-value properties to merge with existing (e.g. {"wheels": 4}). Values must be string, number, or boolean. ' + UNDECLARED_KEY_RULE,
              additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
            },
            suppressEmbeddings: SUPPRESS_EMBEDDINGS_SCHEMA,
            superseded: SUPERSEDED_SCHEMA,
            deleteFields: { type: 'array', maxItems: MAX_DELETE_FIELDS, items: { type: 'string' }, description: 'Dot-notation paths to delete from the entity (e.g. ["properties.oldKey", "description"]). System fields (id, name, type, spaceId, createdAt, updatedAt) cannot be deleted. Deletions are permanent.' },
            ttlDays: TTL_DAYS_SCHEMA,
            // `Q-30`: the same connection fields the CREATE tool takes, from the one builder both read —
            // a field on one verb and not the other is the gap this closes, and two hand-written copies
            // is how they would drift apart again.
            ...connectionSchemas('entity'),
          },
          additionalProperties: false,
          required: ['space', 'id'],
        }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { args: a, callSpace } = ctx;
    const id = String(a['id'] ?? '').trim();
    if (!id) throw new Error('id must not be empty');
    // `W-14`..`W-22`: the same table the REST door reads, so the two cannot disagree about a value. The
    // dispatcher has already run this tool's own schema; what reaches here is what the schema does not
    // declare.
    const shapeErr = shapeError('entity', a);
    if (shapeErr) throw new Error(shapeErr);
    // Validate deleteFields
    const dfResult = validateDeleteFields(a['deleteFields']);
    if (!dfResult.ok) throw new Error(dfResult.error);
    const dfPaths: string[] | undefined = Array.isArray(a['deleteFields']) && (a['deleteFields'] as string[]).length > 0 ? a['deleteFields'] as string[] : undefined;
    const updates: { name?: string; type?: string; description?: string; tags?: string[]; properties?: Record<string, string | number | boolean>; suppressEmbeddings?: boolean; superseded?: boolean } = {};
    const sup = parseRecordSuppression(a);
    if (!sup.ok) throw new Error(sup.error);
    if (sup.value !== undefined) updates.suppressEmbeddings = sup.value;
    const sus = parseRecordSuperseded(a);
    if (!sus.ok) throw new Error(sus.error);
    if (sus.value !== undefined) updates.superseded = sus.value;
    if (typeof a['name'] === 'string') updates.name = a['name'].trim();
    if (typeof a['type'] === 'string') updates.type = (a['type'] as string).trim();
    if (typeof a['description'] === 'string') updates.description = a['description'] as string;
    if (Array.isArray(a['tags'])) updates.tags = a['tags'] as string[];
    if (a['properties'] != null && typeof a['properties'] === 'object' && !Array.isArray(a['properties'])) {
      updates.properties = a['properties'] as Record<string, string | number | boolean>;
    }
    const ttlDays = ttlDaysFromArgs(a);
    // Nothing to change, answered in the one sentence every update door says, over the one set of fields the write takes — a
    // connection field and `superseded` included, which the hand-written list this replaced named none of.
    // Loaded here, not at the top: the judge's module imports this tool to read its schema (no-runtime-import-cycles).
    const { atLeastOneFieldRefusal, carriesAnyAcceptedField } = await import('../../contract/write-accepts.js');
    if (!carriesAnyAcceptedField(a, 'entity.update')) throw new Error(atLeastOneFieldRefusal('entity.update'));

    // Validate the entity AS IT WILL BE, against the meta of the member space it actually lives in. This
    // path had no schema validation at all, so `type` could be moved outside the allowlist that
    // `save_entity` enforces on the very same record.
        /*
     * The schema check moved into the writer, which validates the record it is about to store rather than a
     * rebuilt simulation of it. `assertUpdateAllowed` threw exactly the `SchemaViolationError` the writer now
     * throws, so nothing about this tool's failure shape changes — the block was pure duplication, and the
     * duplicate is the one that drifted.
     */

    // Q-50: the before, read ahead of the write, so the audit entry carries the change list its REST twin's does.
    // It is also where the record is LOCATED: which member space holds it, and so whose schema judges this edit.
    const audit = await readEditAudit(callSpace, mid => getEntityById(mid, id), id, a, 'entity');
    // Refused BEFORE the update lands, or a bad link id or a refused inline edge leaves every other field already
    // changed — once the record is found (a missing one is the not-found below, as REST's `404`), by the schema of the
    // member that holds it, and judged by the type this patch leaves the entity.
    if (audit.prior) {
      await assertConnections(audit.home!, 'entity',
        await connectionSubject(audit.home!, 'entity', a, { stored: audit.prior, type: updates.type }), a);
    }
    let updCheck: UpdateValidation | undefined;
    const { updatedEnt, connected } = await saveWithConnections(audit.home ?? callSpace, 'entity', id, a, async () => {
      const updatedEnt = await findFirstAcrossMembers([callSpace], mid => updateEntityById(mid, id, updates, dfPaths, ctx.actor, ttlDays, undefined, c => { updCheck = c; }));
      if (updatedEnt) { const s = audit.snapshots(updatedEnt); ctx.recordChanges?.(s.before, s.after); }
      // A record the call names and cannot find is a 404, as the PATCH route answers it (`NotFoundError`, mapped once by `callTool`).
      if (!updatedEnt) throw new NotFoundError(notFoundSentence('Entity', id));
      // `Q-30`: connections on the UPDATE too. Links REPLACE per class and edges UPSERT; both
      // semantics live in `applyConnections`, after the record write, exactly as the create does it.
      // `updated.spaceId` rather than `callSpace`: the space the record was written in, read from the record.
      return { updatedEnt, connected: await applyConnections(updatedEnt.spaceId, updatedEnt._id, 'entity', a, updatedEnt.author, ctx.actor) };
    });
    // What a `warn` space says about the record as the update leaves it, and about its inline edges — from the classification the
    // writer handed back (create says the same, `schemaWarningAnswer`).
    const schemaWarnings = schemaWarningAnswer(getSpaceMeta(updatedEnt.spaceId), updCheck as UpdateValidation | undefined, connected.warnings);
    return {
      content: [{ type: 'text' as const, text: [`Entity '${updatedEnt.name}' (${updatedEnt.type}) updated (ID ${updatedEnt._id}, seq ${updatedEnt.seq}).`,
        ...inlineNormalisedLines(connected.normalised), ...schemaWarnings.lines].join('\n') }],
      structuredContent: { ...updatedEnt, ...inlineNormalisedFields(connected.normalised), ...schemaWarnings.structured },
    };
  },
};

/**
 * Render the endpoint-rule rows onto a merge's text output.
 *
 * One function for the preview and the result, because they are the same sentence at two moments and the
 * duplicate-edge block above is already written out twice — which is how the two came to differ in wording
 * elsewhere in this file.
 */
function appendEndpointRuleWarnings(lines: string[], warnings: readonly EndpointRuleWarning[]): void {
  if (warnings.length === 0) return;
  lines.push('Edges that will break their label\'s rule after relinking (reported, not refused):');
  for (const w of warnings) {
    lines.push(`  ⚠ edge ${w.edgeId} [${w.label}] — its ${w.end} end moves to the survivor: ${w.reason}`);
  }
  lines.push('  These are NOT refused: a merge is how a mistyped record gets fixed, so a rule declared later '
    + 'must not make duplicates unmergeable. Fix them with update_edge/delete_edge, or change the label\'s '
    + 'endpoints in the space schema.');
}

export const graph_mergeTool: ToolHandler = {
  name: 'graph_merge',
  description: 'Merge two entities into one. ' + FORK_ROWS_ARE_READ_ONLY + 'The absorbed entity\'s unresolved versions become the survivor\'s (re-minted), and a merge that would leave one record holding more than the fork cap is refused with 409 (code fork_cap). IRREVERSIBLE: the survivor keeps its identity and id, every reference to the absorbed entity is relinked to it, and the absorbed record is then DELETED. There is no unmerge.\n\n'
    + 'TWO-PHASE BY DESIGN, and the conflict plan is the feature rather than an error. Call it with an empty or partial `resolutions` and you get a CONFLICT PLAN back as an error result (status 422 on `POST /api/graph_merge`; the REST merge route answers the same plan 409): every property where the two disagree, with both values. Call it again with a fully resolved map and it executes. A plan on the first call is the expected path — treat it as the question being asked, not as a failure to retry.\n\n'
    + 'REFUSED BEFORE ANYTHING IS WRITTEN, on every door alike: `merge_too_large` (status 422, with `relinks` and `bound` in structuredContent) when the absorbed entity has more edges, links and face labels than one merge relinks (' + MERGE_MAX_RELINKS + '), and status 400 when the merged survivor would break a `strict` space\'s schema. `source-addresses-over-bound` (status 422, with `count` and `bound` in structuredContent) when the two entities\' source addresses together pass the 8 a record keeps: nothing is trimmed, remove some first. The `merge_too_large` text names both entities and what would fit: deleting edges or links the absorbed entity no longer needs (an edge cannot be moved; its ends are not editable), or merging the other way round, offered only when that merge fits the bound. A merge that runs relinks everything in ONE transaction: it lands whole or not at all.\n\n'
    + 'RESOLVE EVERY CONFLICT OR NOTHING HAPPENS. A partial map returns the plan again rather than merging what it can, because a half-merge would leave two records that are neither separate nor one.\n\n'
    + 'Per type: numeric properties accept `fn:avg|min|max|sum`, booleans accept `fn:and|or|xor`, and strings take "survivor", "absorbed", or "custom" with `customValue` — there is no function that can combine two strings sensibly, so you have to choose. Properties that do NOT conflict are carried over without appearing in the plan.\n\n'
    + 'IT CAN LEAVE AN EDGE BREAKING ITS LABEL\'S RULE, AND IT TELLS YOU WHICH. Relinking rewrites the ends of stored edges, so merging two entities of different types can move an edge onto an end its label forbids — and that is a legitimate thing to do, because a merge is how a mistyped record gets fixed. Any such edge is listed on both the plan and the result, naming the end that moved and what the label admits. It is REPORTED, not refused: a rule declared after the data existed must not make duplicates unmergeable. Fix them afterwards with `update_edge`/`delete_edge`, or widen the label\'s endpoints in the space schema.\n\n'
    + VIOLATION_ROW_RULE + '\n\n'
    + UNKNOWN_ARGUMENT_RULE,
  mutating: true,
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
          type: 'object',
          properties: {
            space: s.requiredSpace,
            survivorId: uuidSchema('UUID v4 of the entity to keep (must differ from absorbedId).'),
            absorbedId: uuidSchema('UUID v4 of the entity to absorb and delete (must differ from survivorId).'),
            resolutions: {
              type: 'array',
              description: 'Per-property conflict resolutions. Each entry: { key, resolution, customValue? }.',
              items: {
                type: 'object',
                properties: {
                  key: {
                    type: 'string',
                    description: 'The property name, exactly as the conflict plan reported it. Only '
                      + 'CONFLICTING properties appear there and only those need resolving — ones the two '
                      + 'records agree on, or that only one of them has, are carried over without being '
                      + 'listed and must not be sent here.',
                  },
                  resolution: { type: 'string', pattern: '^(survivor|absorbed|custom|fn:(avg|min|max|sum|and|or|xor))$', description: 'One of: "survivor", "absorbed", "custom" (requires customValue), or "fn:<name>" where <name> is a numeric merge (avg, min, max, sum) or boolean merge (and, or, xor).' },
                  customValue: {
                    description: 'The value to store, required when `resolution` is "custom" and ignored '
                      + 'otherwise. This is the escape hatch for strings: no function can combine two of '
                      + 'them sensibly, so a string conflict is "survivor", "absorbed", or a value you '
                      + 'write yourself.',
                  },
                },
                required: ['key', 'resolution'],
                additionalProperties: false,
              },
            },
          },
          required: ['space', 'survivorId', 'absorbedId'],
          additionalProperties: false,
        }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { args: a, callSpace } = ctx;
    const survivorId = String(a['survivorId'] ?? '').trim();
    const absorbedId = String(a['absorbedId'] ?? '').trim();
    if (!survivorId || !UUID_V4_RE.test(survivorId)) throw new Error('survivorId must be a valid UUID v4');
    if (!absorbedId || !UUID_V4_RE.test(absorbedId)) throw new Error('absorbedId must be a valid UUID v4');
    if (survivorId === absorbedId) throw new Error('Cannot merge an entity with itself');

    const resolutions: PropertyResolution[] = [];
    if (Array.isArray(a['resolutions'])) {
      for (const r of a['resolutions'] as Array<Record<string, unknown>>) {
        if (typeof r?.key !== 'string' || typeof r?.resolution !== 'string') {
          throw new Error('Each resolution must have key (string) and resolution (string)');
        }
        resolutions.push({
          key: r.key,
          resolution: r.resolution,
          ...(r.customValue !== undefined ? { customValue: r.customValue } : {}),
        });
      }
    }

    // The one merge sequence every door runs (`mergeEntities`). A refusal it throws (`merge_too_large`, a strict
    // schema) is answered by `callTool` through `mergeRefusal`, with the status every door gives it.
    const outcome = await mergeEntities(callSpace, survivorId, absorbedId, resolutions, ctx.actor);
    if (outcome.kind === 'not-found' || outcome.kind === 'invalid-resolution') throw new Error(outcome.error);

    if (outcome.kind === 'unresolved') {
      const { plan } = outcome;
      const lines: string[] = ['Merge plan — unresolved conflicts remain:'];
      for (const c of plan.propertyConflicts) {
        const status = c.resolved ? '✓' : '✗';
        lines.push(`  ${status} ${c.key} (${c.type}): survivor=${JSON.stringify(c.survivorValue)}, absorbed=${JSON.stringify(c.absorbedValue)}${c.suggestedFn ? ` [suggested: fn:${c.suggestedFn}]` : ''}`);
      }
      if (plan.absorbedOnlyProperties.length > 0) {
        lines.push('Absorbed-only properties (auto-added):');
        for (const p of plan.absorbedOnlyProperties) {
          lines.push(`  + ${p.key}=${JSON.stringify(p.value)}`);
        }
      }
      if (plan.duplicateEdgeWarnings.length > 0) {
        lines.push('Duplicate edge warnings:');
        for (const w of plan.duplicateEdgeWarnings) {
          lines.push(`  ⚠ (${w.from} → ${w.to} [${w.label}]) survivor edge: ${w.survivorEdgeId}, absorbed edge: ${w.absorbedEdgeId}`);
        }
      }
      appendEndpointRuleWarnings(lines, plan.endpointRuleWarnings);
      return {
        content: [{ type: 'text' as const, text: lines.join('\n') }],
        isError: true,
      };
    }

    const { plan, absorbed } = outcome;
    // Q-50: the one fact a merge makes unrecoverable, recorded as the REST route records it — see api/brain/entities.ts.
    ctx.recordChanges?.({ absorbedName: absorbed.name }, { absorbedName: null });
    const mergeResult = outcome;
    const mergedEntity = mergeResult.entity;

    const lines: string[] = [
      `Entities merged successfully.`,
      `Survivor: ${mergedEntity._id} (${mergedEntity.name})`,
      `Absorbed: ${absorbed._id} (${absorbed.name}) — deleted`,
    ];
    if (mergeResult.deletedDuplicateEdgeIds.length > 0) {
      lines.push(`🗑 ${mergeResult.deletedDuplicateEdgeIds.length} duplicate edge(s) auto-deleted after relinking.`);
    }
    if (plan.duplicateEdgeWarnings.length > mergeResult.deletedDuplicateEdgeIds.length) {
      const remaining = plan.duplicateEdgeWarnings.length - mergeResult.deletedDuplicateEdgeIds.length;
      lines.push(`⚠ ${remaining} near-duplicate edge(s) remain (differing properties/tags) — resolve via delete_edge.`);
    }
    // On the RESULT too, not only on the preview: the merge has happened and these edges are now stored
    // breaking their label's rule. A plan with no property conflicts never produces a preview at all, so
    // reporting them there alone would mean the commonest merge says nothing.
    appendEndpointRuleWarnings(lines, plan.endpointRuleWarnings);
    return {
      content: [{ type: 'text' as const, text: lines.join('\n') }],
      // The survivor and what it absorbed, as ids rather than as a sentence to parse. A caller
      // that merges then writes needs the survivor's id, and it was only ever in the prose.
      structuredContent: {
        survivor: mergedEntity,
        absorbedId: absorbed._id,
        deletedDuplicateEdgeIds: mergeResult.deletedDuplicateEdgeIds,
        endpointRuleWarnings: plan.endpointRuleWarnings,
      },
    };
  },
};

/**
 * Delete one entity — through the same guard the REST route uses, not a re-implementation of it.
 *
 * `entityDeleteBlockers` owns the whole decision: the `strictLinkage` check, the blocking set, the face
 * exemption, and the sentence. Both doors used to do all four themselves and answered differently — this one
 * threw prose with no structured rows, while REST claimed "inbound references" about a check that reads both
 * ends of every edge. An agent could not tell which end of which edge to clear, and a REST client was told
 * the wrong one.
 */
export const delete_entityTool: ToolHandler = {
  name: 'delete_entity',
  description: 'Delete an entity by id. IRREVERSIBLE, and it is a DELETE rather than a retire — if you want the record to stop appearing in semantic search while staying readable and traversable, set `suppressEmbeddings` on it instead.\n\n'
    + 'A REFUSAL HERE IS USUALLY CORRECT. With `strictLinkage` on, an entity is refused while an edge, fact, chrono entry or file still references it, and the refusal names each one — for an EDGE, including which of its ends this entity is, because that is the end you have to clear. Note that BOTH ends count: an edge pointing FROM this entity blocks the delete exactly as one pointing at it does, since either would be left dangling. Resolve them first, or `graph_merge` into the record that should have held them.\n\n'
    + 'OR DELETE IT WITH ITS BLOCKING EDGES, in one call: pass the `token` from `delete_entity_preview` as `cascadeToken`. The cascade removes those edges, each with its tombstone, a chunk at a time — a chunk lands whole or not at all, so a failure never leaves an edge gone without the tombstone that tells peers — and then the entity. A fact, chrono entry or file that still names the entity refuses the cascade BEFORE anything is removed.\n\n'
    + 'It writes a TOMBSTONE, so the deletion propagates to peer instances on the next sync: ' + DELETION_REACH + ' A space that syncs will not quietly resurrect the record from a peer, and the tombstone is why.\n\n'
    + FORKS_GO_WITH_THEIR_SUBJECT,
  mutating: true,
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
    type: 'object',
    properties: {
      space: s.requiredSpace,
      id: {
        type: 'string', minLength: 1,
        description: 'The entity\'s `_id`. An id that does not exist is an ERROR, not a silent success. In '
          + 'a space with strict linkage the delete is REFUSED while anything still references this entity, '
          + 'which is the one delete tool that behaves that way. A tombstone is written, so re-creating the '
          + 'record with the same id does not undo it.',
      },
      cascadeToken: {
        type: 'string', minLength: 1,
        description: 'The `token` from `delete_entity_preview`, which turns this into a CASCADE: it '
          + 'removes the edges that block the delete, and then the entity. Refused if the list has changed '
          + 'since the preview — so a record created after you looked cannot be deleted by a decision taken '
          + 'before it existed. Nothing at the other end of those edges is touched.',
      },
    },
    required: ['space', 'id'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { args: a, callSpace } = ctx;
    const id = String(a['id'] ?? '').trim();
    if (!id) throw new Error('id must not be empty');

    for (const mid of [callSpace]) {
      const existing = await getEntityById(mid, id);
      if (!existing) continue;
      /*
       * `F-17`: the CASCADE, when the caller quotes back a token from `delete_entity_preview`.
       *
       * Same parameter, same refusals, same commit as the REST door — and the same function under both, so
       * neither can enforce a rule the other does not. The token binds to the SET, so a record added since
       * the preview cannot be removed by a decision taken before it existed.
       */
      const cascadeToken = a['cascadeToken'];
      if (cascadeToken !== undefined) {
        const r = await deleteEntityCascade(mid, id, cascadeToken, ctx.actor);
        if (r.ok) {
          return { content: [{ type: 'text' as const,
            text: `Entity deleted (ID ${id}), with ${r.removed.length} edge(s).` }],
      structuredContent: { _id: id, deleted: true, removedEdgeIds: r.removed } };
        }
        // Not pretty-printed: indentation is billed to the caller's context and read by nothing —
        // `mcp-recall-payload.test.js` refuses it, and an agent pays for every space.
        throw new Error(`${r.error}

What would go now: ${JSON.stringify(r.preview)}`);
      }
      // The SAME sentence REST answers, from the same function — see `entityDeleteBlockers`. Both doors
      // wording one rule separately is how this one ended up claiming a direction it never checked.
      const block = await entityDeleteBlockers(mid, id);
      if (block) throw new Error(block.message);
      if (await deleteEntity(mid, id, ctx.actor)) {
        return { content: [{ type: 'text' as const, text: `Entity deleted (ID ${id}).` }],
      structuredContent: { _id: id, deleted: true } };
      }
    }
    throw new NotFoundError(notFoundSentence('Entity', id));
  },
};
