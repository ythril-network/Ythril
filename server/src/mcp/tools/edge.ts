import type { ToolHandler, ToolContext, ToolResult, ToolSchemas } from './types.js';
import { shapeError } from '../../brain/write-shape.js';
import { TTL_DAYS_SCHEMA, SUPPRESS_EMBEDDINGS_SCHEMA, SUPERSEDED_SCHEMA, ttlDaysFromArgs, unitScoreSchema, waitForEmbeddingSchema, DELETION_REACH, FORKS_GO_WITH_THEIR_SUBJECT, FORK_ROWS_ARE_READ_ONLY } from './shared.js';
import { validateDeleteFields } from '../../brain/delete-fields.js';
import { deleteEdge, getEdgeById, updateEdgeById, upsertEdge } from '../../brain/edges.js';
import { EDGE_PERIOD_SCHEMAS, WALK_VALIDITY_SCHEMAS, momentRead, walkValidity } from '../../brain/edge-validity.js';
import { traverseGraph } from '../../brain/traverse-graph.js';
import { transitiveWalk } from '../../brain/frontier-query.js';
import { readMetaForWrite } from '../../spaces/schema-stamp.js';
import { labelReadingsFor } from '../../spaces/schema-closure-memo.js';
import { relabelSentAs } from '../../brain/write-plan/edge-declared-form.js';
import type { NormalisedFrom } from '../../brain/write-plan/edge-declared-form.js';
import { normalisedLine } from '../../brain/normalised-answer.js';
import { readEditAudit } from '../../brain/edit-audit.js';
// The shared write gate, imported rather than reimplemented — see the note in memory.ts.
import { type UpdateValidation } from '../../brain/write-validation.js';
import { schemaWarningAnswer, UNDECLARED_KEY_RULE, UNKNOWN_ARGUMENT_RULE, VIOLATION_ROW_RULE } from '../schema-warnings.js';
import { getConfig } from '../../config/loader.js';
import { isStrictLinkage } from '../../spaces/space-lookup.js';
import { findFirstAcrossMembers } from '../../spaces/across-members.js';
import { readSpacesOfCall } from '../../spaces/read-scope.js';
import { edgeEndpointKind, edgeEndpointKindSchema, isWellFormedRef } from '../../brain/entity-refs.js';
import type { RefKind } from '../../config/types-knowledge.js';
import { resolveMetaRefs, getSpaceMeta } from '../../spaces/schema-validation.js';
import { parseRecordSuppression } from '../../brain/suppress-embeddings.js';
import { parseRecordSuperseded } from '../../brain/record-flag.js';
import { withTraverseBodies } from '../../brain/traverse-bodies.js';
import { LANG_SCHEMA, langOf } from '../../brain/language-read.js';
import { normaliseProjection } from '../../brain/projection.js';
import { pageTraversal } from '../../brain/traverse-page.js';
import { defaultBudgetChars, carriagesFor } from '../../brain/result-budget.js';
import { spillResultSet } from '../../brain/graph-spill.js';
import { pageBudgetSchema } from './_page-budget-schema.js';
import { MAX_TAGS, MAX_DELETE_FIELDS, MAX_EDGE_LABELS } from '../../util/request-bounds.js';
import { NotFoundError, notFoundSentence } from '../../util/errors.js';
import { WALK_BOUNDS } from '../../brain/walk-bounds.js';

export const save_edgeTool: ToolHandler = {
  name: 'save_edge',
  description: 'Create or update a directed relationship between two entities.\n\n'
    + 'IDENTITY IS THE TRIPLET `(from, to, label)` — there is no id anywhere in the call, so EVERY repeat of the same triplet is an update of the existing edge and nothing in the arguments suggests it. Properties merge over what is stored; an absent `properties` means "leave them alone", not "clear them". Change the label and you have a second, different edge rather than a renamed one.\n\n'
    + 'DIRECTION IS PART OF THE MEANING. `from`/`to` are not interchangeable, and `depends_on` reversed is a different claim about the world. A traversal follows them separately (`direction: outbound|inbound|both`), so a reversed edge is not merely untidy — it is unreachable from the side that should have found it.\n\n'
    + 'AN INVERSE NAME WRITES THE DECLARED EDGE. Where the space declares `owns` with `inverseOf: ownedBy`, `Fluffy ownedBy Mia` IS `Mia owns Fluffy`: it is stored as that one edge, under the id that write would have, and the answer carries `normalisedFrom` (the label and ends you sent) beside the stored `label`, `from` and `to`. A symmetric label written backwards lands on the edge already stored. Nothing is refused for the inverse name: the label\'s endpoint and functional rules judge the declared edge. It costs no extra read; a traversal asking either name finds the one edge.\n\n'
    + 'A SUB-LABEL IS ITS OWN RELATIONSHIP. Where the space declares `owns` with `subLabelOf: [relatedTo]` (or `equivalentLabel`), a write of `relatedTo` between two records that hold an `owns` edge is a second edge, never a duplicate of it, and a functional label counts its own edges only; reads (a traversal or SPARQL pattern of `relatedTo`) find the `owns` edge too.\n\n'
    + 'Both endpoints must name records that exist when the space uses strict linkage — entities by default, or a fact, chrono entry or file when `fromKind`/`toKind` says so; that is a refusal, not a dangling edge. So is an entity end that was deleted or merged while the edge was being written (`409` `endpoint_removed`; the edge was taken back, so read the graph again before retrying). And an edge IS a searchable record: it carries its own embedding and competes with knowledge for a recall\'s result slots, which is why `recall` has a `types` filter.\n\n'
    + 'A LABEL CAN DICTATE WHAT SITS AT EACH END, AND HOW MANY. A space may declare that `reports_to` runs from a person to a person, and that a person reports to at most one manager; this write is REFUSED when it breaks either, with `fromType`, `toType` or `functional` as the violation field and the admitted types in the reason. Read `typeSchemas.edge` from `space_meta` before inventing a label, or expect the refusal to teach you the model one edge at a time. A subject holds at most ONE edge under a functional label, whatever its `to`; "another edge" means a different `to` or end kind. Re-writing the same edge is never a cardinality breach — an edge is not its own duplicate. Writers that run at the same time cannot both win: in a strict space the loser is refused exactly as a sequential second write is, and only one that keeps losing answers a conflict (409). An endpoint that resolves to nothing is not a type breach, because a space may permit dangling references.\n\n'
    + 'IF THE SPACE VALIDATES: `introduced` are violations this write caused and are what refuses it; `preExisting` were already stored, are reported, and do NOT block. Branch on `introduced`.\n\n'
    + VIOLATION_ROW_RULE + '\n\n'
    + UNKNOWN_ARGUMENT_RULE,
  mutating: true,
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
          type: 'object',
          properties: {
            space: s.requiredSpace,
            from: {
              type: 'string', minLength: 1,
              description: 'Source record ID — an entity ID (UUID v4) unless `fromKind` says otherwise, and '
                + 'a space-relative PATH when `fromKind` is `file`. Required to name a record that exists '
                + 'when the space uses strict linkage, looked up in the collection `fromKind` names.',
            },
            to: {
              type: 'string', minLength: 1,
              description: 'Target record ID — an entity ID (UUID v4) unless `toKind` says otherwise, and a '
                + 'space-relative PATH when `toKind` is `file`. Required to name a record that exists when '
                + 'the space uses strict linkage, looked up in the collection `toKind` names.',
            },
            fromKind: edgeEndpointKindSchema('from'),
            toKind: edgeEndpointKindSchema('to'),
            label: { type: 'string', minLength: 1, description: 'Relationship label (e.g. "works_at", "knows").' },
            type: { type: 'string', description: 'Optional edge type (e.g. "causal", "attribution"). Free text: nothing validates it, and surrounding whitespace is trimmed where it is written through REST or `update_edge`. What a space\'s schema declares and validates for an edge is its `label`.' },
            weight: unitScoreSchema('Optional strength for this relationship, 0 to 1. Nothing derives it '
              + 'and nothing ranks on it — it is stored, returned, and sortable by `filter`, so it means '
              + 'whatever you decide it means. The 0–1 bound is enforced HERE and not on `save_bulk`, whose '
              + 'per-item schemas are for discovery only.'),
            ...EDGE_PERIOD_SCHEMAS,
            tags: {
              type: 'array', maxItems: MAX_TAGS, items: { type: 'string' },
              description: 'Categorisation tags. MERGED over the stored tags when the same triplet already '
                + 'exists, so no value here removes one. They are part of what gets embedded, so a tag '
                + 'affects how this edge ranks in a `recall` as well as being filterable.',
            },
            description: { type: 'string', description: 'Optional prose description of why this relationship exists.' },
            properties: {
              type: 'object',
              description: 'Optional structured key-value metadata for this edge. ' + UNDECLARED_KEY_RULE,
              additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
            },
            waitForEmbedding: waitForEmbeddingSchema('edge', false),
            suppressEmbeddings: SUPPRESS_EMBEDDINGS_SCHEMA,
            superseded: SUPERSEDED_SCHEMA,
            ttlDays: TTL_DAYS_SCHEMA,
          },
          required: ['space', 'from', 'to', 'label'],
          additionalProperties: false,
        }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { args: a, callSpace } = ctx;
    const from = String(a['from'] ?? '');
    const to = String(a['to'] ?? '');
    const label = String(a['label'] ?? '');
    if (!from) throw new Error('from must not be empty');
    if (!to) throw new Error('to must not be empty');
    if (!label) throw new Error('label must not be empty');
    const weight = typeof a['weight'] === 'number' ? a['weight'] : undefined;
    const edgeType = typeof a['type'] === 'string' ? a['type'] : undefined;
    const description = typeof a['description'] === 'string' ? a['description'] : undefined;
    const edgeTags = Array.isArray(a['tags']) ? (a['tags'] as string[]) : undefined;
    const edgeProps = (a['properties'] != null && typeof a['properties'] === 'object' && !Array.isArray(a['properties']))
      ? (a['properties'] as Record<string, string | number | boolean>)
      : undefined;
    // `W-14`..`W-22`: the same table the REST door reads, so the two cannot disagree about a value. The
    // dispatcher has already run this tool's own schema; what reaches here is what the schema does not
    // declare.
    const shapeErr = shapeError('edge', a);
    if (shapeErr) throw new Error(shapeErr);
    const fromKind = edgeEndpointKind(a['fromKind'] as RefKind | undefined);
    const toKind = edgeEndpointKind(a['toKind'] as RefKind | undefined);
    if (isStrictLinkage(callSpace)) {
      // The shape a valid endpoint has depends on its kind: a UUID v4 for three of the four, and a
      // space-relative path for a file. Testing both ends against `UUID_V4_RE` regardless — which is what
      // this did — refuses every legitimate file endpoint with a message about entity IDs.
      if (!isWellFormedRef(fromKind, from)) throw new Error(`from must be a valid ${fromKind} reference, not a name`);
      if (!isWellFormedRef(toKind, to)) throw new Error(`to must be a valid ${toKind} reference, not a name`);
      // Shape is not existence, and existence is `edgeRefusal`'s, asked inside `upsertEdge` with the schema — the one
      // function the REST door, the batch and an inline edge ask too. A UUID v4 that names a CHRONO passes the checks
      // above, and an edge to an entity that is not there stores fine and is invisible to every graph query —
      // `traverse` and `recall(traverse:1)` hydrate neighbours from the entity collection, so a dangling endpoint
      // yields no node and no edge (reported by the canary, who lost a 33-day incident timeline to it).
    }

    // Schema validation of the record this upsert will PRODUCE. An edge's identity is (from, to, label)
    // with no id in the call at all, so EVERY repeat upsert merges into the stored edge — and nothing in
    // the payload hints at it. Validating the payload alone made a one-property patch look incomplete.
    const edgeMetaRaw = getConfig().spaces.find(s => s.id === callSpace)?.meta;
    const edgeMeta = edgeMetaRaw ? resolveMetaRefs(edgeMetaRaw) : undefined;
    /*
     * The schema check lives in `upsertEdge` now, not here — see the note at its definition. It sat at this
     * tool and at the REST route, one rule written twice and reachable around both.
     * `onValidation` hands the classification back so the `warn`-mode tail below is unchanged and no second
     * `findEdgeByTriplet` runs.
     */
    const edgeTtlDays = ttlDaysFromArgs(a);
    let edgeCheck: UpdateValidation | undefined;
    // The record tier, which no create door stated until 2026-09-02. `parseRecordSuppression` owns the
    // grammar, so a change to it reaches every create door at once rather than one at a time.
    const supCreate = parseRecordSuppression(a);
    if (!supCreate.ok) throw new Error(supCreate.error);
    const susCreate = parseRecordSuperseded(a);
    if (!susCreate.ok) throw new Error(susCreate.error);
    // A refusal (`EdgeSchemaViolation`, a `SchemaViolationError`) is answered by `callTool` — the structured 422 every
    // refused record write gets, `violations` as data and not as a tail on the sentence.
    // Q-767: what the write was sent as, when it was stored as its declared edge (an inverse name, a symmetric reverse).
    let normalisedFrom: NormalisedFrom | undefined;
    const edge = await upsertEdge(callSpace, from, to, label, weight, edgeType, description, edgeProps, edgeTags, ctx.actor, edgeTtlDays,
      {
        ...(a['waitForEmbedding'] === true ? { waitForEmbedding: true } : {}),
        ...(supCreate.value !== undefined ? { suppressEmbeddings: supCreate.value } : {}),
        ...(susCreate.value !== undefined ? { superseded: susCreate.value } : {}),
        ...(a['fromKind'] !== undefined ? { fromKind } : {}),
        ...(a['toKind'] !== undefined ? { toKind } : {}),
        // Q-877: as sent (`shapeError` above refused a bound that is no instant); the planner stores the normalised form.
        ...(typeof a['validFrom'] === 'string' ? { validFrom: a['validFrom'] } : {}),
        ...(typeof a['validUntil'] === 'string' ? { validUntil: a['validUntil'] } : {}),
        onValidation: c => { edgeCheck = c; },
        onNormalised: n => { normalisedFrom = n; },
      });
    const schemaWarnings = schemaWarningAnswer(edgeMeta, edgeCheck as UpdateValidation | undefined);
    let edgeMsg = `Edge '${label}' (${from} → ${to}) upserted (ID ${edge._id}).`;
    if (normalisedFrom) edgeMsg += `\n${normalisedLine(normalisedFrom, edge)}`;
    for (const line of schemaWarnings.lines) edgeMsg += `\n${line}`;
    return {
      content: [{ type: 'text' as const, text: edgeMsg }],
      structuredContent: { ...edge, ...(normalisedFrom ? { normalisedFrom } : {}), ...schemaWarnings.structured },
    };
  },
};

export const update_edgeTool: ToolHandler = {
  name: 'update_edge',
  description: 'Update one edge by its ID. ' + FORK_ROWS_ARE_READ_ONLY + 'Every field except `id` is optional; a field you omit is left '
    + 'exactly as it was.\n\n'
    + 'IT CANNOT REPOINT AN EDGE. There is no `from`/`to` here, deliberately: an edge that changes either end '
    + 'is a different relationship, not an edited one, and rewriting it in place would silently invalidate '
    + 'anything already traversed through it. Delete this edge and `save_edge` the new one.\n\n'
    + 'CHANGING THE `label` MOVES THE EDGE UNDER A DIFFERENT RULE. A space can declare what sits at each end of '
    + 'a label and whether a subject may have more than one; the ends cannot change here, but the label can, so '
    + 'the check is against the NEW label\'s rule and this update is refused when the existing ends do not fit '
    + 'it. A violation the edge already had does not block an edit that leaves the ends and the label alone. A '
    + 'relabel onto a functional label cannot win a race either: when a concurrent writer takes the subject first '
    + 'it is refused as a second edge, and a relabel onto an identity another edge holds answers a conflict '
    + '(409, identity taken), never a raw error.\n\n'
    + 'MERGE, NOT REPLACE, for `tags` and `properties`. Sending `tags: ["b"]` on an edge tagged `["a"]` leaves '
    + 'it tagged `["a","b"]`. Note that `update_fact` REPLACES tags instead — one word of difference between '
    + 'tools that otherwise take the same arguments. To remove a tag or a property here, use `deleteFields` '
    + 'with its dot path; there is no way to shrink either by sending a smaller value.\n\n'
    + 'EDGES ARE SEARCHABLE RECORDS, which is why `suppressEmbeddings` exists on this tool at all: an edge '
    + 'carries a label and a description, they get embedded, and they compete with knowledge records for a '
    + 'recall `topK`. Excluding a busy structural edge is how you stop it crowding out the records it '
    + 'connects.\n\n'
    + 'PARAMETERS:\n'
    + '- `id` — the edge\'s `_id`, as `graph_traverse`, `filter` and `recall`\'s `_graph` report it. Required.\n'
    + '- `label` — the relationship\'s name, replaced when sent. Re-embeds, AND CHANGES THE `_id`: since 3.6 an edge id is derived from `(from, to, label)` so two peers creating one relationship agree on its id without talking, and a label is part of that identity. The result carries the NEW `_id` and the old one 404s — read it back rather than reusing the id you sent. A declared inverse name (`ownedBy` of `owns`) stores the declared edge instead, its ends swapped, and the answer carries `normalisedFrom` (the label and ends you asked for). Every other field patches in place. The same happens to an edge whose endpoint moves in an entity merge.\n'
    + '- `type` — replaced when sent. The edge property `type` is free text and nothing validates it; what a space '
    + 'declares and validates for an edge is keyed by its `label`.\n'
    + '- `weight` — 0 to 1. Ranking uses it; traversal does not filter on it.\n'
    + '- `validFrom` / `validUntil` — the period the relationship holds for, `[validFrom, validUntil)`, each replaced when sent and stored as one UTC '
    + 'instant (`validUntil: "2023"` holds through 2023). Judged against the stored other bound: a period that ends before it starts is refused naming both. '
    + '`deleteFields: ["validUntil"]` opens it again.\n'
    + '- `description` — replaced when sent.\n'
    + '- `tags` — MERGED into the existing tags, never replacing them.\n'
    + '- `properties` — MERGED key by key. String, number or boolean values only.\n'
    + '- `deleteFields` — dot-notation paths to remove, permanently and with no undo. System fields are '
    + 'refused. This is the ONLY way to unset anything, and it runs AFTER the merge above.\n'
    + '- `suppressEmbeddings` — see its own description. It removes the vector, so `recall` can no longer '
    + 'RANK this edge by meaning. It does NOT remove the edge from the graph: `graph_traverse` still walks it, and a '
    + 'recall on either endpoint still expands through it into `_graph`. Excluding an edge hides it from '
    + 'ranking, never from traversal.\n'
    + '- `ttlDays` — this edge\'s own expiry, the MOST specific of three tiers: it beats the type\'s retention '
    + 'window, which beats the space-wide one.\n'
    + '\n'
    + 'RESPONSE: one line with the edge\'s id and its new `seq` — the edge\'s version, which a peer compares to know '
    + 'whether this copy is newer. An edge whose next version would pass the ceiling is refused (`409` `record_version_at_ceiling`, nothing '
    + 'written). A patch that sets an end\'s kind to entity is refused (`409` `endpoint_removed`) when that entity was deleted meanwhile, and the edge is taken back. '
    + 'An edit that other writes keep moving ahead of, on every one of its tries, is refused (`409` `write_race_lost`, nothing written; send it again). '
    + 'An id that does not exist is an error, not a silent no-op.\n\n'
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
              description: 'The edge\'s `_id`, as `graph_traverse`, `recall` and `filter` report it. Required, '
                + 'and an id that names nothing is an ERROR rather than a silent no-op. Note this addresses '
                + 'the edge by id, while `save_edge` addresses it by the from/to/label TRIPLET.',
            },
            label: {
              type: 'string',
              description: 'Replaces the relationship label. It is part of the identity `save_edge` uses '
                + '(from + to + label), so renaming it here means a later `save_edge` with the OLD label '
                + 'creates a second edge instead of updating this one. It is also embedded, so it changes '
                + 'how this edge ranks.',
            },
            type: {
              type: 'string',
              description: 'Replaces the edge type (e.g. "causal", "attribution"). Free text — nothing '
                + 'validates it against a list, and it is not part of the edge\'s identity.',
            },
            weight: unitScoreSchema('Replaces the stored weight, 0 to 1. Omitting it leaves the old value '
              + 'in place, so there is no value here that clears one — use `deleteFields: ["weight"]`.'),
            // The same two fields as `save_edge`; a bound you omit keeps the stored one, and `deleteFields` clears either (the period is then open there).
            ...EDGE_PERIOD_SCHEMAS,
            description: {
              type: 'string',
              description: 'Replaces the prose explanation of why this relationship exists. Embedded with '
                + 'the label, so it widens what a `recall` can match this edge on. Clearing it needs '
                + '`deleteFields: ["description"]`.',
            },
            tags: {
              type: 'array', maxItems: MAX_TAGS, items: { type: 'string' },
              description: 'MERGED into the stored tags, never replacing them — so no value here removes a '
                + 'tag. `update_fact` and `update_chrono` REPLACE the same field; this tool and '
                + '`update_entity` merge. Removing one is `deleteFields`, with `tags` for all of them.',
            },
            properties: {
              type: 'object',
              description: 'Key-value properties to merge with existing. Values must be string, number, or boolean. ' + UNDECLARED_KEY_RULE,
              additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
            },
            fromKind: edgeEndpointKindSchema('from'),
            toKind: edgeEndpointKindSchema('to'),
            suppressEmbeddings: SUPPRESS_EMBEDDINGS_SCHEMA,
            superseded: SUPERSEDED_SCHEMA,
            deleteFields: { type: 'array', maxItems: MAX_DELETE_FIELDS, items: { type: 'string' }, description: 'Dot-notation paths to delete from the edge (e.g. ["properties.oldKey", "description"]). System fields (id, name, type, spaceId, createdAt, updatedAt) cannot be deleted. Deletions are permanent.' },
            ttlDays: TTL_DAYS_SCHEMA,
          },
          required: ['space', 'id'],
          additionalProperties: false,
        }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { args: a, callSpace } = ctx;
    const id = String(a['id'] ?? '').trim();
    if (!id) throw new Error('id must not be empty');
    // `W-14`..`W-22`: the same table the REST door reads, so the two cannot disagree about a value. The
    // dispatcher has already run this tool's own schema; what reaches here is what the schema does not
    // declare.
    const shapeErr = shapeError('edge', a);
    if (shapeErr) throw new Error(shapeErr);
    // Validate deleteFields
    const dfResult = validateDeleteFields(a['deleteFields']);
    if (!dfResult.ok) throw new Error(dfResult.error);
    const dfPaths: string[] | undefined = Array.isArray(a['deleteFields']) && (a['deleteFields'] as string[]).length > 0 ? a['deleteFields'] as string[] : undefined;
    const updates: Parameters<typeof updateEdgeById>[2] = {};
    // Q-877: as sent (`shapeError` above refused a bound that is no instant); the writer normalises it and judges it against the stored period.
    if (typeof a['validFrom'] === 'string') updates.validFrom = a['validFrom'];
    if (typeof a['validUntil'] === 'string') updates.validUntil = a['validUntil'];
    const sup = parseRecordSuppression(a);
    if (!sup.ok) throw new Error(sup.error);
    if (sup.value !== undefined) updates.suppressEmbeddings = sup.value;
    const sus = parseRecordSuperseded(a);
    if (!sus.ok) throw new Error(sus.error);
    if (sus.value !== undefined) updates.superseded = sus.value;
    if (typeof a['label'] === 'string') updates.label = (a['label'] as string).trim();
    if (typeof a['description'] === 'string') updates.description = a['description'] as string;
    if (Array.isArray(a['tags'])) updates.tags = a['tags'] as string[];
    if (a['properties'] != null && typeof a['properties'] === 'object' && !Array.isArray(a['properties'])) {
      updates.properties = a['properties'] as Record<string, string | number | boolean>;
    }
    if (typeof a['weight'] === 'number') updates.weight = a['weight'] as number;
    if (typeof a['type'] === 'string') updates.type = (a['type'] as string).trim();
    // Correcting an endpoint's kind, on the same door as every other correction. The enum is enforced by the
    // dispatcher before this handler runs, so an unknown value never reaches here — unlike REST, where the
    // route has to refuse it itself. Same allowed set on both, from one definition.
    if (typeof a['fromKind'] === 'string') updates.fromKind = a['fromKind'] as RefKind;
    if (typeof a['toKind'] === 'string') updates.toKind = a['toKind'] as RefKind;
    const ttlDays = ttlDaysFromArgs(a);
    // Nothing to change, answered in the one sentence every update door says, over the one set of fields the write takes.
    // Loaded here, not at the top: the judge's module imports this tool to read its schema (no-runtime-import-cycles).
    const { atLeastOneFieldRefusal, carriesAnyAcceptedField } = await import('../../contract/write-accepts.js');
    if (!carriesAnyAcceptedField(a, 'edge.update')) throw new Error(atLeastOneFieldRefusal('edge.update'));

    // Validate the edge AS IT WILL BE, against the meta of the member space it actually lives in. This
    // path had no schema validation at all, so `label` could be moved outside the allowlist that
    // `save_edge` enforces on the very same record.
        /*
     * The schema check moved into the writer, which validates the record it is about to store rather than a
     * rebuilt simulation of it. `assertUpdateAllowed` threw exactly the `SchemaViolationError` the writer now
     * throws, so nothing about this tool's failure shape changes — the block was pure duplication, and the
     * duplicate is the one that drifted.
     */

    // Q-50: the before, read ahead of the write, so the audit entry carries the change list its REST twin's does.
    const audit = await readEditAudit(callSpace, mid => getEdgeById(mid, id), id, a, 'edge');
    let updCheck: UpdateValidation | undefined;
    const updatedEdge = await findFirstAcrossMembers([callSpace], mid => updateEdgeById(mid, id, updates, dfPaths, ctx.actor, ttlDays, undefined, c => { updCheck = c; }));
    if (updatedEdge) { const s = audit.snapshots(updatedEdge); ctx.recordChanges?.(s.before, s.after); }
    if (!updatedEdge) throw new NotFoundError(notFoundSentence('Edge', id));
    const schemaWarnings = schemaWarningAnswer(getSpaceMeta(updatedEdge.spaceId), updCheck);
    // Q-767: a relabel onto an inverse name is stored as the declared edge, its ends swapped; the answer says what was asked.
    const normalisedFrom = relabelSentAs(labelReadingsFor(readMetaForWrite(updatedEdge.spaceId)), updates.label, updatedEdge);
    return {
      content: [{ type: 'text' as const, text: [`Edge '${updatedEdge.label}' updated (ID ${updatedEdge._id}, seq ${updatedEdge.seq}).`,
        ...(normalisedFrom ? [normalisedLine(normalisedFrom, updatedEdge)] : []), ...schemaWarnings.lines].join('\n') }],
      structuredContent: { ...updatedEdge, ...(normalisedFrom ? { normalisedFrom } : {}), ...schemaWarnings.structured },
    };
  },
};

// The walk's bounds, from the one table the identity check's walk reads too (`walk-bounds.ts`).
const { maxDepth: MAX_DEPTH, defaultDepth: DEFAULT_DEPTH, maxLimit: MAX_LIMIT, defaultLimit: DEFAULT_LIMIT } = WALK_BOUNDS;

export const graph_traverseTool: ToolHandler = {
  name: 'graph_traverse',
  description: 'Follow edges from a starting entity and return reachable nodes up to `maxDepth` hops. For dependency analysis, impact assessment and lineage.\n\n'
    + 'NOT THE SAME AS `recall(traverse: n)`, and the difference decides which one you want:\n'
    + '• This starts from a node you ALREADY KNOW, by id. `recall`\'s expansion starts from whatever a search matched, so it answers "what is near the things about X" rather than "what is near THIS".\n'
    + '• This can follow LINKS — chrono entries, facts and files that point AT a node — which are not edges. `includeChrono`, `includeMemories` and `includeFiles` turn each kind on, and `includeChrono` is ON by default here because you came to explore a graph rather than to search. `recall` takes the SAME three flags inside `recall`\'s `traverse` object, all three defaulting OFF there because its answer is budgeted — so the difference between the two tools is the default, not the capability.\n'
    + '• This returns a flat node list with a depth on each; `recall` nests its walk under the match that reached it.\n\n'
    + 'It is also blind to meaning, which is the point: a node reached in three hops is reached whether or not it resembles anything, and nothing here is embedded or ranked. A record retired from semantic ranking is reached exactly as any other.\n\n'
    + 'AN EDGE TO A FACT, CHRONO ENTRY OR FILE IS FOLLOWED, and no flag governs it. An edge declares the KIND at each end, so `supersedes` between two facts is a real stored edge — before 5.0 the walk looked every neighbour up among entities and dropped the rest in silence, so such an edge was stored and reached by nothing. The include flags below are about IMPLICIT links (a record naming this one), of which a busy node has thousands; an edge exists only because somebody drew it, so there are exactly as many as were meant. This also means a walk can START from a fact or a chrono entry, not only an entity.\n\n'
    + 'A WALK READS AS OF NOW. An edge may hold for a period (`validFrom`, `validUntil`); a walk follows only the edges that hold at `asOf`, or overlap `validBetween`, and with neither, at the moment of the call, so an ended relationship (a past employer) is not answered as a current one. The answer carries the `asOf` (or `validBetween`) it read: send it back when you ask for another page (`skip`), so every page reads one moment and no node is skipped or repeated. `validity: "any"` follows every period. An edge with no period always holds.\n\n'
    + 'THE RESPONSE: `nodes` — each with `id`, `name`, `type`, `kind` ("entity", or the collection it lives in when it is a chrono entry, fact or file — reached either through an explicit edge or through one of the include flags) and the `depth` it was found at, `startId` itself at depth 0. `edges` — EVERY relationship among the records in `nodes`, unless `includeEdges` is false: a self-loop is listed, and a pair joined by two differently-labelled edges is listed twice. Before 5.0 this held one edge per node reached, whichever was read first, so a self-loop never appeared at all and the second edge between a pair vanished with `truncated: false` — which means nothing was cut for size. `truncated` — true when the answer is partial, for either of two reasons reported apart: `limitReached` (the walk hit `limit`; raise it to walk further) or a page cut by the byte budget (`nextSkip` present; send it back as `skip`). Nodes come WHOLE, in hop order, each page carrying the edges from its nodes back to nodes already delivered, so every edge arrives exactly once across the pages. `count` is every node the walk found, `returned` this page\'s. A PARTIAL graph answers a smaller question than it was asked — an impact assessment run on one looks complete and is not — which is why it is worth reading. `transitiveDepth: true` says the walk went past the default depth because every asked label is transitive (see `maxDepth`).',
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
          type: 'object',
          properties: {
            space: s.requiredSpace,
            startId: { type: 'string', minLength: 1, description: 'UUID of the starting record — usually an entity, but a fact or chrono entry works too, since an edge may name one at either end. It is returned as the first node at depth 0, so a walk that finds nothing still comes back with one node rather than empty — an empty `nodes` means the id resolved to nothing, which is a different answer from "it has no neighbours".' },
            direction: {
              type: 'string',
              enum: ['outbound', 'inbound', 'both'],
              default: 'outbound',
              description: 'Follow edges from the node (outbound), to the node (inbound), or both directions. Default: outbound. It narrows STORED EDGES ONLY. '
                + 'It is relative to the label you ASK: where the space declares an inverse name (`owns` with `inverseOf: ownedBy`), `ownedBy` outbound from a pet reaches its owner along the one stored `owns` edge, and the answered edge reads under `ownedBy` with `storedAs` naming the stored row; a symmetric label is followed from either end in every direction. A link is a record with a from and a to since 4.0, but which way it runs is fixed by the KINDS at its ends, not by the data: a fact names entities and entities name nothing, so there is no second direction to choose. includeChrono/includeMemories/includeFiles reach the records naming this entity whatever direction says. The traverse expansion inside recall behaves identically.',
            },
            edgeLabels: {
              type: 'array', maxItems: MAX_EDGE_LABELS,
              items: { type: 'string' },
              description: 'Filter traversal to specific edge labels only. Omit to traverse all labels. A label reads as the space declares it: its inverse name, '
                + 'and its sub-labels and equivalent labels (`subLabelOf`, `equivalentLabel`), at no extra read; an edge found under a sub-label answers under its own stored label.',
            },
            maxDepth: { type: 'number', minimum: 1, maximum: MAX_DEPTH, default: DEFAULT_DEPTH, description: `Maximum hops from startId, 1–${MAX_DEPTH}; outside that is refused, never clamped. Default ${DEFAULT_DEPTH}, except when every label in \`edgeLabels\` is declared transitive in the space's schema (\`partOf\`, or its inverse name): the walk then follows the chain to ${MAX_DEPTH} hops, still bounded by \`limit\`, and the answer carries \`transitiveDepth: true\`. A stated maxDepth always wins.` },
            limit: { type: 'number', minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT, description: `How many nodes the WALK may visit, 1–${MAX_LIMIT}; outside that is refused, never clamped. Default ${DEFAULT_LIMIT}. A walk that hit it answers \`limitReached: true\` — a partial graph that only a larger \`limit\` reaches. What the walk found then pages under the byte budget (\`skip\`, \`nextSkip\`).` },
            ...pageBudgetSchema('node'),
            // The moment the walk reads at (Q-878), declared beside the module that reads it: `brain/edge-validity.ts`.
            ...WALK_VALIDITY_SCHEMAS,
            includeChrono: { type: 'boolean', default: true, description: 'Follow chrono-to-entity links inbound, so chrono entries about a node are reached too. Chrono nodes carry kind:"chrono"; entity nodes are unchanged. Set false for entity-only results.' },
            includeMemories: { type: 'boolean', default: false, description: 'Follow fact-to-entity links inbound, so facts about a node are reached too. Fact nodes carry kind:"fact". Opt-IN rather than on by default, unlike includeChrono: facts are usually the most numerous record type and every node counts against `limit`, so enabling it on a fact-heavy space can truncate away the entities you traversed for. Raise `limit` with it.' },
            includeFiles: { type: 'boolean', default: false, description: 'Follow file-to-entity links inbound, so documents about a node are reached too. File nodes carry kind:"file" and file META ONLY — the path as `name`, plus `description` and `tags`. Never passage text: a file body is its chunks, they are the largest thing stored, and a structural walk must not pay for them. Read a chunk with the file API once you know which document you want. Opt-in, like includeMemories.' },
            includeEdges: { type: 'boolean', default: true, description: 'Whether the response carries the edge list. This does NOT change the walk — edges are how the graph is traversed, so declining to follow them would return different nodes rather than a smaller answer. Set false when you only want the reachable nodes and the connecting relationships would be wasted tokens.' },
            projection: {
              type: 'object',
              description: 'Return each reached record\'s BODY, projected — so one call reads a whole subgraph with its content instead of a walk plus a `filter` per collection over the ids it returned. The same grammar `filter` and `recall` take: fields to include (1) or exclude (0), dotted paths allowed, e.g. `{"description": 1, "properties": 1}`. Applied to every node AND every stored edge (an edge\'s `properties` carry its conditions). OMIT IT for the lean answer, which is unchanged. The walk\'s envelope always survives — `_id`, `depth`, `kind` on a node, `_id`, `from`, `to`, `label` on an edge — so `{"_id": 1}` is the lean answer; a field no read returns (the vector, `deliveredBy`, the write guard) never comes back, and `matchedText`/`embeddingModel`/`seq` only with `includeDiagnostics`. A link-derived edge has no stored document and is returned as it was.',
            },
            ...LANG_SCHEMA,
            includeDiagnostics: { type: 'boolean', default: false, description: 'With `projection`: add back `matchedText`, `embeddingModel` and `seq` on each body. Never the vector. Has no effect without `projection`, because the lean answer carries none of them.' },
          },
          required: ['space', 'startId'],
          additionalProperties: false,
        }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { args: a, callSpace  } = ctx;
    const startId = String(a['startId'] ?? '').trim();
    if (!startId) throw new Error('startId must not be empty');
    const directionRaw = typeof a['direction'] === 'string' ? a['direction'] : 'outbound';
    const validDirections = new Set(['outbound', 'inbound', 'both']);
    const direction: 'outbound' | 'inbound' | 'both' = validDirections.has(directionRaw)
      ? (directionRaw as 'outbound' | 'inbound' | 'both')
      : 'outbound';
    const edgeLabels = Array.isArray(a['edgeLabels'])
      ? (a['edgeLabels'] as unknown[]).filter((l): l is string => typeof l === 'string')
      : undefined;
    const limit = typeof a['limit'] === 'number' ? Math.min(Math.max(1, a['limit']), MAX_LIMIT) : DEFAULT_LIMIT;

    const memberIds = readSpacesOfCall(ctx, callSpace);
    /*
     * Q-766: a walk asking ONLY transitive labels (in every member) with no `maxDepth` walks to the cap, since the chain is what such a label
     * means; `limit` and the hop budget still bound it. The answer says so (`transitiveDepth`), never silently. A stated depth always wins.
     */
    const transitiveDepth = typeof a['maxDepth'] !== 'number' && transitiveWalk(memberIds, edgeLabels);
    const maxDepth = typeof a['maxDepth'] === 'number' ? Math.min(Math.max(1, a['maxDepth']), MAX_DEPTH)
      : transitiveDepth ? MAX_DEPTH : DEFAULT_DEPTH;
    // One language per marked property (Q-998), read before the walk: a `lang` that cannot be read is refused without reading the space.
    const lang = langOf(a);
    // The moment the walk reads at (Q-878): named, every period, or now (D-85), read once for every member and every hop.
    const period = walkValidity(a);
    if ('error' in period) throw new Error(period.error);
    // Same default and same opt-out as REST — a rule that reaches one door and not the other is the defect
    // four brain-API fixes were about.
    const result = await traverseGraph(memberIds, startId, direction, edgeLabels, maxDepth, limit,
      a['includeChrono'] !== false, a['includeMemories'] === true, a['includeFiles'] === true,
      a['includeEdges'] !== false, period.at);
    // The bodies are read and chosen in `lang` even without a projection.
    const bodies = await withTraverseBodies(memberIds, result,
      normaliseProjection(a['projection'] as Record<string, unknown> | undefined), a['includeDiagnostics'] === true, lang);
    // Q-132: whole nodes in hop order under the byte budget, the same function the REST route pages through.
    const paged = await pageTraversal(bodies, a, {
      budgetChars: defaultBudgetChars(ctx.transport),
      carriages: carriagesFor(ctx.transport),
      spillRemainder: remainder => spillResultSet({
        issuedTo: ctx.actor?.tokenId, results: remainder, request: { startId, direction, maxDepth, limit },
      }),
    });
    if (!paged.ok) throw new Error(paged.error);
    // The moment the walk read (Q-878), so a caller paging it with `skip` sends it back as `asOf` instead of reading the next page at a later now.
    const body = { ...paged.body, ...momentRead(period.at), ...(transitiveDepth ? { transitiveDepth: true } : {}) };
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify(body),
      }],
      structuredContent: { ...body },
    };
  },
};

/**
 * Delete one edge.
 *
 * This tool is the reported gap, in the reporter's words: an agent could `delete_space_data` but could not delete
 * a single edge. REST has deleted all four record types since it existed; MCP had `delete_fact` and
 * nothing else — so the only edge-removal an agent could reach was destroying the entire space.
 */
export const delete_edgeTool: ToolHandler = {
  name: 'delete_edge',
  description: 'Delete one edge by its ID. IRREVERSIBLE — there is no undelete and no trash.\n\n'
    + 'THE ENTITIES AT EITHER END ARE NOT TOUCHED. Deleting an edge removes the RELATIONSHIP and nothing '
    + 'else: both endpoints stay exactly as they were, and every other edge between them survives. This is '
    + 'the tool for "these two are not related after all", not for removing a record.\n\n'
    + 'IT IS ALSO HOW YOU REPOINT AN EDGE. `update_edge` deliberately has no `from`/`to` — an edge whose end '
    + 'changed is a different relationship — so the sequence is delete this one, then `save_edge` the new '
    + 'one.\n\n'
    + 'IF YOU WANT IT OUT OF SEARCH RATHER THAN GONE, set `suppressEmbeddings` with `update_edge` '
    + 'instead. Edges are searchable records and compete with knowledge for a recall `topK`; excluding one '
    + 'stops it being ranked while `graph_traverse` still walks it and recall still expands through it. Deleting it '
    + 'removes it from the graph as well, which is a much larger change than "it was crowding my results".\n\n'
    + 'IT IS NEVER REFUSED FOR BEING REFERENCED, and unlike facts and chrono entries that did not change '
    + 'in 4.0: nothing can point AT an edge. Links run from a fact, chrono entry or file to what it is '
    + 'about, and an edge is never the target of one.\n\n'
    + 'A TOMBSTONE IS WRITTEN, so the deletion propagates to peer instances on the next sync: ' + DELETION_REACH + ' The edge is '
    + 'not quietly resurrected from a peer that still has it. That is also why re-creating it with the same '
    + 'id does not undo this — the tombstone outranks it. Use a new id.\n\n'
    + FORKS_GO_WITH_THEIR_SUBJECT + '\n\n'
    + 'PARAMETERS:\n'
    + '- `id` — the edge\'s `_id`, as `graph_traverse`, `filter` and recall\'s `_graph` report it. Required. An id '
    + 'that does not exist is an ERROR, not a silent success.\n'
    + '\n'
    + 'RESPONSE: one line confirming the id that was deleted.',
  mutating: true,
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
    type: 'object',
    properties: {
      space: s.requiredSpace,
      id: {
        type: 'string', minLength: 1,
        description: 'The edge\'s `_id`. An id that does not exist is an ERROR, not a silent success. '
          + 'Deleting an edge NEVER touches the two entities it joined — it removes the relationship only. A '
          + 'tombstone is written, so re-creating it with the same id does not undo this.',
      },
    },
    required: ['space', 'id'],
    additionalProperties: false,
  }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { args: a, callSpace } = ctx;
    const id = String(a['id'] ?? '').trim();
    if (!id) throw new Error('id must not be empty');

    const deleted = await findFirstAcrossMembers([callSpace], mid => deleteEdge(mid, id, ctx.actor));
    if (!deleted) throw new NotFoundError(notFoundSentence('Edge', id));
    return { content: [{ type: 'text' as const, text: `Edge deleted (ID ${id}).` }],
      structuredContent: { _id: id, deleted: true } };
  },
};
