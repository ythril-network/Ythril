/**
 * What relationships a write asks for — the `link*` fields and the `edges` field, and applying them.
 *
 * Named for the QUESTION rather than for either field, because a door does not care which of the two a
 * caller used: it asks *"what connections does this body want"* and gets one answer. That is also what keeps
 * every door to two lines — one refusal, one apply — rather than six copies of the same pair growing apart.
 *
 * ## The `link*` fields — one call to create a record and the links it needs.
 *
 * ## What this is for (`F-27`)
 *
 * A fleet operator, 2026-09-06: they intend to convert to link records and this is what stops them. Every
 * write door takes a reference at create time today, and after conversion those fields are refused — so
 * attaching a record to three things becomes four calls, and `save_bulk`'s reason for existing is undone.
 *
 * **They are not asking to keep the arrays.** Their words: *"if links become the only truth and the arrays
 * are deleted, that is cleaner than carrying two things that must be kept in step forever."* What has to
 * survive is the single call. Read that way the field is plain INPUT — sugar for *"and then make these
 * links"* — so there is no second representation left to diverge from the first.
 *
 * ## A VERB, not a noun, and one field per kind
 *
 * `entityIds` reads as *store this value*, which is what it did for all of 3.x. After conversion the same
 * name would mean *go and create these links*: a field named like a property and behaving like an
 * instruction reads correctly and is understood wrongly. An old caller gets a refusal naming the new field,
 * and the rename is what explains the change — the same argument this project made for
 * `OLLAMA_URL` → `VISION_BASE_URL`, quoted back at us.
 *
 * One field per kind rather than a generic `links: [{to, toKind}]`, for the reason `save_link` already
 * gives for requiring `toKind` explicitly: the same UUID can name records in two collections, and a wrong
 * guess produces a link that reads as correct and points at nothing. Putting the kind in the field NAME
 * retires that hazard instead of restating it.
 *
 * ## The unlink semantics are `reconcileLinks`, not a new rule
 *
 * The operator asked us to state whether an update replaces or adds, having been caught before by tags that
 * union-merge and can never be removed. The answer already exists in the writer and is worth naming: a
 * class the caller NAMES is replaced wholesale, a class they omit is untouched. So `linkEntities: []`
 * detaches every entity and leaves the fact links alone, and there is no add-only trap to fall into.
 *
 * This module does not implement that. It maps input to the shape `reconcileLinks` already takes — see the
 * y-flows convention `convention-reuse-or-build-for-reuse` on reusing a module rather than writing the rule a second time.
 */
import { REF_KINDS, LINK_INPUT_FIELDS } from '../config/types-knowledge.js';
import type { RefKind } from '../config/types-knowledge.js';
import type { DesiredLinks } from './links.js';
import { v4 as uuidv4 } from 'uuid';
import {
  invalidRefsMessage, edgeEndpointKindSchema, edgeEndpointKind, isWellFormedRef, collectionForRefKind, ReferenceRefusal,
} from './entity-refs.js';
import { readStoredById } from '../db/read-by-id.js';
import { spaceCollection } from '../db/space-collection.js';
import { isStrictLinkage } from '../spaces/space-lookup.js';
import { resultingEntityType, EdgeSchemaViolation, type UpdateValidation } from './write-validation.js';
import type { SchemaViolation } from '../spaces/schema-validation.js';
import { ReadSet, mergeWants } from './write-plan/read-set.js';
import { edgeWant, edgeRefusal, meantEdgesFor, type EdgeSubject } from './write-plan/plan-edge.js';
import type { InlineNormalised } from './normalised-answer.js';
import { readMetaForWrite } from '../spaces/schema-stamp.js';
import { primitivePropertyError } from './property-values.js';
import { reconcileLinks, assertDesiredLinks } from './links.js';
import { linksStartingFrom, linkClassesFrom } from './link-adjacency.js';
import { upsertEdge } from './edges.js';
import { linkTargetRemovedWarnings } from './gone-entity-references.js';
import { ConnectionsNotWritten, writtenRecord } from './connections-not-written.js';
import { retiredWriteFieldError } from './retired-write-fields.js';
import { parseRecordFlag, RECORD_SUPPRESS_FIELD } from './record-flag.js';
import { SUPPRESS_EMBEDDINGS_SCHEMA } from './suppress-embeddings.js';
import { EDGE_PERIOD_SCHEMAS, periodBodyError, periodOf } from './edge-validity.js';
import type { AuthorRef } from '../config/types.js';
import type { WebhookActor } from '../webhooks/webhook-actor.js';
import type { EdgeInput as EdgeWriteInput } from './write-plan/plan-edge.js';
import { MAX_TAGS, MAX_LINKS_PER_KIND, MAX_INLINE_EDGES, countError, tagsError } from '../util/request-bounds.js';
import { beginPhase } from '../http/phase-timer.js';
import { bodiesGrowth } from '../quota/record-growth.js';
import { withRoom } from '../quota/space-room.js';

/**
 * The write field for each kind — declared beside the kind vocabulary and re-exported here.
 *
 * `entity` → `linkEntities`, `fact` → `linkFacts`, `chrono` → `linkChronos`, `file` → `linkFiles`. It sits
 * in `config/types-knowledge.ts` because `brain/links.ts` names these fields in its refusals and cannot
 * import this module — it is the writer this one calls. One map, both ends.
 */
export { LINK_INPUT_FIELDS } from '../config/types-knowledge.js';

/** Every `link*` field name, for a door that needs to spot one in a body. */
export const LINK_INPUT_NAMES: readonly string[] = Object.freeze(Object.values(LINK_INPUT_FIELDS));

/**
 * The record kinds a write of THIS kind can attach — one per link class the kind holds (`LINK_CLASSES`): a fact names entities, a
 * chrono entry entities and facts, a file all three, and an entity or an edge names none (an entity is only ever the far end).
 *
 * The one answer to *"which `link*` fields does this write READ"*, so every connection helper below is bounded by it. Walking every
 * field of the body instead — what these helpers did — read a link key the kind cannot hold: under `warn`, a `linkFiles` sent to an
 * entity or to `update_file_meta` (whose record kind holds no such class) was audited as a link change, counted as "something to
 * update" and refused by the class check, while the answer's own row said the field was ignored.
 */
function linkTargetsHeldBy(kind: ConnectionKind): readonly RefKind[] {
  return linkClassesFrom(kind).map(c => c.toKind);
}

/**
 * The record kind a connection helper is asked on behalf of: the four reference kinds and `edge`. **It is a REQUIRED argument of every
 * helper that reads a body's `link*` fields**, so a caller cannot leave it out and read every class (`a-route-reads-what-its-tool-declares`
 * refuses a call that passes none).
 */
export type ConnectionKind = RefKind | 'edge';

/**
 * The `link*` fields of `body` that a record of `kind` can hold AND the body carries — in the order the kind holds them, each as its
 * target kind, its field name and the value as sent (`null` included: it is the caller writing "none").
 *
 * The one walk both readers below make (`desiredLinksFrom` reads the values, `linkInputError` judges them), so what counts as "the body
 * names this field" is decided once: the field is an OWN key of the body (`Object.hasOwn`, never a value inherited from a prototype), the
 * kind can hold it (`linkTargetsHeldBy`, so a `linkFiles` sent to an entity is not read), and a body that is not an object names nothing.
 */
function linkFieldsPresent(body: unknown, kind: ConnectionKind): { toKind: RefKind; field: string; value: unknown }[] {
  if (!body || typeof body !== 'object') return [];
  const bag = body as Record<string, unknown>;
  const present: { toKind: RefKind; field: string; value: unknown }[] = [];
  for (const toKind of linkTargetsHeldBy(kind)) {
    const field = LINK_INPUT_FIELDS[toKind];
    if (Object.hasOwn(bag, field)) present.push({ toKind, field, value: bag[field] });
  }
  return present;
}

/**
 * Read the `link*` fields a record of `kind` can hold out of a request body.
 *
 * Returns `null` when the body names none of them — which a caller must treat as "this write has nothing to
 * say about links", NOT as "remove them all". An empty object would be the same value as
 * `{ entity: [] }` to `reconcileLinks`, and those two mean opposite things.
 */
export function desiredLinksFrom(body: unknown, kind: ConnectionKind): DesiredLinks | null {
  const desired: Record<string, readonly string[]> = {};
  for (const { toKind, value } of linkFieldsPresent(body, kind)) desired[toKind] = (value as string[] | null) ?? [];
  return Object.keys(desired).length > 0 ? desired as DesiredLinks : null;
}

/**
 * The `link*` fields a body names, keyed as the WRITERS take them rather than by kind.
 *
 * `saveFact`, `updateChrono` and `updateFileMeta` take `linkEntities` / `linkFacts` / `linkChronos`
 * directly, so a door spreads this into the options object it was building anyway. A field the body does
 * not name is ABSENT from the result rather than empty, because those two mean opposite things to
 * `reconcileLinks` — omitted leaves the class alone, `[]` detaches it.
 */
export function linkFieldsFrom(body: unknown, kind: ConnectionKind): Record<string, string[]> {
  const desired = desiredLinksFrom(body, kind);
  if (!desired) return {};
  const out: Record<string, string[]> = {};
  for (const kind of Object.keys(desired) as RefKind[]) {
    out[LINK_INPUT_FIELDS[kind]] = [...(desired[kind] ?? [])];
  }
  return out;
}

/**
 * Why this body's `link*` fields cannot be honoured, or `null`.
 *
 * ## Two questions, and only one of them is unconditional
 *
 * **The SHAPE always**: the field is an array (or `null`, which is the caller writing "none"), and every
 * entry a non-empty string. Reading `"abc"` as one id is how a write silently links to nothing.
 *
 * **The WELL-FORMEDNESS under `strictLinkage` only**, which is the same condition existence is checked
 * under. That setting is a deliberate per-space choice to accept dangling references — the case it exists
 * for is a staged import whose targets resolve in a later pass — and the 4.x arrays honoured it here too:
 * a lax space stored `entityIds: ['created-later']` on purpose. Checking the shape of the ID regardless
 * would close that door while the setting still claimed it was open.
 *
 * It does NOT check that the targets exist: that is `assertDesiredLinks`' job, asked by `assertConnections`
 * before the record is written and by the writer again, where it can be done in one query against the
 * records being written rather than once per door — and a door that
 * checked existence itself would be the second implementation this module exists to avoid.
 *
 * ## The message comes from `entity-refs.ts`
 *
 * `invalidRefsMessage` names the offending VALUES, and this returned only the field. Two messages for one
 * rule, and the weaker one won because it runs first: a caller who sent a name got "linkEntities must
 * contain UUIDs" where the writer would have told them which value was the name.
 */
export function linkInputError(body: unknown, kind: ConnectionKind, opts: { strict?: boolean } = {}): string | null {
  for (const { toKind, field, value } of linkFieldsPresent(body, kind)) {
    if (value === null) continue;
    if (!Array.isArray(value)) return `${field} must be an array of ids`;
    const tooMany = countError(field, value, MAX_LINKS_PER_KIND);
    if (tooMany) return tooMany;
    for (const ref of value) {
      if (typeof ref !== 'string' || !ref.trim()) return `${field} must contain non-empty ids`;
    }
    if (opts.strict === false) continue;
    const malformed = invalidRefsMessage(field, toKind, value as string[]);
    if (malformed) return malformed;
  }
  return null;
}

/**
 * The `link*` properties for a tool's `inputSchema`, built from the same map the readers use.
 *
 * A tool schema is `additionalProperties: false` and the dispatcher enforces it BEFORE the handler runs, so
 * a field declared on one door and not the other is refused outright while the other door accepts it —
 * `traverse`'s three link flags shipped exactly that way. Building both from one place is what makes the
 * parity structural rather than remembered.
 */
export function linkInputSchemas(): Record<string, unknown> {
  return linkInputSchemasForKinds(REF_KINDS);
}

/**
 * The `link*` properties a record of THIS kind can honour — a fact names entities, a file names all three.
 *
 * A door for one record kind declares this rather than the whole set. Declaring a class the record cannot
 * hold is the worse half of the same defect a missing declaration is: the caller is told they can attach a
 * file to a file, the writer has no class for it, and what comes back is a success.
 *
 * Derived from `LINK_CLASSES`, which is the one definition of what the six classes are.
 */
export function linkInputSchemasFor(fromKind: RefKind): Record<string, unknown> {
  return linkInputSchemasForKinds(linkClassesFrom(fromKind).map(c => c.toKind));
}

function linkInputSchemasForKinds(kinds: readonly RefKind[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const kind of kinds) {
    const isPath = kind === 'file';
    out[LINK_INPUT_FIELDS[kind]] = {
      type: 'array',
      maxItems: MAX_LINKS_PER_KIND,
      items: { type: 'string' },
      description:
        `Create links from this record to these ${kind} records, in the same call. `
        + (isPath
          ? 'Each entry is a space-relative PATH, not an id. '
          : 'Each entry is a UUID v4. ')
        + 'An entry naming nothing is refused rather than stored as a dead link. '
        + 'ON AN UPDATE THIS REPLACES the links of this kind: sending `[]` detaches them all, and omitting '
        + 'the field entirely leaves them alone. Links of OTHER kinds are never touched by this field.',
    };
  }
  return out;
}

/**
 * The `edges` write field — a record and its LABELLED relationships in one call.
 *
 * ## Why this exists beside `link*` rather than inside it (`F-27`)
 *
 * The operator drew the line and it is the right one: *"A link is unlabelled. Which way it runs is fixed by
 * the kinds at its ends — a fact names entities and entities name nothing — so `linkEntities: [uuid]` is
 * complete on its own. An edge carries a LABEL, a DIRECTION that is data rather than derivable, and
 * optionally properties, tags, weight and type. `posted_by` and `addressed_to` from the same post to two
 * parties are two different facts, and no array of bare UUIDs can say which is which."*
 *
 * So the shapes cannot merge. What they can share is the mechanism: one module that produces the field, its
 * validation and its published schema, which every door spreads in. The operator's own objection to edges on
 * create tools was *"writing edge support into six endpoints"* — a cost that is only real if it is written
 * six times, and this is the reason it is not.
 *
 * ## The other end must already EXIST, and that is what makes this simpler than the batch
 *
 * A single-record write has exactly one new record in it, so there is nothing to correlate: every `to` names
 * something already stored — and a space with `strictLinkage` REFUSES one that is not, for a far end of every kind
 * (`edgeRefusal`, asked before the record is written, so a refusal stores nothing); a lax space stores it. No
 * `$ref`, no ordering, no derived kind. The batch case — creating a post and
 * three labelled relationships to records the same call minted — is the correlation key in `save_bulk`, and
 * it stays there.
 *
 * ## Edges UPSERT. They do NOT replace, and links do
 *
 * The one place these two fields deliberately disagree, and it is worth stating because the operator asked
 * for the semantics to be stated. `linkEntities: []` detaches every entity link, because the set of
 * unlabelled links from a record is a thing a caller owns wholesale. An edge is not: it carries a label,
 * properties, and possibly another author, so replacing "every edge from this record" on an update would
 * delete work nobody asked to delete. Writing the same triplet again updates it; removing one is
 * `delete_edge`, which is a deliberate act with its own door.
 */
export interface EdgeInput {
  to: string;
  label: string;
  toKind?: RefKind;
  weight?: number;
  type?: string;
  description?: string;
  tags?: string[];
  properties?: Record<string, string | number | boolean>;
  suppressEmbeddings?: boolean;
  /** The period (Q-877), as written; the planner stores it normalised. */
  validFrom?: string;
  validUntil?: string;
}

/** The published schema for the `edges` field, so both doors declare the identical shape. */
export function edgeInputSchema(): Record<string, unknown> {
  return {
    type: 'array',
    maxItems: MAX_INLINE_EDGES,
    description:
      'Create labelled relationships from this record, in the same call. Each entry needs `to` and '
      + '`label`; `toKind` defaults to entity. The other end must ALREADY EXIST — this is not a way to '
      + 'connect two records the same call creates, which is what `save_bulk` and its `$ref` are for. '
      + 'THESE UPSERT, they do not replace: writing the same (to, label) again updates that edge, and no '
      + 'edge is ever removed by this field — an edge carries a label, properties and possibly another '
      + "author, so clearing the set would delete work nobody asked to delete. Use `delete_edge` for that. "
      + 'Contrast `linkEntities` and its siblings, which DO replace, because an unlabelled link set is '
      + 'something one record owns wholesale. '
      + 'On a space with strict linkage a far end that names nothing is REFUSED, whichever `toKind` it has; a '
      + 'space with strict linkage off stores it. A refused entry — that, or a label or end the space schema '
      + 'does not allow — writes NOTHING, the record included, and the reason names the entry (`edges[1]`): a '
      + 'create answers 400 and an update 422, and an MCP tool a structured `schema_violation`. A failure AFTER '
      + 'the record was stored is not a refusal: the answer carries `written` and is not to be retried, because '
      + 'the record exists — send the connections that did not land as an update to `written.id`.',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['to', 'label'],
      properties: {
        to: { type: 'string', description: 'The record at the other end. A UUID v4, or a space-relative path when `toKind` is `file`.' },
        label: { type: 'string', minLength: 1, description: 'What the relationship IS — `posted_by`, `answers`, `owns`. It is part of the edge identity.' },
        toKind: edgeEndpointKindSchema('to'),
        weight: {
          type: 'number', minimum: 0, maximum: 1,
          description: 'How strong this relationship is, 0–1. It is NOT a ranking input — nothing sorts by '
            + 'it — so it is yours to interpret, and a space that means different things by it in different '
            + 'places has made it useless. Omit it rather than defaulting it to 1.',
        },
        type: {
          type: 'string',
          description: 'Optional edge type (e.g. `causal`). Free text: it is stored as given and nothing '
            + 'refuses an unknown one, so a typo is a different type, not an error. What a space\'s schema '
            + 'constrains on an edge is its `label` — the types allowed at each end and how many.',
        },
        description: {
          type: 'string',
          description: 'Free text about this relationship, and it IS embedded — an edge is a searchable '
            + 'record, so what you write here is findable by meaning later. That is the reason to write a '
            + 'sentence rather than a note to yourself.',
        },
        tags: {
          type: 'array', maxItems: MAX_TAGS, items: { type: 'string' },
          description: 'Tags on the EDGE, not on either end. They are embedded with it and filterable '
            + 'exactly, so they are how you find a class of relationship without knowing either record.',
        },
        properties: {
          type: 'object',
          additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
          description: 'Property values must be a string, a number or a boolean — the same rule every other door applies.',
        },
        // The keys an edge nested in a record write takes are THESE: `save_bulk` judges a nested edge's keys against this very list, on both doors.
        [RECORD_SUPPRESS_FIELD]: SUPPRESS_EMBEDDINGS_SCHEMA,
        ...EDGE_PERIOD_SCHEMAS,
      },
    },
  };
}

/** The `edges` a body asks for, or `null` when it names none. Absent is not empty — see `desiredLinksFrom`. */
export function edgeInputsFrom(body: unknown): EdgeInput[] | null {
  if (!body || typeof body !== 'object') return null;
  const raw = (body as Record<string, unknown>)['edges'];
  if (raw === undefined) return null;
  return Array.isArray(raw) ? raw as EdgeInput[] : [];
}

/**
 * Why this body's `edges` cannot be honoured, or `null`.
 *
 * Shape and well-formedness only. That the far end EXISTS, and that the space's schema allows the edge, is
 * `edgeRefusal`'s — asked by `assertConnections` before the record is written and by the writer again before it
 * decides — so a door that checked it itself would be the second implementation this module exists to avoid.
 */
export function edgeInputError(body: unknown): string | null {
  const edges = edgeInputsFrom(body);
  if (edges === null) return null;
  if (!Array.isArray((body as Record<string, unknown>)['edges'])) return '`edges` must be an array';
  const tooMany = countError('edges', edges, MAX_INLINE_EDGES);
  if (tooMany) return tooMany;

  for (const [i, e] of edges.entries()) {
    const at = `edges[${i}]`;
    if (!e || typeof e !== 'object' || Array.isArray(e)) return `${at} must be an object`;
    if (typeof e.label !== 'string' || !e.label.trim()) return `${at}.label is required`;
    if (typeof e.to !== 'string' || !e.to.trim()) return `${at}.to is required`;

    // The SHARED coalescer. Writing `?? 'entity'` here would be a seventh copy of the same default, in a
    // module whose own docblock argues against exactly that — and the gate that forbids it caught this
    // before the commit did.
    const kind = edgeEndpointKind(e.toKind);
    if (!REF_KINDS.includes(kind as RefKind)) {
      return `${at}.toKind must be one of ${REF_KINDS.join(', ')}`;
    }
    if (!isWellFormedRef(kind as RefKind, e.to)) {
      return kind === 'file'
        ? `${at}.to must be a space-relative path when toKind is file`
        : `${at}.to must be a UUID v4`;
    }
    if (e.weight !== undefined && (typeof e.weight !== 'number' || e.weight < 0 || e.weight > 1)) {
      return `${at}.weight must be a number between 0 and 1`;
    }
    if (e.tags !== undefined) {
      const tagErr = tagsError(e.tags, `${at}.tags`);
      if (tagErr) return tagErr;
    }
    const propErr = primitivePropertyError(e.properties);
    if (propErr) return `${at}.properties: ${propErr}`;
    // The one reader of a record flag, so a non-boolean is refused here as on `save_edge`, never coerced or dropped.
    const suppress = parseRecordFlag(e, RECORD_SUPPRESS_FIELD);
    if (!suppress.ok) return `${at}: ${suppress.error}`;
    // The period (Q-877): each bound an instant and the two in order, in the words `save_edge` answers.
    const period = periodBodyError(e as unknown as Record<string, unknown>);
    if (period) return `${at}: ${period}`;
  }
  return null;
}

/**
 * Everything a body says about relationships, refused in one call.
 *
 * A door asks this ONCE. Three separate checks would mean every door remembering all of them, and a door
 * that remembers two is the shape this repository has paid for over and over. The retired NAMES are
 * checked first, so a caller still on the 4.x spelling is told what to send instead of being told their
 * ids are the wrong shape for a field they did not mention.
 */
export function connectionInputError(body: unknown, kind: ConnectionKind, opts: { strict?: boolean } = {}): string | null {
  return retiredWriteFieldError(body) ?? linkInputError(body, kind, opts) ?? edgeInputError(body);
}

/**
 * The published properties for a tool schema: the `link*` fields this record kind can hold, and `edges`.
 *
 * **Per kind, because the classes are.** A fact names entities and nothing else; an entity names nothing
 * at all — it is only ever the far end. Declaring the whole set on every door advertised classes the
 * writer refuses, which is the worst half of a parity defect: the schema a caller reads while
 * constructing arguments promised something no door can do.
 */
export function connectionSchemas(fromKind?: RefKind): Record<string, unknown> {
  const links = fromKind ? linkInputSchemasFor(fromKind) : linkInputSchemas();
  return { ...links, edges: edgeInputSchema() };
}

/** Every body key these fields occupy, so a door can call them known rather than warn about them. */
export const CONNECTION_BODY_KEYS: readonly string[] = Object.freeze([...LINK_INPUT_NAMES, 'edges']);

/**
 * What an audit entry should compare when a write changes a record's links — the pair, from ONE place.
 *
 * ## Why the record snapshots cannot answer this any more
 *
 * `audit/middleware.ts` records what changed by diffing the record BEFORE against the record AFTER, and
 * the allowlist named `entityIds`, `memoryIds` and `chronoIds` so a re-link left a trace. 5.0 moved those
 * connections into link records, so neither snapshot carries them — and the way that fails is the one this
 * module's neighbours keep warning about: the entry still appears, the field is simply missing from
 * `changes`, and an audit reader concludes the links were untouched. *"Losing track of what a file was
 * linked to is exactly the kind of change nobody notices until a traversal comes back empty."*
 *
 * ## Only the classes the body NAMED, and that is the same rule the writer applies
 *
 * A class the caller omitted is not touched by the write, so reporting it would put an unchanged set into
 * every entry. A body naming no link field at all gets two empty objects and costs no query — links cannot
 * have changed, so there is nothing to read.
 *
 * Call it BEFORE the write: `before` is read from the link records as they still stand, and `after` is what
 * the body asked for, which is what `reconcileLinks` will make true of the classes it names.
 */
export async function linkAuditSnapshots(
  spaceId: string,
  from: string,
  body: unknown,
  kind: ConnectionKind,
): Promise<{ before: Record<string, string[]>; after: Record<string, string[]> }> {
  const desired = desiredLinksFrom(body, kind);
  if (!desired) return { before: {}, after: {} };

  const rows = await linksStartingFrom(spaceId, [from]);
  const before: Record<string, string[]> = {};
  const after: Record<string, string[]> = {};
  for (const kind of Object.keys(desired) as RefKind[]) {
    const field = LINK_INPUT_FIELDS[kind];
    before[field] = rows.filter(r => r.toKind === kind).map(r => r.to);
    after[field] = [...(desired[kind] ?? [])];
  }
  return { before, after };
}

/**
 * The subject of a record that does not exist yet: `id` is whatever the edges' `from` is for it (a placeholder no
 * collection holds), `type` the type the write names. The one place `minted: true` is spelled, so a door cannot build a
 * subject whose `minted` and whose id disagree (`EdgeSubject`).
 */
export function mintedSubject(id: string, type: string | null): EdgeSubject {
  return { id, type, minted: true };
}

/**
 * What a record write's inline edges hang off, built ONE way for every door (`Q-170`) — or `null` when the body names no
 * edges, so nothing needs deciding and nothing is read.
 *
 * - **A record that is stored** (an update, or a create whose caller `id` names one): its own id and the type it will
 *   have AFTER this write — `resultingEntityType`, the expression `updateEntityById` validates the record by. An edge
 *   judged by the type the record is leaving would refuse the call that re-types it and accept the one that breaks it.
 *   `stored` is the door's own read when it has one (an update door locates the record before it can answer `404`);
 *   without it, a create's caller `id` is looked up, through the one by-id reader.
 * - **Otherwise** a record about to be minted: a placeholder id no collection holds and the type the write names.
 *
 * A subject that is not an entity has no type (`null`): `endpoints` is a vocabulary of entity types.
 */
export async function connectionSubject(
  spaceId: string,
  // Never `file`: a file write's connections are not asked here, so the read below never reaches the `files` collection.
  kind: Exclude<RefKind, 'file'>,
  body: unknown,
  at: { stored?: { _id: string; type?: string } | null; id?: string; type?: string },
): Promise<EdgeSubject | null> {
  if (edgeInputsFrom(body) === null) return null;
  const stored = at.stored !== undefined ? at.stored
    : at.id === undefined ? null
      : (await readStoredById<{ _id: string; type?: string }>(
        spaceCollection(spaceId, collectionForRefKind(kind)), [at.id], { type: 1 })).get(at.id) ?? null;
  if (!stored) return mintedSubject(uuidv4(), kind === 'entity' ? at.type ?? null : null);
  const resulting: string | undefined = kind === 'entity' ? resultingEntityType(stored as { type: string }, { type: at.type }) : undefined;
  return { id: stored._id, type: typeof resulting === 'string' ? resulting : null, minted: false };
}

/**
 * Ask `refuse` of each inline edge in order, handing it the edges of this body that already passed, and name the edge a
 * refusal is about (`edges[1]`). The one place that owns the order and the naming, so the single-record doors and the batch
 * door, which each call their own `edgeRefusal`, cannot number the edges differently or forget to hand over what passed.
 */
export function refuseEachEdge(
  edges: readonly EdgeWriteInput[],
  refuse: (edge: EdgeWriteInput, passed: readonly EdgeWriteInput[]) => void,
): void {
  const passed: EdgeWriteInput[] = [];
  for (const [i, edge] of edges.entries()) {
    try {
      refuse(edge, passed);
    } catch (err) {
      throw err instanceof EdgeSchemaViolation ? err.named(`edges[${i}]`) : err;
    }
    passed.push(edge);
  }
}

/**
 * Refuse what can be refused about this body's connections BEFORE the record is written.
 *
 * ## Why a door needs this when the writer already asserts
 *
 * `applyConnections` runs AFTER the record exists — it has to, because a link needs both ends and the
 * `from` is what was just minted. So a link id naming nothing, or an inline edge the schema refuses, was
 * refused with the record already stored: the caller got an error and a row they did not ask for, and a
 * retry stored a second one.
 *
 * The writers assert too, and that is not a duplicate for the sake of it: `files/media/face-embedder.ts`
 * and the conversion reach a writer directly, past every door there is. This is the same assertion asked
 * one step earlier, where the answer can still be *nothing happened*.
 *
 * ## What one call asks
 *
 * The SHAPE of every connection field (so a door that never ran `connectionInputError` — every MCP tool, and the REST
 * PATCH of an entity or a chrono entry — refuses what REST POST refuses), then the link set, then each inline edge
 * through `edgeRefusal`, the function the writer asks again before it decides. The subject is the record the edges hang
 * off (`connectionSubject`), `null` only when the body names no edges.
 */
export async function assertConnections(
  spaceId: string,
  fromKind: RefKind,
  subject: EdgeSubject | null,
  body: unknown,
): Promise<void> {
  const endLinks = beginPhase('links');
  try {
    const malformed = connectionInputError(body, fromKind, { strict: isStrictLinkage(spaceId) });
    if (malformed) throw new ReferenceRefusal(malformed);
    const desired = desiredLinksFrom(body, fromKind);
    if (desired) await assertDesiredLinks(spaceId, fromKind, desired);

    const edges = edgeInputsFrom(body);
    if (edges === null || edges.length === 0) return;
    if (!subject) throw new Error('assertConnections: the body carries edges and no subject — build it with connectionSubject');
    const asked = connectionsOf(body, subject.id, fromKind).edges;
    const view = new ReadSet(spaceId);
    await view.load(mergeWants(asked.map(e => edgeWant(spaceId, e, subject))));
    // A refusal only: nothing is stamped from this read, the planner reads its own pair when it plans each edge.
    const write = readMetaForWrite(spaceId);
    const meant = await meantEdgesFor(spaceId, write, view, asked, subject);
    refuseEachEdge(asked, (edge, passed) => { edgeRefusal(spaceId, edge, view, subject, passed, write, meant); });
  } finally { endLinks(); }
}

/**
 * Make the relationships a write asked for, AFTER the record exists.
 *
 * After, because a relationship needs both ends and the `from` is what was just minted. One function rather
 * than two calls per door for the reason above — and because the two halves have different semantics that a
 * door should not have to hold in its head:
 *
 *  - **Links REPLACE per class.** A class the caller named is made to equal what they sent; a class they
 *    omitted is untouched. `reconcileLinks` has always done this, and it is the unlink rule the operator
 *    asked to have stated.
 *  - **Edges UPSERT.** Writing the same (to, label) again updates it; nothing is ever removed. An edge
 *    carries a label, properties and possibly another author, so clearing the set would delete work nobody
 *    asked to delete — removal is `delete_edge`, a deliberate act with its own door.
 *
 * Returns what it did, so a door can report it without counting again.
 *
 * **Every throw out of either half leaves as `ConnectionsNotWritten`, once.** The record is stored by the time this
 * runs, so whatever fails here — the writer's second planning run refusing in the window, a store failure, the links
 * half — must not reach a door as an ordinary refusal or a retryable `503`: a caller told "not written" about a record
 * that is retries it. The wrapper names the record and the ids of the edges that landed before the failure
 * (`connections-not-written.ts`).
 */
export async function applyConnections(
  spaceId: string,
  from: string,
  fromKind: RefKind,
  body: unknown,
  author: AuthorRef,
  actor?: WebhookActor,
): Promise<{ links: number; edges: number; warnings: SchemaViolation[]; normalised: InlineNormalised[] }> {
  const endLinks = beginPhase('links');
  const asked = connectionsOf(body, from, fromKind);
  const landed: string[] = [];
  // Q-767: each inline edge stored in its declared form (an inverse name, a symmetric reverse), by its index in `edges`, with what it was sent as.
  const normalised: InlineNormalised[] = [];
  // What a `warn` space says about the inline edges that landed — each row naming its edge (`edges[1].properties.k`) — so a door can
  // answer it beside the record's own warnings. A space that refuses never gets here with one (the edge was refused before the record).
  const warnings: SchemaViolation[] = [];
  try {
    const reconciled = asked.desired ? await reconcileLinks(spaceId, from, fromKind, asked.desired, author) : undefined;
    const links = reconciled?.added ?? 0;
    // A link whose entity was deleted while the record was written is taken back (Q-305): the record stays written and the answer's warnings say which link was not kept.
    if (reconciled) warnings.push(...linkTargetRemovedWarnings(reconciled.takenBack));

    for (const [i, e] of asked.edges.entries()) {
      const stored = await upsertEdge(
        spaceId, e.from, e.to, e.label, e.weight, e.type, e.description, e.properties, e.tags,
        // The period (Q-877) rides the options, as `upsertEdge` takes it: the positional fields above have no place for it, and dropping it here
        // stored an inline edge with no period while the refusal had judged it with one.
        actor, undefined, { ...e.opts, ...periodOf(e),
          onValidation: check => { warnings.push(...inlineEdgeWarnings(i, check)); },
          onNormalised: normalisedFrom => { normalised.push({ edge: i, normalisedFrom }); } },
      );
      landed.push(stored._id);
    }
    return { links, edges: landed.length, warnings, normalised };
  } catch (err) {
    throw new ConnectionsNotWritten(writtenRecord(fromKind, from, landed), err);
  } finally {
    endLinks();
  }
}

/**
 * Run `save`, which stores one record and then the connections its request `body` states, once there is room for all of it (Q-982).
 *
 * What it prevents: a record that is stored, and links or edges of the same request that then find the space full. Every door that calls
 * {@link applyConnections} runs its save in here. A body that states no connection is one write, and the record's writer asks for that itself.
 * `id` is the record's where the request names it, so what it replaces is not counted twice.
 */
export function saveWithConnections<T>(spaceId: string, kind: RefKind, id: string | undefined, body: unknown, save: () => Promise<T>): Promise<T> {
  const stated = (body ?? {}) as Record<string, unknown>;
  if (!CONNECTION_BODY_KEYS.some(key => Array.isArray(stated[key]) && stated[key].length > 0)) return save();
  return withRoom(spaceId, () => bodiesGrowth(spaceId, [{ kind, id, body }]), save);
}

/** An inline edge stored in its declared form (Q-767), declared beside the answer every record door gives it (`normalised-answer.ts`). */
export type { InlineNormalised } from './normalised-answer.js';

/**
 * The warnings one inline edge's classification carries, each row naming the edge it is about (`edges[1].properties.k`): the one
 * spelling of that name, for the single-record doors (`applyConnections`) and the batch (`bulkWrite`), as `EdgeSchemaViolation.named`
 * says it for a refusal.
 */
export function inlineEdgeWarnings(index: number, check: UpdateValidation): SchemaViolation[] {
  // Only the rows about a property KEY the edge's type does not declare (`declared` is the validator's mark of them): an inline edge has
  // never reported its other warnings (a label outside the allowlist, say) in the answer of the record it hangs off, and this rule is
  // about the keys — widening the answer to every row would turn a clean bulk write on a warn space into a batch with `errors` rows.
  return check.warnings.filter(w => Array.isArray(w.declared)).map(w => ({ ...w, field: `edges[${index}].${w.field}` }));
}

/**
 * What a body's connection fields ask of a write from one record: the link set (REPLACE per class) and the
 * edges (UPSERT), as the write inputs the edge planner takes.
 *
 * The one statement of both semantics. `applyConnections` writes them after a single-record write; a batch
 * plans them beside the record it hangs them off, in the same commit. Two doors mapping a body's `edges`
 * into an edge write separately is how the two would come to disagree about, say, an omitted `toKind`.
 */
export function connectionsOf(body: unknown, from: string, fromKind: RefKind): { desired: DesiredLinks | null; edges: EdgeWriteInput[] } {
  return {
    desired: desiredLinksFrom(body, fromKind),
    edges: (edgeInputsFrom(body) ?? []).map(e => ({
      from, to: e.to, label: e.label, weight: e.weight, type: e.type, description: e.description,
      properties: e.properties, tags: e.tags,
      ...periodOf(e),
      // An omitted `toKind` is an entity, and is left unstated so the stored edge carries none. An unstated `suppressEmbeddings` falls through
      // to the schema and space tiers (`false` is stated, and does not override them: `record-flag.ts`).
      opts: { fromKind, ...(e.toKind ? { toKind: e.toKind } : {}), ...(e.suppressEmbeddings !== undefined ? { suppressEmbeddings: e.suppressEmbeddings } : {}) },
    })),
  };
}
