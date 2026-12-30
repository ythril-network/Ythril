/**
 * MCP `save_bulk` tool — batch upsert across knowledge types in one call.
 *
 * A cross-type writer (facts + entities + edges + chrono), so it lives in its own file rather
 * than with fact CRUD. The actual batch logic is the shared `bulkWrite()` in `brain/bulk.ts`
 * (one source of truth with the REST `POST /bulk` route); this tool only coerces input, fires the
 * single `bulk.write` summary webhook, and shapes the response.
 */

import type { ToolHandler, ToolContext, ToolResult, ToolSchemas } from './types.js';
import { TTL_DAYS_SCHEMA, SUPERSEDED_SCHEMA, SUPPRESS_EMBEDDINGS_SCHEMA, recurrenceSchema, CHRONO_DATE_FORMS, uuidSchema, FORK_ROWS_ARE_READ_ONLY } from './shared.js';
import { bulkWrite, bulkWriteTotal, bulkBodyRefusal, bulkStorageRefusal, BULK_BODY_KEYS, BULK_MAX_PER_TYPE } from '../../brain/bulk.js';
import { writeDoorOfTransport } from '../../contract/judged-write-operations.js';
import { emitWebhookEvent } from '../../webhooks/dispatcher.js';
import { edgeEndpointKindSchema } from '../../brain/entity-refs.js';
import { EDGE_PERIOD_SCHEMAS } from '../../brain/edge-validity.js';
import { CHRONO_STATUSES } from '../../config/types.js';
import { refDeclareSchema } from '../../brain/batch-refs.js';
import { connectionSchemas } from '../../brain/write-connections.js';
import { UNDECLARED_KEY_RULE } from '../schema-warnings.js';
import { MAX_TAGS, MAX_FACT_LENGTH } from '../../util/request-bounds.js';

/** What this door accepts at the top level: the arrays, plus the space it is addressed to. */
const MCP_BULK_KEYS: ReadonlySet<string> = new Set([...BULK_BODY_KEYS, 'space']);

export const save_bulkTool: ToolHandler = {
  name: 'save_bulk',
  description: 'Write facts, entities, edges and chrono entries in one call. ' + FORK_ROWS_ARE_READ_ONLY + 'A batch naming one by id is refused whole. Every array is optional; send '
    + 'any combination.\n\n'
    + 'A SUCCESSFUL CALL MAY HAVE WRITTEN NOTHING. This is partial-success by design: a bad item is reported '
    + 'in `errors` and the rest of the batch proceeds, so there is no failure status to check. ALWAYS read '
    + '`inserted`, `updated` and `errors` from the response — `inserted` counts NEW records per collection, '
    + '`updated` the existing ones a write converged on (an item carrying the `id` of a stored record, or an edge '
    + 'already stored), and `errors` '
    + 'names each rejection by `type` and by its INDEX in the array you sent. Treating a returned result as '
    + 'proof of success is the mistake this tool most invites.\n\n'
    + `AT MOST ${BULK_MAX_PER_TYPE} PER COLLECTION, AND A LONGER ARRAY REFUSES THE WHOLE BATCH — nothing is written, `
    + 'and the refusal names the array and its size. Until Q-109 the items past the cap were silently dropped behind '
    + 'a clean answer. The cap is per collection, so 500 facts AND 500 entities in one call is fine. Split larger '
    + 'imports yourself.\n\n'
    + 'REFERENCES ARE CHECKED FOR SHAPE AND FOR EXISTENCE, exactly as the single-record tools check them. A '
    + 'reference resolving to nothing is refused here too. A resolved `$ref` exists by construction, so the '
    + 'correlation key never pays for it — what it catches is a literal id you invent, which is a well-formed '
    + 'UUID pointing at nothing. Existence used to be checked only on a CONVERTED SPACE, while an unconverted '
    + 'one kept the looser import trade; 5.0 leaves one shape, so there is no second behaviour left. Verify '
    + 'with `graph_traverse` after a large import if linkage matters.\n\n'
    + 'ORDER IS facts → entities → chrono → edges, EDGES LAST so that a `$ref` can name a record of any '
    + 'kind. It also matters for records this call UPDATES: an entity '
    + 'addressed by an id that already exists is written before an edge in the same batch reads it. Facts go '
    + 'first of all, so a fact\'s `linkEntities` cannot name an entity from this same call under any ordering.\n\n'
    + 'A RECORD THIS CALL CREATES IS REFERENCED BY A CORRELATION KEY. Put `"$ref": "post-1"` on an item and later items name it as `"$ref:post-1"` — in an edge\'s `from`/`to` only: a link field (`linkEntities` and the others) takes stored ids, and a `$ref:` key there is refused. The key is scoped to this call, is never stored, and is NOT the id: identities are still minted here — and the `refs` in the response answers with them, `{ "post-1": { id, kind } }`, one row per key whose item was written, so you never read the space back to learn an id this call created. Every record array is written before any edge, so an edge can reference any record in the payload; within one array a reference cannot point FORWARDS. A key used twice is refused rather than resolved, and a stated kind that disagrees with the array the key was declared in is refused too — the array decides. A LITERAL id you invent is still not the id the record gets, and still points at nothing.\n\n'
    + 'AN ITEM CARRIES ITS OWN RELATIONSHIPS, exactly as the single-record tools do: the `link*` fields its '
    + 'kind can hold, and `edges` for labelled ones. So a record and everything it attaches to is one item '
    + 'rather than a second pass. An item\'s `edges` name records that ALREADY EXIST — a `$ref` there is '
    + 'refused, because an item is applied when it is written and a reference forwards could not resolve. '
    + 'For a relationship to a record this same call creates, use the top-level `edges` array, which runs '
    + 'after every record array. An item\'s inline edge that is refused (the space schema, or on a strict-linkage '
    + 'space a far end that does not exist, of whichever kind) refuses the ITEM, before its record is written: '
    + 'its `errors` row names the entry (`edges[1]`) and nothing of the item is stored. The one failure that '
    + 'leaves the record stored is one AFTER it was written, and that row carries `errors[i].written` — '
    + '`{ kind, id, edges }`, the record and the edges that landed: do not send that item again as a create, '
    + 'send its missing edges as an update to that id.\n\n'
    + 'PARAMETERS: each collection takes the same fields as its single-record tool — `facts` as `saveFact`, '
    + '`entities` as `save_entity`, `edges` as `save_edge`, `chrono` as `save_chrono` — including '
    + '`ttlDays` per item.\n'
    + '\n'
    + 'A KEY AN ITEM\'S COLLECTION DOES NOT TAKE is answered by how this instance is set for the space, item by item: by '
    + 'default the item is written and its `errors` row names the key; a space set to refuse rejects that item alone and '
    + 'the rest of the batch proceeds. The call\'s own top level takes only the collections and `space`, and '
    + 'anything else refuses the whole batch in every mode. A retired name is refused everywhere.\n\n'
    + 'A RETRY CONVERGES: a fact, entity or chrono item carrying the `id` of an existing record converges onto '
    + 'it (tags union, properties merge) instead of duplicating, so resending a batch after a timeout is safe '
    + 'for every item that carried its id. An item depending on another item of this call that was not '
    + 'written fails saying why; an item whose record another request changed mid-call is retried once, then '
    + 'fails asking you to resend it. An edge follows what its records FINALLY did: it is stored only if every '
    + 'record of this call it hangs off was written, at the id it was written under, and otherwise fails with '
    + 'that record\'s reason. A record that lost such a race costs the call one more round trip.\n\n'
    + 'RESPONSE: `inserted` and `updated` (counts per collection), `connections` (the links and edges the '
    + 'ITEMS\' own fields attached, which is a different question from `inserted.edges` — that one counts the '
    + 'top-level `edges` array), `errors` (one entry per rejected item, with its collection and index, and `written` on a row whose record was stored; '
    + 'a schema refusal\'s row carries `violation` and a warn space\'s row `warning`, whose violation rows each carry `code` and `params` beside the reason), and '
    + '`refs` (the id each `$ref` key was given, for items that were written).',
  mutating: true,
  spaceRequired: true,
  // Partial-success contract: invalid items are reported per-item in `errors`, not rejected up front.
  // The rich item schemas below are for tools/list discovery; per-item validation is done in the handler.
  skipSchemaValidation: true,
  inputSchema: (s: ToolSchemas) => ({
          type: 'object',
          properties: {
            space: s.requiredSpace,
            facts: {
              type: 'array',
              maxItems: BULK_MAX_PER_TYPE,
              description: `Fact entries to insert (at most ${BULK_MAX_PER_TYPE}; a longer array refuses the whole batch, before anything is written). ` + 'Same fields as the `saveFact` tool.',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  '$ref': refDeclareSchema('fact'),
                  fact:        { type: 'string', minLength: 1, maxLength: MAX_FACT_LENGTH, description: 'The fact or fact to store (1–50 000 characters).' },
                  tags:        {
                    type: 'array', maxItems: MAX_TAGS, items: { type: 'string' },
                    description: 'Categorisation tags — unioned with the stored ones when `id` names an existing '
                      + 'fact. They are embedded along with the fact, so a tag affects ranking as well as being '
                      + 'an exact filter.',
                  },
                  id:          uuidSchema('UUID v4 of an EXISTING fact: the item converges onto it instead of inserting, which is what makes a resent batch safe. An id that names nothing is ignored rather than adopted — identity is server-generated.'),
                  /*
                   * `Q-44`: the SAME connection fields the single-record tools declare, from the one builder.
                   *
                   * The hand-written `linkEntities` that stood here said it was *"NEVER checked for existence
                   * on this door"* while the tool description three screens up said references are checked
                   * for shape AND existence. Both were read while constructing arguments; one of them was
                   * pre-`F-27`. Building the properties from `connectionSchemas` is what stops a sentence
                   * about this door's behaviour existing in a second place.
                   */
                  ...connectionSchemas('fact'),
                  description: {
                    type: 'string',
                    description: 'Optional prose context or rationale. Embedded with the fact, so it widens '
                      + 'what a `recall` can match this fact on.',
                  },
                  type:        { type: 'string', description: 'Optional fact type — selects the per-type schema used to validate `properties`.' },
                  properties:  {
                    type: 'object',
                    description: 'Key-value metadata. String, number or boolean values only — a nested '
                      + 'object or array is not accepted. Validated against the per-type schema when `type` '
                      + 'is set, and a failure REJECTS this item alone rather than the batch. ' + UNDECLARED_KEY_RULE,
                    additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
                  },
                  ttlDays:     TTL_DAYS_SCHEMA,
                  superseded:  SUPERSEDED_SCHEMA,
                  suppressEmbeddings: SUPPRESS_EMBEDDINGS_SCHEMA,
                },
                required: ['fact'],
              },
            },
            entities: {
              type: 'array',
              maxItems: BULK_MAX_PER_TYPE,
              description: `Entity entries to upsert (at most ${BULK_MAX_PER_TYPE}; a longer array refuses the whole batch, before anything is written). ` + 'Same fields as the `save_entity` tool.',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id:          uuidSchema('UUID v4 of an EXISTING entity to update. It is not a way to choose an id: identity is server-generated, so an id that names nothing is ignored rather than adopted. To carry your own reference, use `name` or `description`.'),
                  '$ref': refDeclareSchema('entity'),
                  name:        { type: 'string', description: 'Entity name. Nothing deduplicates by name — an item with no `id` always INSERTS, even when a record of the same name already exists.' },
                  type:        { type: 'string', description: 'Entity type (person, place, concept, …). Validated against the space schema when the space validates.' },
                  tags:        {
                    type: 'array', maxItems: MAX_TAGS, items: { type: 'string' },
                    description: 'Categorisation tags. MERGED over the stored tags when `id` names an '
                      + 'existing entity, exactly as `save_entity` merges — so no value here removes a tag.',
                  },
                  // `Q-44`: an entity holds no link classes — it is only ever the far end of one — so this is
                  // `edges` alone, and it is the class table that decides that rather than this file.
                  ...connectionSchemas('entity'),
                  description: { type: 'string', description: 'Optional prose description or summary of this entity. Replaced when sent.' },
                  properties:  {
                    type: 'object',
                    description: 'Key-value metadata (string, number or boolean values only). MERGED key by '
                      + 'key when `id` names an existing entity, and validated in its MERGED form — which is '
                      + 'why a partial item can be accepted where the fragment alone would fail a '
                      + 'required-property rule. ' + UNDECLARED_KEY_RULE,
                    additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
                  },
                  ttlDays:     TTL_DAYS_SCHEMA,
                  superseded:  SUPERSEDED_SCHEMA,
                  suppressEmbeddings: SUPPRESS_EMBEDDINGS_SCHEMA,
                },
                required: ['name', 'type'],
              },
            },
            edges: {
              type: 'array',
              maxItems: BULK_MAX_PER_TYPE,
              description: `Edge entries to upsert (at most ${BULK_MAX_PER_TYPE}; a longer array refuses the whole batch, before anything is written). ` + 'Same fields as the `save_edge` tool.',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  '$ref': refDeclareSchema('edge'),
                  from:        {
                    type: 'string',
                    description: 'The record the relationship starts at — a UUID v4 unless `fromKind` says '
                      + 'otherwise, and a space-relative PATH when `fromKind` is `file`. Part of the identity '
                      + '(from + to + label, the kind of each end and the start of its period when set), so the same edge twice UPDATES rather '
                      + 'than duplicating. Under strict linkage it is checked for shape AND existence, as on '
                      + '`save_edge`; a `$ref:key` resolves to a record this call writes, and the edge stores the '
                      + 'kind of the record the key names.',
                  },
                  to:          {
                    type: 'string',
                    description: 'The record the relationship points at — a UUID v4 unless `toKind` says '
                      + 'otherwise, and a space-relative PATH when `toKind` is `file`. Direction matters: '
                      + 'reversing `from` and `to` is a different edge, not the same one.',
                  },
                  fromKind:    edgeEndpointKindSchema('from'),
                  toKind:      edgeEndpointKindSchema('to'),
                  label:       {
                    type: 'string',
                    description: 'What the relationship IS, e.g. "works_at" or "knows". Required, part of '
                      + 'the identity alongside `from` and `to`, and embedded — so it is what a `recall` '
                      + 'ranks this edge on.',
                  },
                  type:        { type: 'string', description: 'Optional edge type (e.g. "causal", "attribution"). Free text: nothing validates it against a list. What a space\'s schema declares and validates for an edge is its `label`.' },
                  weight:      {
                    type: 'number',
                    description: 'Optional edge weight. `save_edge` BOUNDS this to 0–1 and this door does '
                      + 'NOT — the per-item schemas here are for discovery only (`skipSchemaValidation`), so '
                      + 'a weight outside 0–1 is stored as sent rather than refused. Send 0–1 to match what '
                      + 'the single-record tool would have accepted. A non-number is dropped silently and '
                      + 'does not appear in `errors`.',
                  },
                  ...EDGE_PERIOD_SCHEMAS,
                  description: { type: 'string', description: 'Optional prose description of why this relationship exists. Replaced when sent.' },
                  tags:        {
                    type: 'array', maxItems: MAX_TAGS, items: { type: 'string' },
                    description: 'Categorisation tags. MERGED over the stored tags when the triplet already '
                      + 'exists, exactly as `save_edge` merges — so no value here removes a tag.',
                  },
                  properties:  {
                    type: 'object',
                    description: 'Key-value metadata (string, number or boolean values only). MERGED key by '
                      + 'key over an existing edge and validated in its merged form. ' + UNDECLARED_KEY_RULE,
                    additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
                  },
                  ttlDays:     TTL_DAYS_SCHEMA,
                  superseded:  SUPERSEDED_SCHEMA,
                  suppressEmbeddings: SUPPRESS_EMBEDDINGS_SCHEMA,
                },
                required: ['from', 'to', 'label'],
              },
            },
            chrono: {
              type: 'array',
              maxItems: BULK_MAX_PER_TYPE,
              description: `Chrono entries to insert (at most ${BULK_MAX_PER_TYPE}; a longer array refuses the whole batch, before anything is written). ` + 'Same fields as the `save_chrono` tool.',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  '$ref': refDeclareSchema('chrono'),
                  title:       { type: 'string', description: 'Entry title. Required — an item without one is rejected by index in `errors`.' },
                  type:        { type: 'string', description: 'Entry type (e.g. event, deadline, plan, prediction, milestone, or a custom type defined in the space schema). Checked against the space\'s allowlist, and a type outside it rejects THIS item by index.' },
                  startsAt:    {
                    type: 'string',
                    description: 'The day or time the entry is ABOUT, not when it was recorded. Required. '
                      + 'With no `endsAt` it is also the due moment, so a past value on an `upcoming` entry '
                      + 'makes it read back as `overdue` at once. ' + CHRONO_DATE_FORMS + ' Here it rejects THIS item, by index in `errors`.',
                  },
                  endsAt:      {
                    type: 'string',
                    description: 'Optional end, in the forms of `startsAt`. When present it REPLACES `startsAt` as the due '
                      + 'moment. Nothing validates the order — an `endsAt` before `startsAt` is stored as '
                      + 'sent and the entry then reads as `overdue` immediately.',
                  },
                  status:      {
                    type: 'string', enum: [...CHRONO_STATUSES],
                    description: 'Stored status (default `upcoming`). A value outside this list is DISCARDED '
                      + 'SILENTLY — the entry is still written, with the default, and nothing appears in '
                      + '`errors`. `save_chrono` refuses the same value, because the per-item schemas here '
                      + 'are for discovery only (`skipSchemaValidation`). You do not need `overdue`: it is '
                      + 'derived on read from the due moment, so leaving an entry `upcoming` is what makes it '
                      + 'overdue, and a stored one never reverts when the dates move.',
                  },
                  confidence:  { type: 'number', description: 'Confidence 0 to 1, for entries that are predictions. A non-number is dropped silently and does not appear in `errors`; unlike `save_chrono`, the 0–1 bound is not enforced on this door.' },
                  description: { type: 'string', description: 'Optional longer description of the entry.' },
                  tags:        { type: 'array', maxItems: MAX_TAGS, items: { type: 'string' }, description: 'Categorisation tags — unioned with the stored ones when `id` names an existing entry.' },
                  id:          uuidSchema('UUID v4 of an EXISTING chrono entry: the item converges onto it instead of inserting, which is what makes a resent batch safe. An id that names nothing is ignored rather than adopted — identity is server-generated.'),
                  // `Q-44`: the same two link classes a chrono entry has always held, plus `edges`, from the
                  // one builder — see the note on the `facts` item above for what the hand-written pair said.
                  ...connectionSchemas('chrono'),
                  // The writer reads and stores `recurrence` on a chrono item (as `save_chrono` takes it), so the item schema declares it:
                  // undeclared, an item carrying it would be answered as an unknown field, and under refuse refused, for a field that works.
                  recurrence:  recurrenceSchema('Optional recurrence rule,'),
                  properties:  {
                    type: 'object',
                    description: 'Key-value metadata (string, number or boolean values only), validated '
                      + 'against the space\'s schema for this chrono type. ' + UNDECLARED_KEY_RULE,
                    additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
                  },
                  ttlDays:     TTL_DAYS_SCHEMA,
                  superseded:  SUPERSEDED_SCHEMA,
                  suppressEmbeddings: SUPPRESS_EMBEDDINGS_SCHEMA,
                },
                required: ['title', 'type', 'startsAt'],
              },
            },
          },
          required: ['space'],
          additionalProperties: false,
        }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { args: a, callSpace } = ctx;
    // Refused before anything else, exactly as the REST door refuses it (`Q-195`): this tool skips schema
    // validation so it can report per-item errors, which left a retired or unknown key accepted and ignored.
    const refusal = bulkBodyRefusal(a, MCP_BULK_KEYS);
    if (refusal) throw new Error(refusal.error);
    // The brain's hard storage limit, as the fact tools refuse it (the REST door asks the same function).
    const storageRefused = await bulkStorageRefusal();
    if (storageRefused) throw new Error(storageRefused.error);
    const ts = callSpace;

    const result = await bulkWrite(ts, {
      facts: a['facts'], entities: a['entities'], edges: a['edges'], chrono: a['chrono'],
      // `F-25`: who wrote it, for the conversion pre-flight.
      // The door only labels the unknown-field count of the batch: the items are judged by the writer, not by the dispatcher.
    }, {}, writeDoorOfTransport(ctx.transport));
    if (bulkWriteTotal(result) > 0) {
      // Bulk suppresses per-item webhooks; emit ONE summary a workflow can inspect.
      emitWebhookEvent({ event: 'bulk.write', spaceId: ts, entry: { inserted: result.inserted, updated: result.updated, connections: result.connections, errorCount: result.errors.length }, ...(ctx.actor ?? {}) });
    }
    // `connections` is in the line and not only in `structuredContent`, deliberately: an agent that reads
    // the text and not the structured half would otherwise see `inserted` unchanged by fifty attachments
    // and conclude the `link*` fields it sent were ignored.
    const summary = `bulk_write complete — inserted: ${JSON.stringify(result.inserted)}, updated: ${JSON.stringify(result.updated)}, connections: ${JSON.stringify(result.connections)}, errors: ${result.errors.length}`;
    return {
      content: [{ type: 'text' as const, text: summary + (result.errors.length > 0 ? '\n' + JSON.stringify(result.errors) : '') }],
      structuredContent: { ...result },
      isError: false,
    };
  },
};
