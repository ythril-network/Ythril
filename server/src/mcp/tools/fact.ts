/**
 * MCP fact CRUD tools — `saveFact`, `update_fact`, `delete_fact`.
 *
 * The cross-type retrieval tools (`recall`/`find_similar`/`query`) live in `search.ts` and the
 * cross-type batch writer (`save_bulk`) in `bulk.ts`; this file is just fact create/update/delete.
 */

import type { ToolHandler, ToolContext, ToolResult, ToolSchemas } from './types.js';
import { shapeError } from '../../brain/write-shape.js';
import { validateDeleteFields } from '../../brain/delete-fields.js';
import { deleteFact, listFacts, saveFact, updateFact } from '../../brain/fact.js';
import { readEditAudit } from '../../brain/edit-audit.js';
// The API layer's write gate, imported rather than reimplemented: `update_chrono` once shipped without
// the allowlist `save_chrono` enforced, and two copies of a validation rule is how that happens.
import { getConfig } from '../../config/loader.js';
import { storageWarning } from '../../quota/quota.js';
import { findFirstAcrossMembers } from '../../spaces/across-members.js';
import { entityDeleteBlockers } from '../../brain/entity-delete-guard.js';
import { resolveMetaRefs, getSpaceMeta } from '../../spaces/schema-validation.js';
import { type UpdateValidation } from '../../brain/write-validation.js';
import { schemaWarningAnswer, UNDECLARED_KEY_RULE, UNKNOWN_ARGUMENT_RULE, VIOLATION_ROW_RULE } from '../schema-warnings.js';
import { TTL_DAYS_SCHEMA, SUPPRESS_EMBEDDINGS_SCHEMA, SUPERSEDED_SCHEMA, ttlDaysFromArgs, unitScoreSchema, uuidSchema, waitForEmbeddingSchema, DELETION_REACH, FORKS_GO_WITH_THEIR_SUBJECT, FORK_ROWS_ARE_READ_ONLY } from './shared.js';
import { parseRecordSuppression } from '../../brain/suppress-embeddings.js';
import { parseRecordSuperseded } from '../../brain/record-flag.js';
import { connectionSchemas, applyConnections, assertConnections, connectionSubject, saveWithConnections } from '../../brain/write-connections.js';
import { inlineNormalisedFields, inlineNormalisedLines } from '../../brain/normalised-answer.js';
import { MAX_TAGS, MAX_DELETE_FIELDS, MAX_FACT_LENGTH, MAX_FACT_LENGTH_TEXT } from '../../util/request-bounds.js';
import { factTextOverCap } from '../../brain/record-checks.js';
import { NotFoundError, notFoundSentence } from '../../util/errors.js';

export const save_factTool: ToolHandler = {
  name: 'save_fact',
  description: 'Store a fact in the knowledge graph. It is embedded for semantic search, so write it as a SENTENCE that carries its own context — a fact retrieved months later arrives without the conversation it was written in, and "he agreed to the change" is unusable on its own.\n\n'
    + 'WITHOUT `id` IT IS ALWAYS AN INSERT, and nothing deduplicates by content: remembering the same fact twice stores it twice, and both then compete for the same result slots in a recall. Search before writing if a fact may already be there, and use `update_fact` when you mean to revise one.\n\n'
    + 'WITH an `id` that already names a record it CONVERGES instead of duplicating — that is the retry-safety contract, and it is why a repeated call after a timeout is safe. Convergence MERGES, the same way `save_entity` does: tags are unioned and properties shallow-merged over what is stored, so a partial payload does not erase the rest. An id that names nothing is ignored rather than adopted; identity is server-generated.\n\n'
    + 'Embedding is ASYNCHRONOUS. The write returns as soon as the record is stored and a queued job computes the vector. `recall` covers the second half of that gap for you — it always scans the newest records straight from the collection, so a record the vector index has not ingested yet is still found, with no parameter and nothing to wait for. What it cannot cover is a record whose embedding job has NOT RUN yet: the scan compares vectors, so there has to be one. `list_embed_jobs` says whether the queue is behind.\n\n'
    + 'IF THE SPACE VALIDATES, a refusal names WHOSE FAULT it is: `introduced` are violations this write caused and are what refuses it; `preExisting` were already stored, are reported, and do NOT block. Branch on `introduced`.\n\n'
    + VIOLATION_ROW_RULE + '\n\n'
    + UNKNOWN_ARGUMENT_RULE,
  mutating: true,
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
          type: 'object',
          properties: {
            id: uuidSchema('UUID v4 of an EXISTING record to update. It is not a way to choose an id: identity is server-generated, so an id that names nothing is ignored rather than adopted. To carry your own reference, use `name` or `description`.'),
            space: s.requiredSpace,
            fact: { type: 'string', minLength: 1, maxLength: MAX_FACT_LENGTH, description: 'The fact, observation, or fact to store (1–50 000 characters).' },
            /*
             * `F-27`: the one-call write. SPREAD from the shared builder rather than written out, so a
             * fifth kind gets its field here on the day it is declared — and because this tool's schema is
             * `additionalProperties: false`, a field declared on one door and not the other is refused by
             * the dispatcher before the handler runs.
             */
            // `F-27`: the `link*` fields and `edges`, from the one builder REST reads with. The operator's
            // objection to edges on create tools — *"writing edge support into six endpoints"* — is answered
            // by there being one implementation rather than six.
            ...connectionSchemas('fact'),
            tags: {
              type: 'array', maxItems: MAX_TAGS,
              items: { type: 'string' },
              description: 'Categorisation tags. They are part of what gets EMBEDDED, so a tag influences '
                + 'meaning-ranking as well as being a filter — and they are filterable exactly, by `filter` on '
                + '`tags` and by `recall`\'s own `filter`. On the idempotent path (an `id` naming an entry '
                + 'that already exists) they are MERGED over the stored list rather than replacing it.',
            },
            description: { type: 'string', description: 'Optional prose context or rationale for this fact.' },
            type: { type: 'string', description: 'Optional fact type (e.g. "note", "decision"). Selects the per-type schema used to validate `properties` — see the space\'s typeSchemas.fact.' },
            properties: {
              type: 'object',
              description: 'Optional structured key-value metadata (filterable via query). ' + UNDECLARED_KEY_RULE,
              additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
            },
            checkDuplicates: { type: 'boolean', default: true, description: 'Run a semantic near-duplicate check before storing (default true). When a highly similar fact already exists, the response flags it (id + summary + score) so you can update it instead of creating a redundant one. The fact is still stored regardless. Set false to skip the check.' },
            waitForEmbedding: waitForEmbeddingSchema('fact', true),
            checkContradictions: { type: 'boolean', default: false, description: 'Also flag existing facts that CONTRADICT this one — a near-neighbour that sets the same single-valued property to a different value (e.g. status="active" vs status="retired"). Different question from checkDuplicates: "is this redundant?" vs "does this conflict with what we already believe?". Deterministic only (no model call, no added latency). The fact is still stored regardless — if you are correcting an outdated fact, that is expected; consider updating or superseding the record named in the warning.' },
            dupeThreshold: unitScoreSchema('Cosine-similarity threshold for the duplicate check (0-1, default ~0.92). Lower to flag looser matches.'),
            suppressEmbeddings: SUPPRESS_EMBEDDINGS_SCHEMA,
            superseded: SUPERSEDED_SCHEMA,
            ttlDays: TTL_DAYS_SCHEMA,
          },
          required: ['space', 'fact'],
          additionalProperties: false,
        }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { args: a, callSpace } = ctx;
    const fact = String(a['fact'] ?? '');
    if (!fact.trim()) throw new Error('fact must not be empty');
    if (factTextOverCap(fact)) throw new Error(`fact must not exceed ${MAX_FACT_LENGTH_TEXT} characters`);
    const tags = Array.isArray(a['tags']) ? (a['tags'] as string[]) : [];
    const description = typeof a['description'] === 'string' ? a['description'] : undefined;
    const props = (a['properties'] != null && typeof a['properties'] === 'object' && !Array.isArray(a['properties']))
      ? (a['properties'] as Record<string, string | number | boolean>)
      : undefined;
    // `type` selects the per-type schema. Without it, validateFact() looks up
    // `typeSchemas.fact[undefined]`, finds nothing, and returns NO violations — so the
    // strict-mode gate below could never fire and schema validation was a total no-op on
    // MCP, the surface agents actually use. REST has always accepted `type`.
    const memType = typeof a['type'] === 'string' && a['type'].trim() ? a['type'] : undefined;

    // `W-14`..`W-22`: the same table the REST door reads, so the two cannot disagree about a value. The
    // dispatcher has already run this tool's own schema; what reaches here is what the schema does not
    // declare.
    const shapeErr = shapeError('fact', a);
    if (shapeErr) throw new Error(shapeErr);
    const ts = callSpace;

    // Schema validation (single pass — reuse for both strict gate and warn output)
    const remMetaRaw = getConfig().spaces.find(s => s.id === ts)?.meta;
    const remMeta = remMetaRaw ? resolveMetaRefs(remMetaRaw) : undefined;
    // The check runs inside `saveFact` now. This copy validated the INCOMING payload rather than the record
    // the write would produce — the defect fact's classifier was written to close, since a converging write
    // merges into a stored record whose required properties the payload need not restate.
    let remCheck: UpdateValidation | undefined;

    // Entity linkage is by ID. This used to accept names and silently store the fact UNLINKED
    // when a name did not resolve — a dropped edge in a graph store, invisible until a traversal
    // that should have found it came back empty. Now: wrong shape or unknown id, the write is
    // refused and the agent is told which value was bad.
    // The link set comes from the arguments' `linkEntities`, through `applyConnections` below — one path
    // for both doors since the `entityIds` spelling went — and `reconcileLinks` is where existence is
    // asserted, which is what makes the check true of this spelling too. It never had one.
    // Names still go into the embedded text (they are what a search actually matches on), but they
    // are now derived FROM the ids rather than being the input.
    // The entity-name lookup that used to feed the embedding is gone with it (A-3): one fewer round trip
    // per remembered fact, and the names were never part of what the record says.
    // Insert-time duplicate check defaults ON for the interactive remember tool.
    // NOTE: `checkDuplicates` defaults to TRUE on this tool, and a duplicate check needs the vector
    // before the insert — so an MCP remember still embeds inline unless the caller passes
    // `checkDuplicates: false`. The queue's latency win therefore reaches REST today and MCP only on
    // request. Whether that default should flip is a product call, not one to make inside this change.
    const remDupeCheck = a['checkDuplicates'] !== false;
    const remContraCheck = a['checkContradictions'] === true;
    const remDupeThreshold = typeof a['dupeThreshold'] === 'number' ? a['dupeThreshold'] : undefined;
    const remTtlDays = ttlDaysFromArgs(a);
    // The record tier, which no create door stated until 2026-09-02. `parseRecordSuppression` owns the
    // grammar, so a change to it reaches every create door at once rather than one at a time.
    const supCreate = parseRecordSuppression(a);
    if (!supCreate.ok) throw new Error(supCreate.error);
    const susCreate = parseRecordSuperseded(a);
    if (!susCreate.ok) throw new Error(susCreate.error);
    // Refused BEFORE the record is written: the connections' shape, a class this kind cannot hold, under strict
    // linkage an id that names nothing, and every inline edge the space's schema refuses. `applyConnections` runs after
    // the write, so a refusal there would leave the record stored without the connections the same call asked for.
    await assertConnections(ts, 'fact',
      await connectionSubject(ts, 'fact', a, { id: typeof a['id'] === 'string' ? a['id'] : undefined }), a);

    const suppliedId = typeof a['id'] === 'string' ? a['id'] : undefined;
    const { mem, connected } = await saveWithConnections(ts, 'fact', suppliedId, a, async () => {
      const mem = await saveFact(ts, fact, [], tags, description, props, memType,
        {
          checkDuplicates: remDupeCheck, checkContradictions: remContraCheck, dupeThreshold: remDupeThreshold,
          ...(a['waitForEmbedding'] === true ? { waitForEmbedding: true } : {}),
          ...(supCreate.value !== undefined ? { suppressEmbeddings: supCreate.value } : {}),
          ...(susCreate.value !== undefined ? { superseded: susCreate.value } : {}),
          onValidation: c => { remCheck = c; },
        }, ctx.actor, remTtlDays, suppliedId);

      /*
       * The links asked for in the same call, through the writer that already exists.
       *
       * A class NAMED is replaced wholesale; a class omitted is untouched. That is `reconcileLinks`'s own
       * rule, and it is the unlink semantics the report asked us to state — so `linkEntities: []` detaches
       * every entity and says nothing about the facts, and links are never add-only the way tags are.
       */
      // Links REPLACE per class, edges UPSERT. Both semantics live in `applyConnections`.
      return { mem, connected: await applyConnections(ts, mem._id, 'fact', a, mem.author, ctx.actor) };
    });
    const warnings: string[] = [];
    if (mem.similar && mem.similar.length > 0) {
      warnings.push(`⚠️ Possible duplicate — ${mem.similar.length} existing memor${mem.similar.length === 1 ? 'y is' : 'ies are'} highly similar: ${mem.similar.map(s => `"${s.summary}" (ID ${s._id}, ${s.score.toFixed(2)})`).join('; ')}. This fact was still stored; pass checkDuplicates:false to skip this check, or update the existing one instead.`);
    }
    if (mem.contradicts && mem.contradicts.length > 0) {
      // Named field + both values: the agent should be able to see WHAT disagrees, not just that
      // something does — otherwise it cannot decide whether it is correcting or mistaken.
      const detail = mem.contradicts.map(c =>
        `"${c.summary}" (ID ${c.id}: ${c.fields.map(f => `${f.key} ${f.aValue} vs ${f.bValue}`).join(', ')})`).join('; ');
      warnings.push(`⚠️ Contradiction — ${mem.contradicts.length} existing memor${mem.contradicts.length === 1 ? 'y disagrees' : 'ies disagree'} with this one: ${detail}. This fact was still stored. If you are correcting an outdated fact, update or supersede the record above instead of leaving both.`);
    }
    // (An unresolved or ambiguous reference is now a hard error above, not a warning on a write
    // that already happened.)
    // Schema warnings (reuse violations from pre-write check)
    const schemaWarnings = schemaWarningAnswer(remMeta, remCheck as UpdateValidation | undefined, connected.warnings);
    warnings.push(...inlineNormalisedLines(connected.normalised), ...schemaWarnings.lines);
    const storage = await storageWarning('brain');
    const remText = `Stored fact (seq ${mem.seq}, ID ${mem._id}).`
      + (storage ? `\n⚠️ Storage warning: ${storage}` : '')
      + (warnings.length > 0 ? `\n${warnings.join('\n')}` : '');
    return {
      content: [{ type: 'text' as const, text: remText }],
      structuredContent: { ...mem, ...inlineNormalisedFields(connected.normalised), ...schemaWarnings.structured },
    };
  },
};

export const update_factTool: ToolHandler = {
  name: 'update_fact',
  description: 'Update one fact by its ID. ' + FORK_ROWS_ARE_READ_ONLY + 'Every field except `id` is optional; a field you omit is left '
    + 'exactly as it was. Changing content re-embeds the record automatically — you never queue that '
    + 'yourself.\n\n'
    + 'TAGS REPLACE HERE. THEY MERGE ON `update_entity` AND `update_edge`. Read that twice: it is one word of '
    + 'difference between three tools that otherwise take the same arguments. Sending `tags: ["b"]` on a fact '
    + 'tagged `["a"]` leaves it tagged `["b"]` — `"a"` is gone. The same call on an entity would leave it '
    + 'tagged `["a","b"]`. The difference is deliberate and pinned by a test rather than an accident waiting to '
    + 'be unified, so do not expect it to change: send the FULL tag list you want this fact to end up with. '
    + '`linkEntities` replaces the same way.\n\n'
    + '`properties` MERGES, on this tool and on the other two. Keys you do not name are kept, so patching one '
    + 'key is safe. It used to replace, which silently destroyed every other property on the record; removing a '
    + 'key is `deleteFields`\' job, and an absence never means "delete".\n\n'
    + 'VALIDATION IS OF THE RESULT, and it refuses only what your edit BREAKS. The fact as it will be — your '
    + 'fields plus the stored ones — is checked against the space schema. A record that was ALREADY invalid '
    + 'before you touched it is reported and still saved, because refusing your edit would not fix a problem '
    + 'that is already stored, it would only stop you maintaining the record. Violations your change introduces '
    + 'are refused as before, in a `strict` space.\n\n'
    + 'PARAMETERS:\n'
    + '- `id` — the fact\'s `_id`, as `recall` and `filter` report it. Required.\n'
    + '- `fact` — the fact\'s text, replaced when sent. Re-embeds. Must not be empty.\n'
    + '- `tags` — REPLACES the stored list. See above.\n'
    + '- `linkEntities` — REPLACES the stored links. UUID v4 each, and in a space with strict linkage every one '
    + 'must resolve to an entity that exists in the member space this write lands in. Before 3.0 this path '
    + 'checked nothing and wrote any string through as a link. A link to an entity deleted while the write ran is taken back and reported in `warnings` (`link_target_removed`); the fact stays written.\n'
    + '- `description` — replaced when sent.\n'
    + '- `properties` — MERGED key by key. String, number or boolean values only.\n'
    + '- `deleteFields` — dot-notation paths to remove, permanently and with no undo. System fields are '
    + 'refused. This is the ONLY way to unset a property; applied AFTER the merge above.\n'
    + '- `suppressEmbeddings` — see its own description. In short: it removes the vector, so `recall` can '
    + 'no longer RANK this fact by meaning, but `filter`, `list`, `get` and recall\'s `traverse` expansion all '
    + 'still reach it. Excluding a record does not hide it from the graph.\n'
    + '- `ttlDays` — this record\'s own expiry, the MOST specific of three tiers: it beats the type\'s '
    + 'retention window, which beats the space-wide one.\n'
    + '\n'
    + 'RESPONSE: one line with the fact\'s id and its new `seq` — the fact\'s version, which a peer compares to know '
    + 'whether this copy is newer. A fact whose next version would pass the ceiling is refused (`409` `record_version_at_ceiling`, nothing '
    + 'written). An edit that other writes keep moving ahead of, on every one of its tries, is refused (`409` `write_race_lost`, nothing '
    + 'written; send it again). An id that does not exist is an error, not a silent no-op.\n\n'
    + VIOLATION_ROW_RULE + '\n\n'
    + UNKNOWN_ARGUMENT_RULE,
  mutating: true,
  spaceRequired: true,
  inputSchema: (s: ToolSchemas) => ({
          type: 'object',
          properties: {
            space: s.requiredSpace,
            id: {
              type: 'string',
              description: 'The fact\'s `_id`, as `recall`, `filter` and the list endpoints report it. '
                + 'Required. An id that names nothing is an ERROR, not a silent no-op — so a failed update '
                + 'is something you find out about rather than something you assume worked.',
            },
            type: {
              type: 'string',
              description: 'New fact type. An empty string clears it. Omit to leave unchanged — the store '
                + 'distinguishes absent (leave alone) from empty (write empty), and so does this parameter.',
            },
            fact: {
              type: 'string',
              description: 'Replaces the stored fact. Write it as a SENTENCE carrying its own context: it is '
                + 'what gets embedded, and a fact read back months later arrives without the conversation '
                + 'it was written in. A re-embed is queued after EVERY successful update, not only when this '
                + 'field changes, so there is nothing to trigger by hand.',
            },
            tags: {
              type: 'array', maxItems: MAX_TAGS, items: { type: 'string' },
              description: 'REPLACES the stored tag list — send the FULL list you want the fact to end up '
                + 'with, because sending one tag drops the rest. `update_entity` and `update_edge` MERGE tags '
                + 'instead; this tool and `update_chrono` replace, and the split is not guessable from the '
                + 'field name. To clear them, send `deleteFields: ["tags"]`.',
            },
            description: {
              type: 'string',
              description: 'Replaces the stored prose context. Embedded alongside the fact, so it widens what '
                + 'a `recall` can match this fact on. An omitted field is left alone, so there is no value '
                + 'that clears it — use `deleteFields: ["description"]`.',
            },
            properties: {
              type: 'object',
              description: 'Key-value properties to merge into the stored map (e.g. {"source": "manual"}) — keys you do not name are kept. Use deleteFields to remove one. Values must be string, number, or boolean. ' + UNDECLARED_KEY_RULE,
              additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
            },
            suppressEmbeddings: SUPPRESS_EMBEDDINGS_SCHEMA,
            superseded: SUPERSEDED_SCHEMA,
            deleteFields: { type: 'array', maxItems: MAX_DELETE_FIELDS, items: { type: 'string' }, description: 'Dot-notation paths to delete from the fact (e.g. ["properties.oldKey", "description"]). System fields (id, name, type, spaceId, createdAt, updatedAt) cannot be deleted. Deletions are permanent.' },
            ttlDays: TTL_DAYS_SCHEMA,
            // `Q-30`: the same connection fields the CREATE tool takes, from the one builder both read —
            // a field on one verb and not the other is the gap this closes, and two hand-written copies
            // is how they would drift apart again.
            ...connectionSchemas('fact'),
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
    const shapeErr = shapeError('fact', a);
    if (shapeErr) throw new Error(shapeErr);

    // Validate deleteFields
    const dfResult = validateDeleteFields(a['deleteFields']);
    if (!dfResult.ok) throw new Error(dfResult.error);
    const dfPaths: string[] | undefined = Array.isArray(a['deleteFields']) && (a['deleteFields'] as string[]).length > 0 ? a['deleteFields'] as string[] : undefined;

    const updates: { type?: string; fact?: string; tags?: string[]; description?: string; properties?: Record<string, string | number | boolean>; suppressEmbeddings?: boolean; superseded?: boolean } = {};
    const sup = parseRecordSuppression(a);
    if (!sup.ok) throw new Error(sup.error);
    if (sup.value !== undefined) updates.suppressEmbeddings = sup.value;
    const sus = parseRecordSuperseded(a);
    if (!sus.ok) throw new Error(sus.error);
    if (sus.value !== undefined) updates.superseded = sus.value;
    if (typeof a['fact'] === 'string') {
      if (!a['fact'].trim()) throw new Error('fact must not be empty');
      updates.fact = a['fact'] as string;
    }
    /*
     * `type` was declared by REST's PATCH and not by this tool, under `additionalProperties: false` — so the
     * MCP door HARD-REFUSED a parameter the REST door accepted and applied. One capability, two doors, one of
     * them offering less, which is the parity rule's central case.
     *
     * An empty string clears the type, matching REST: the store distinguishes `undefined` (leave alone) from
     * `''` (write empty), and a door that collapsed the two would make the field unclearable.
     */
    if (typeof a['type'] === 'string') {
      updates.type = (a['type'] as string).trim();
    }
    if (Array.isArray(a['tags'])) updates.tags = a['tags'] as string[];
    if (typeof a['description'] === 'string') updates.description = a['description'] as string;
    if (a['properties'] !== null && typeof a['properties'] === 'object' && !Array.isArray(a['properties'])) {
      updates.properties = a['properties'] as Record<string, string | number | boolean>;
    }

    const ttlDays = ttlDaysFromArgs(a);
    // Nothing to change, answered in the one sentence every update door says, over the one set of fields the write takes — a
    // connection field and `superseded` included, which the hand-written list this replaced named none of.
    // Loaded here, not at the top: the judge's module imports this tool to read its schema (no-runtime-import-cycles).
    const { atLeastOneFieldRefusal, carriesAnyAcceptedField } = await import('../../contract/write-accepts.js');
    if (!carriesAnyAcceptedField(a, 'fact.update')) throw new Error(atLeastOneFieldRefusal('fact.update'));

    // Validate the fact AS IT WILL BE, against the meta of the member space it actually lives in.
    // This path had no schema validation at all, so an agent could write through MCP a value the same
    // space refuses at `saveFact` time — and, since #571, one the REST route refuses too.
        /*
     * The schema check moved into the writer, which validates the record it is about to store rather than a
     * rebuilt simulation of it. `assertUpdateAllowed` threw exactly the `SchemaViolationError` the writer now
     * throws, so nothing about this tool's failure shape changes — the block was pure duplication, and the
     * duplicate is the one that drifted.
     */

    // Search member spaces sequentially — consistent with REST endpoint behaviour.
    // Q-50: the before, read ahead of the write, so the audit entry carries the change list its REST twin's does.
    // It is also where the record is LOCATED: which member space holds it, and so whose schema judges this edit.
    const audit = await readEditAudit(callSpace, mid => listFacts(mid, { _id: id }, 1, 0).then(r => r[0] ?? null), id, a, 'fact');
    // Refused BEFORE the update lands, or a bad link id or a refused inline edge leaves every other field already
    // changed — once the record is found (a missing one is the not-found below, as REST's `404`), by the schema of the
    // member that holds it.
    if (audit.prior) {
      await assertConnections(audit.home!, 'fact', await connectionSubject(audit.home!, 'fact', a, { stored: audit.prior as { _id: string; type?: string } }), a);
    }
    let updCheck: UpdateValidation | undefined;
    const { updated, connected } = await saveWithConnections(audit.home ?? callSpace, 'fact', id, a, async () => {
      const updated = await findFirstAcrossMembers([callSpace], mid => updateFact(mid, id, updates, dfPaths, ctx.actor, ttlDays, undefined, c => { updCheck = c; }));
      if (updated) { const s = audit.snapshots(updated); ctx.recordChanges?.(s.before, s.after); }
      if (!updated) throw new NotFoundError(notFoundSentence('Fact', id));
      // `Q-30`: connections on the UPDATE too. Links REPLACE per class and edges UPSERT; both semantics
      // live in `applyConnections`, after the record write, exactly as the create tool does it.
      // `updated.spaceId` rather than `callSpace`: the space the record was written in, read from the record.
      return { updated, connected: await applyConnections(updated.spaceId, updated._id, 'fact', a, updated.author, ctx.actor) };
    });
    const schemaWarnings = schemaWarningAnswer(getSpaceMeta(updated.spaceId), updCheck, connected.warnings);
    return {
      content: [{ type: 'text' as const, text: [`Fact updated (ID ${updated._id}, seq ${updated.seq}).`,
        ...inlineNormalisedLines(connected.normalised), ...schemaWarnings.lines].join('\n') }],
      structuredContent: { ...updated, ...inlineNormalisedFields(connected.normalised), ...schemaWarnings.structured },
    };
  },
};

export const delete_factTool: ToolHandler = {
  name: 'delete_fact',
  description: 'Delete one fact by its ID. IRREVERSIBLE — there is no undelete and no trash.\n\n'
    + 'IF YOU WANT IT OUT OF SEARCH RATHER THAN GONE, this is the wrong tool. Set '
    + '`suppressEmbeddings` with `update_fact` instead: the record stays readable, listable and '
    + 'traversable, and only stops being ranked by meaning. Deleting is for records that should not exist.\n\n'
    + 'IT IS REFUSED IF SOMETHING STILL POINTS AT IT, in a space with strict linkage on. A chrono entry '
    + 'or a file LINKED to this fact blocks the delete and the error names what is referring to it. Clear '
    + 'those links first — `linkFacts: []` on the referring record, or `delete_link`.\n\n'
    + 'THIS CHANGED IN 4.0 AND A RUNNING SCRIPT CAN HIT IT. Until then the same delete always succeeded, '
    + 'because those two link fields had no reader anywhere in the server — the reference was stored and '
    + 'replicated and nothing could see it, so the referring record was quietly left pointing at a fact '
    + 'that no longer existed. With strict linkage OFF the delete still always succeeds.\n\n'
    + 'THE EDGES THAT NAME IT GO WITH IT, at whichever end they name it, each with its own tombstone. Only those this instance wrote: '
    + 'an edge another instance wrote stays. With strict linkage on, an edge that names it refuses the delete instead, as a link does.\n\n'
    + 'A TOMBSTONE IS WRITTEN, so the deletion propagates to peer instances on the next sync: ' + DELETION_REACH + ' The '
    + 'record is not quietly resurrected from a peer that still has it. That is also why this cannot be undone by '
    + 'writing the record back with the same id — the tombstone outranks it.\n\n'
    + FORKS_GO_WITH_THEIR_SUBJECT + '\n\n'
    + 'PARAMETERS:\n'
    + '- `id` — the fact\'s `_id`. Required. An id that does not exist is an ERROR, not a silent success, '
    + 'so a successful reply means a record really was deleted.\n'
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
              description: 'The fact\'s `_id`, as `recall` and `filter` report it. An id that does not exist '
                + 'is an ERROR, not a silent success, so a successful reply means a record really was '
                + 'deleted. A tombstone is written under this id, which is why re-creating the record with '
                + 'it does not undo the delete.',
            },
          },
          required: ['space', 'id'],
          additionalProperties: false,
        }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { args: a, callSpace } = ctx;
    const id = String(a['id'] ?? '').trim();
    if (!id) throw new Error('id must not be empty');

    /*
     * `M-2`: what points at this record can be SEEN now, so under strict linkage it can also block.
     *
     * The SAME guard the REST door uses, which is the point: this tool and that route each used to word
     * their own refusal for entities and said different things. The sentence and the rows come from
     * `entityDeleteBlockers`; a door decides only how to report them.
     */
    const block = await findFirstAcrossMembers([callSpace], mid => entityDeleteBlockers(mid, id, 'fact'));
    if (block) throw new Error(block.message);
    const deleted = await findFirstAcrossMembers([callSpace], mid => deleteFact(mid, id, ctx.actor));
    if (!deleted) throw new NotFoundError(notFoundSentence('Fact', id));
    return {
      content: [{ type: 'text' as const, text: `Fact deleted (ID ${id}).` }],
      structuredContent: { _id: id, deleted: true },
    };
  },
};
